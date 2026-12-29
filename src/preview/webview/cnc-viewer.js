import { runPreviewTask } from './worker-task.js';
import { selectedCamTrace } from './cam-selection.js';
import { operationPanel } from './cam-panel.js';
export { operationPanel };

/**
 * @typedef {object} CameraStateValue
 * @property {number[]} position
 * @property {number[]} target
 * @property {number} zoom
 * @property {number} halfWidth
 * @property {number} halfHeight
 */

/**
 * @typedef {object} CameraState
 * @property {CameraStateValue} [initial]
 * @property {(value: CameraStateValue) => void} save
 */

/**
 * @typedef {object} DrawingCameraValue
 * @property {number} x
 * @property {number} y
 * @property {number} zoom
 */

/**
 * @typedef {object} DrawingCameraState
 * @property {DrawingCameraValue} [initial]
 * @property {(value: DrawingCameraValue) => void} save
 */

/**
 * @typedef {object} CncTrace
 * @property {ArrayBuffer} rapid
 * @property {ArrayBuffer} cutting
 * @property {ArrayBuffer} progress
 * @property {boolean} complete
 * @property {string[]} diagnostics
 * @property {ReturnType<typeof import('./cnc-toolpath.js').cncToolpath>['operations']} operations
 */

/**
 * @typedef {object} CncWorkerResult
 * @property {CncTrace} [trace]
 * @property {Uint8Array<ArrayBuffer>} [drawing]
 * @property {string} [traceError]
 * @property {CncTrace['operations']} [operations]
 * @property {import('../../../types/protocol/preview.js').CamSetup} [setup]
 * @property {import('../../../types/protocol/preview.js').CamTool[]} [tools]
 */

/**
 * @param {unknown} value
 * @returns {value is CncTrace}
 */
function isCncTrace(value) {
    if (typeof value !== 'object' || value === null) return false;
    return (
        'rapid' in value &&
        value.rapid instanceof ArrayBuffer &&
        'cutting' in value &&
        value.cutting instanceof ArrayBuffer &&
        'progress' in value &&
        value.progress instanceof ArrayBuffer &&
        'complete' in value &&
        typeof value.complete === 'boolean' &&
        'diagnostics' in value &&
        Array.isArray(value.diagnostics) &&
        value.diagnostics.every((item) => typeof item === 'string')
    );
}

/**
 * @param {unknown} value
 * @returns {value is CncWorkerResult}
 */
function isCncWorkerResult(value) {
    if (typeof value !== 'object' || value === null) return false;
    if ('trace' in value && value.trace !== undefined && !isCncTrace(value.trace)) return false;
    if ('drawing' in value && value.drawing !== undefined && !(value.drawing instanceof Uint8Array)) return false;
    if ('traceError' in value && value.traceError !== undefined && typeof value.traceError !== 'string') return false;
    return true;
}

/**
 * @param {HTMLElement} viewport
 * @param {{ drawing: ArrayBuffer; cam: ArrayBuffer }} data
 * @param {AbortSignal} signal
 * @param {string} name
 * @param {DrawingCameraState} drawingCamera
 * @param {CameraState} traceCamera
 * @param {(action:import('../../../types/protocol/preview.js').PreviewWebviewRequest)=>void} [send]
 * @param {import('../../../types/protocol/preview.js').CamState} [camState]
 */
