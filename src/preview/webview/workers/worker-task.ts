import type {
    PreviewArray,
    BoundedMesh as PreviewMesh,
    CncResult as PreviewCncResult,
    PreviewTaskResult,
} from './worker-types.js';
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export async function readPreviewResource(url: URL | string, signal: AbortSignal): Promise<ArrayBuffer> {
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response.arrayBuffer();
}

export function runPreviewTask(
    task: 'step' | 'stl',
    payload: Record<string, unknown>,
    transfer: Transferable[],
    signal: AbortSignal,
): Promise<PreviewMesh[]>;
export function runPreviewTask(
    task: 'cnc',
    payload: Record<string, unknown>,
    transfer: Transferable[],
    signal: AbortSignal,
): Promise<PreviewCncResult>;
export function runPreviewTask(
    task: 'edges',
    payload: Record<string, unknown>,
    transfer: Transferable[],
    signal: AbortSignal,
): Promise<PreviewArray[]>;
export function runPreviewTask(
    task: string,
    payload: Record<string, unknown>,
    transfer: Transferable[],
    signal: AbortSignal,
): Promise<PreviewTaskResult>;

export async function runPreviewTask(
    task: string,
    payload: Record<string, unknown>,
    transfer: Transferable[],
    signal: AbortSignal,
): Promise<unknown> {
    const script = await readPreviewResource(new URL('./preview-worker.js', import.meta.url), signal);
    signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    let worker: Worker | undefined;
    let abort: (() => void) | undefined;
    try {
        worker = new Worker(url, { name: `cadcam-${task}` });
        const currentWorker = worker;
        return await new Promise((resolve, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            const onMessage = (event: MessageEvent<unknown>) => {
                const data = event.data;
                if (!isRecord(data)) {
                    reject(new Error('Invalid preview worker response'));
                    return;
                }
                if ('error' in data && data.error) {
                    reject(new Error(String(data.error)));
                    return;
                }
                if (!('result' in data) || data.result == null) {
                    reject(new Error('Invalid preview worker response'));
                    return;
                }
                resolve(data.result);
            };
            currentWorker.onmessage = onMessage;
            currentWorker.onerror = (event) => reject(new Error(event.message));
            currentWorker.onmessageerror = () => reject(new Error('Invalid preview worker response'));
            currentWorker.postMessage({ ...payload, task }, transfer);
        });
    } finally {
        if (abort) signal.removeEventListener('abort', abort);
        worker?.terminate();
        URL.revokeObjectURL(url);
    }
}
