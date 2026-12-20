/**
 * @typedef {import('three').TypedArray} PreviewArray
 * @typedef {{ start: number, count: number, color?: number[] }} PreviewMeshGroup
 * @typedef {{
 *     position: PreviewArray,
 *     normal?: PreviewArray,
 *     index?: Uint32Array,
 *     color?: PreviewArray,
 *     opacity?: number,
 *     groups?: PreviewMeshGroup[],
 *     bounds: [number[], number[]],
 * }} PreviewMesh
 * @typedef {{
 *     rapid: ArrayBuffer,
 *     cutting: ArrayBuffer,
 *     progress: ArrayBuffer,
 *     complete: boolean,
 *     diagnostics: string[],
 * }} PreviewTrace
 * @typedef {{ trace: PreviewTrace, drawing?: never, traceError?: never }} PreviewTraceResult
 * @typedef {{ drawing: Uint8Array, traceError: string | undefined, trace?: never }} PreviewDrawingResult
 * @typedef {PreviewTraceResult | PreviewDrawingResult} PreviewCncResult
 * @typedef {PreviewMesh[] | PreviewCncResult | PreviewArray[]} PreviewTaskResult
 */

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {URL | string} url
 * @param {AbortSignal} signal
 * @returns {Promise<ArrayBuffer>}
 */
export async function readPreviewResource(url, signal) {
    const response = await fetch(url, { signal, cache: 'no-store' });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    return response.arrayBuffer();
}

/**
 * @overload
 * @param {'step'} task
 * @param {Record<string, unknown>} payload
 * @param {Transferable[]} transfer
 * @param {AbortSignal} signal
 * @returns {Promise<PreviewMesh[]>}
 */
/**
 * @overload
 * @param {'stl'} task
 * @param {Record<string, unknown>} payload
 * @param {Transferable[]} transfer
 * @param {AbortSignal} signal
 * @returns {Promise<PreviewMesh[]>}
 */
/**
 * @overload
 * @param {'step' | 'stl'} task
 * @param {Record<string, unknown>} payload
 * @param {Transferable[]} transfer
 * @param {AbortSignal} signal
 * @returns {Promise<PreviewMesh[]>}
 */
/**
 * @overload
 * @param {'cnc'} task
 * @param {Record<string, unknown>} payload
 * @param {Transferable[]} transfer
 * @param {AbortSignal} signal
 * @returns {Promise<PreviewCncResult>}
 */
/**
 * @overload
 * @param {'edges'} task
 * @param {Record<string, unknown>} payload
 * @param {Transferable[]} transfer
 * @param {AbortSignal} signal
 * @returns {Promise<PreviewArray[]>}
 */
/**
 * @overload
 * @param {string} task
 * @param {Record<string, unknown>} payload
 * @param {Transferable[]} transfer
 * @param {AbortSignal} signal
 * @returns {Promise<PreviewTaskResult>}
 */
/**
 * @param {string} task
 * @param {Record<string, unknown>} payload
 * @param {Transferable[]} transfer
 * @param {AbortSignal} signal
 * @returns {Promise<unknown>}
 */
export async function runPreviewTask(task, payload, transfer, signal) {
    const script = await readPreviewResource(new URL('./preview-worker.js', import.meta.url), signal);
    signal.throwIfAborted();
    const url = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    /** @type {Worker | undefined} */
    let worker;
    /** @type {(() => void) | undefined} */
    let abort;
    try {
        worker = new Worker(url, { name: `cadcam-${task}` });
        const currentWorker = worker;
        return await new Promise((resolve, reject) => {
            abort = () => reject(signal.reason);
            signal.addEventListener('abort', abort, { once: true });
            /** @param {MessageEvent<unknown>} event */
            const onMessage = (event) => {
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
