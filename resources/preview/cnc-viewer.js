import { cncMember, drawingViewer } from './drawing-viewer.js';

export async function cncViewer(viewport, data, signal) {
    let traceError;
    try {
        const [bytes, { cncToolpath }, { traceViewer }] = await Promise.all([
            cncMember(data, 'cam.json', signal),
            import('./cnc-toolpath.js'),
            import('./geometry.js'),
        ]);
        signal.throwIfAborted();
        if (bytes) {
            const trace = cncToolpath(JSON.parse(new TextDecoder().decode(bytes)));
            if (trace.rapid.byteLength || trace.cutting.byteLength) {
                return traceViewer(viewport, trace, 'xy', true, undefined, true);
            }
        }
    } catch (error) {
        signal.throwIfAborted();
        traceError = error;
    }
    const drawing = await drawingViewer(viewport, data, signal);
    return {
        ...drawing,
        traceError,
        notice: traceError ? document.body.dataset.camError : document.body.dataset.camEmpty,
    };
}
