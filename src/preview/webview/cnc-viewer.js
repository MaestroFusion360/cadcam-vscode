import { runPreviewTask } from './worker-task.js';

export async function cncViewer(viewport, data, signal, name) {
    let project;
    try {
        project = await runPreviewTask('cnc', { data }, [data], signal);
    } catch (error) {
        signal.throwIfAborted();
        throw new Error(document.body.dataset.cncError, { cause: error });
    }
    const { trace, drawing, traceError } = project;
    if (trace) {
        const { traceViewer } = await import('./geometry.js');
        signal.throwIfAborted();
        return traceViewer(viewport, trace, 'xy', true, true);
    }
    const { drawingViewer } = await import('./drawing-viewer.js');
    const view = await drawingViewer(viewport, drawing.buffer, signal, name.replace(/\.cnc$/i, '.dxf'));
    return {
        ...view,
        traceError,
        notice: traceError ? document.body.dataset.camError : document.body.dataset.camEmpty,
    };
}
