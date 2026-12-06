export async function readPreviewResource(url, signal) {
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response.arrayBuffer();
}

export async function runPreviewTask(task, payload, transfer, signal) {
    const script = await readPreviewResource(new URL('./preview-worker.js', import.meta.url), signal);
    signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    let worker;
    let abort;
    try {
        worker = new Worker(url, { name: `cadcam-${task}` });
        return await new Promise((resolve, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            worker.onmessage = ({ data }) => {
                if (data.error) reject(new Error(data.error));
                else resolve(data.result);
            };
            worker.onerror = (event) => reject(new Error(event.message));
            worker.onmessageerror = () => reject(new Error('Invalid preview worker response'));
            worker.postMessage({ task, ...payload }, transfer);
        });
    } finally {
        if (abort) signal.removeEventListener('abort', abort);
        worker?.terminate();
        URL.revokeObjectURL(url);
    }
}
