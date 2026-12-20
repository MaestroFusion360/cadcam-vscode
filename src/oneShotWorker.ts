import { Worker, type WorkerOptions } from 'node:worker_threads';

export function oneShotWorker<T>(
    filename: string,
    options: WorkerOptions,
    timeoutMs: number,
    errors: { timeout: string; exit: string },
    signal?: AbortSignal,
): Promise<T> {
    signal?.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
        const worker = new Worker(filename, options);
        let settled = false;
        const finish = (error?: unknown, result?: T) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            void worker.terminate().then(() => (error === undefined ? resolve(result!) : reject(error)), reject);
        };
        const abort = () => finish(signal?.reason ?? new Error('Operation cancelled.'));
        const timer = setTimeout(() => finish(new Error(errors.timeout)), timeoutMs);
        worker.once('message', (result: T) => finish(undefined, result));
        worker.once('error', finish);
        worker.once('exit', () => finish(new Error(errors.exit)));
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
    });
}
