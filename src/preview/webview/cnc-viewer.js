import { runPreviewTask } from './worker-task.js';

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
 */

/**
 * @typedef {object} CncWorkerResult
 * @property {CncTrace} [trace]
 * @property {Uint8Array<ArrayBuffer>} [drawing]
 * @property {string} [traceError]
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
 */
export async function cncViewer(viewport, data, signal, name, drawingCamera, traceCamera) {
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
    if (trace) {
        const { traceViewer } = await import('./geometry.js');
        signal.throwIfAborted();
        const view = traceViewer(viewport, trace, 'xy', true, true, traceCamera);
        return {
            ...view,
            notice: trace.complete ? undefined : document.body.dataset.camPartial,
            traceError: trace.diagnostics?.length ? trace.diagnostics.join('\n') : undefined,
        };
    }
    if (!drawing) throw new Error(document.body.dataset.cncError);
    const { drawingViewer } = await import('./drawing-viewer.js');
    const view = await drawingViewer(viewport, drawing.buffer, signal, name.replace(/\.cnc$/i, '.dxf'), drawingCamera);
    return {
        ...view,
        traceError,
        notice: traceError ? document.body.dataset.camError : document.body.dataset.camEmpty,
    };
}
