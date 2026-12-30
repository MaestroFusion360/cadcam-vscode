type PreviewArray = import('three').TypedArray;
type PreviewMeshGroup = { start: number; count: number; color?: number[] };
type PreviewMesh = {
    position: PreviewArray;
    normal?: PreviewArray;
    index?: Uint32Array;
    color?: PreviewArray;
    opacity?: number;
    groups?: PreviewMeshGroup[];
    bounds: [number[], number[]];
};
type PreviewTrace = {
    rapid: ArrayBuffer;
    cutting: ArrayBuffer;
    progress: ArrayBuffer;
    complete: boolean;
    diagnostics: string[];
};
type PreviewTraceResult = { trace: PreviewTrace; drawing?: never; traceError?: never };
type PreviewDrawingResult = { drawing: Uint8Array; traceError: string | undefined; trace?: never };
type PreviewCncResult = PreviewTraceResult | PreviewDrawingResult;
type PreviewTaskResult = PreviewMesh[] | PreviewCncResult | PreviewArray[];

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
                resolve('result' in data ? data.result : undefined);
            };
            currentWorker.onmessage = onMessage;
            currentWorker.onerror = (event) => reject(new Error(event.message));
            currentWorker.onmessageerror = () => reject(new Error('Invalid preview worker response'));
            currentWorker.postMessage({ task, ...payload }, transfer);
        });
    } finally {
        if (abort) signal.removeEventListener('abort', abort);
        worker?.terminate();
        URL.revokeObjectURL(url);
    }
}
