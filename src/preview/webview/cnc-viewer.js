import { runPreviewTask } from './worker-task.js';

export async function cncViewer(viewport, data, signal, name, drawingCamera, traceCamera) {
    let project;
    try {
        project = await runPreviewTask('cnc', { data }, [data.drawing, data.cam], signal);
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
    const { drawingViewer } = await import('./drawing-viewer.js');
    const view = await drawingViewer(viewport, drawing.buffer, signal, name.replace(/\.cnc$/i, '.dxf'), drawingCamera);
    return {
        ...view,
        traceError,
        notice: traceError ? document.body.dataset.camError : document.body.dataset.camEmpty,
    };
}