export async function cncViewer(viewport, data, signal, name, drawingCamera, traceCamera, send, camState) {
    /** @type {CncWorkerResult} */
    let project;
    try {
        /** @type {unknown} */
        const result = await runPreviewTask('cnc', { data }, [data.drawing, data.cam], signal);
        if (!isCncWorkerResult(result)) throw new Error(document.body.dataset.cncError);
        project = result;
    } catch (error) {
        signal.throwIfAborted();
        throw new Error(document.body.dataset.cncError, { cause: error });
    }
    const { trace, drawing, traceError } = project;
    const surface = document.createElement('div');
    surface.className = 'cam-model-surface';
    if (viewport.clientWidth >= 660) surface.style.left = 'calc(clamp(280px, 30vw, 420px) + 16px)';
    viewport.append(surface);
    const lifetime = new AbortController();
    const abort = () => lifetime.abort();
    signal.addEventListener('abort', abort, { once: true });
    const activeSignal = AbortSignal.any([signal, lifetime.signal]);
    const { traceViewer, solidViewer } = await import('./geometry.js');
    /** @type {CameraState} */
    const stockCamera = {
        save(value) {
            stockCamera.initial = value;
        },
    };
    /** @type {CameraState} */
    const pathCamera = {
        initial: traceCamera.initial,
        save(value) {
            pathCamera.initial = value;
            traceCamera.save(value);
        },
    };
    /** @type {DrawingCameraState} */
    const planCamera = {
        initial: drawingCamera.initial,
        save(value) {
            planCamera.initial = value;
            drawingCamera.save(value);
        },
    };
    /** @type {ArrayBuffer | undefined} */
    let stockBytes;
    /** @type {string[]} */
    let selectedOperationIds = [];
    let showingStock = false;
    // Both geometry views share one WebGL renderer: dispose before constructing the next.
    async function primary() {
        activeSignal.throwIfAborted();
        if (trace) {
            const selected = selectedCamTrace(trace, selectedOperationIds);
            if (selected.rapid.byteLength || selected.cutting.byteLength)
                return traceViewer(surface, selected, 'xy', true, true, pathCamera);
            const empty = traceViewer(surface, trace, 'xy', true, true, pathCamera);
            empty.range(0, 0);
            return empty;
        }
        if (!drawing) throw new Error(document.body.dataset.cncError);
        const { drawingViewer } = await import('./drawing-viewer.js');
        return drawingViewer(
            surface,
            drawing.buffer.slice(0),
            activeSignal,
            name.replace(/\.cnc$/i, '.dxf'),
            planCamera,
        );
    }
    /** @type {Awaited<ReturnType<typeof primary>> | Awaited<ReturnType<typeof solidViewer>>} */
    let view;
    try {
        view = await primary();
    } catch (error) {
        lifetime.abort();
        signal.removeEventListener('abort', abort);
        surface.remove();
        throw error;
    }
    let switching = Promise.resolve();
    /** @param {boolean} stock */
    function switchTo(stock, refresh = false) {
        switching = switching
            .catch(() => undefined)
            .then(async () => {
                activeSignal.throwIfAborted();
                if (stock === showingStock && !refresh) return;
                view.dispose();
                surface.replaceChildren();
                try {
                    view =
                        stock && stockBytes
                            ? await solidViewer(surface, 'stl', stockBytes.slice(0), activeSignal, stockCamera)
                            : await primary();
                    showingStock = stock && !!stockBytes;
                    activeSignal.throwIfAborted();
                } catch (error) {
                    if (!activeSignal.aborted) {
                        view = await primary();
                        showingStock = false;
                    } else view.dispose();
                    throw error;
                }
            });
        return switching;
    }
    const modes = {
        async show(/** @type {ArrayBuffer} */ bytes) {
            if (showingStock) await switchTo(false);
            stockBytes = bytes;
            await switchTo(true);
        },
        paths: () => switchTo(false),
        stock: () => switchTo(true),
        reset() {
            stockBytes = undefined;
            if (showingStock) void switchTo(false).catch(() => undefined);
        },
    };
    const select = (/** @type {string[]} */ ids) => {
        selectedOperationIds = ids;
        stockBytes = undefined;
        void switchTo(false, true).catch(() => undefined);
    };
    const removePanel = operationPanel(viewport, project, modes, select, send, camState);
    const result = {
        ...view,
        traceError: trace ? trace.diagnostics?.join('\n') : traceError,
        notice: trace
            ? trace.complete
                ? undefined
                : document.body.dataset.camPartial
            : traceError
              ? document.body.dataset.camError
              : document.body.dataset.camEmpty,
        dispose() {
            lifetime.abort();
            signal.removeEventListener('abort', abort);
            removePanel();
            view.dispose();
            surface.remove();
        },
    };
    return new Proxy(result, {
        get(target, key) {
            if (key === 'dispose' || key === 'notice' || key === 'traceError') return Reflect.get(target, key);
            const value = Reflect.get(view, key);
            return typeof value === 'function' ? value.bind(view) : value;
        },
        has(target, key) {
            return ['dispose', 'notice', 'traceError'].includes(String(key)) || Reflect.has(view, key);
        },
    });
}
