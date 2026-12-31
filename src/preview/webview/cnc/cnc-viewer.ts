import { runPreviewTask } from '../workers/worker-task.js';
import { camToolAt, selectedCamTrace } from '../cam/cam-selection.js';
import { operationPanel } from '../cam/cam-panel.js';
import type { CameraStateValue } from '../geometry/geometry.js';
export { operationPanel };

type CameraState = { initial?: CameraStateValue; save: (value: CameraStateValue) => void };

type DrawingCameraValue = { x: number; y: number; zoom: number };

type DrawingCameraState = { initial?: DrawingCameraValue; save: (value: DrawingCameraValue) => void };

export type CncTrace = {
    rapid: ArrayBuffer;
    cutting: ArrayBuffer;
    progress: ArrayBuffer;
    complete: boolean;
    diagnostics: string[];
    operations: ReturnType<typeof import('./cnc-toolpath.js').cncToolpath>['operations'];
};

export type CncWorkerResult = {
    trace?: CncTrace;
    drawing?: Uint8Array<ArrayBuffer>;
    traceError?: string;
    operations?: CncTrace['operations'];
    setup?: import('../../../../types/protocol/preview.js').CamSetup;
    tools?: import('../../../../types/protocol/preview.js').CamTool[];
};

function isCncTrace(value: unknown): value is CncTrace {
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

function isCncWorkerResult(value: unknown): value is CncWorkerResult {
    if (typeof value !== 'object' || value === null) return false;
    if ('trace' in value && value.trace !== undefined && !isCncTrace(value.trace)) return false;
    if ('drawing' in value && value.drawing !== undefined && !(value.drawing instanceof Uint8Array)) return false;
    if ('traceError' in value && value.traceError !== undefined && typeof value.traceError !== 'string') return false;
    return true;
}

export async function cncViewer(
    viewport: HTMLElement,
    data: { drawing: ArrayBuffer; cam: ArrayBuffer },
    signal: AbortSignal,
    name: string,
    drawingCamera: DrawingCameraState,
    traceCamera: CameraState,
    showControls: (count?: number) => void,
    toolVisible: () => boolean,
    showTool: (tool?: number) => void,
    send?: (action: import('../../../../types/protocol/preview.js').PreviewWebviewRequest) => void,
    camState?: import('../../../../types/protocol/preview.js').CamState,
) {
    let project: CncWorkerResult;
    try {
        const result: unknown = await runPreviewTask('cnc', { data }, [data.drawing, data.cam], signal);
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
    const { traceViewer, solidViewer } = await import('../geometry/geometry.js');
    const stockCamera: CameraState = {
        save(value) {
            stockCamera.initial = value;
        },
    };
    const pathCamera: CameraState = {
        initial: traceCamera.initial,
        save(value) {
            pathCamera.initial = value;
            traceCamera.save(value);
        },
    };
    const planCamera: DrawingCameraState = {
        initial: drawingCamera.initial,
        save(value) {
            planCamera.initial = value;
            drawingCamera.save(value);
        },
    };
    let stockBytes: ArrayBuffer | undefined;
    let selectedOperationIds: string[] = [];
    let showingStock = false;
    // Both geometry views share one WebGL renderer: dispose before constructing the next.
    async function primary() {
        activeSignal.throwIfAborted();
        if (trace) {
            const selected = selectedCamTrace(trace, selectedOperationIds);
            if (selected.rapid.byteLength || selected.cutting.byteLength) {
                const paths = traceViewer(surface, selected, 'xy', true, true, pathCamera);
                const toolAt = camToolAt(selected.operations, project.tools);
                const seek = paths.seek;
                paths.seek = (index) => {
                    const tool = toolAt(index);
                    paths.setTool(toolVisible() ? tool : undefined);
                    showTool(tool?.number);
                    return seek(index);
                };
                paths.seek(paths.motionCount);
                showControls(paths.motionCount);
                return paths;
            }
            const empty = traceViewer(surface, trace, 'xy', true, true, pathCamera);
            empty.range(0, 0);
            return empty;
        }
        if (!drawing) throw new Error(document.body.dataset.cncError);
        const { drawingViewer } = await import('../drawing/drawing-viewer.js');
        return drawingViewer(
            surface,
            drawing.buffer.slice(0),
            activeSignal,
            name.replace(/\.cnc$/i, '.dxf'),
            planCamera,
        );
    }
    let view: Awaited<ReturnType<typeof primary>> | Awaited<ReturnType<typeof solidViewer>>;
    try {
        view = await primary();
    } catch (error) {
        lifetime.abort();
        signal.removeEventListener('abort', abort);
        surface.remove();
        throw error;
    }
    let switching = Promise.resolve();
    function switchTo(stock: boolean, refresh = false) {
        switching = switching
            .catch(() => undefined)
            .then(async () => {
                activeSignal.throwIfAborted();
                if (stock === showingStock && !refresh) return;
                showControls();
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
        async show(bytes: ArrayBuffer) {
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
    const select = (ids: string[]) => {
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
