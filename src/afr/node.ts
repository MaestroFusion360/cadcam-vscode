import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import type { Inspection } from './index.mjs' with { 'resolution-mode': 'import' };

export type HeightMap = Omit<Inspection, 'topology'> & Partial<Pick<Inspection, 'topology'>>;
export type SolidRequest = {
    method: 'stats' | 'preview' | 'topology' | 'measure' | 'select' | 'export';
    recipe: unknown;
    file: string;
    object?: string;
    kind?: string;
    query?: unknown;
    format?: 'step' | 'stl';
    visibleOnly?: boolean;
};
export type Request = SolidRequest | { method: 'afr'; source: string; points: unknown; includeTopology: boolean };

let active: Worker | undefined;
let idle: NodeJS.Timeout | undefined;
let generation = 0;
let tail = Promise.resolve();

function stop() {
    clearTimeout(idle);
    const worker = active;
    active = undefined;
    if (worker) void worker.terminate();
}
export function disposeKernel() {
    generation++;
    stop();
}

// The kernel and its handle table are single-threaded. Abort only the running
// request's worker, and give the next request a fresh heap after an OCCT error.
function dispatch<T>(request: Request, signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    clearTimeout(idle);
    if (!active) {
        active = new Worker(join(__dirname, 'worker.mjs'), { stdout: true, stderr: true });
        active.stdout.pipe(process.stderr, { end: false });
        active.stderr.pipe(process.stderr, { end: false });
        const current = active;
        current.on('error', () => {
            if (current === active) stop();
        });
        current.on('exit', () => {
            if (current === active) active = undefined;
        });
    }
    const worker = active;
    return new Promise<T>((resolve, reject) => {
        function cleanup() {
            signal?.removeEventListener('abort', abort);
            worker.off('error', fail).off('exit', exit).off('message', done);
        }
        function fail(error: unknown) {
            cleanup();
            if (worker === active) stop();
            reject(error);
        }
        const abort = () => fail(signal?.reason);
        const exit = (code: number) => fail(Error('OCCT worker exited (' + code + ').'));
        function done(value: T) {
            cleanup();
            idle = setTimeout(stop, 30000).unref();
            worker.unref();
            resolve(value);
        }
        worker.ref();
        worker.once('message', done).once('error', fail).once('exit', exit);
        signal?.addEventListener('abort', abort, { once: true });
        try {
            worker.postMessage(request);
        } catch (error) {
            fail(error);
        }
    });
}

export function occtRequest<T>(request: Request, signal?: AbortSignal): Promise<T> {
    const epoch = generation;
    const pending = tail.then(() => {
        if (epoch !== generation) throw Error('OCCT worker disposed.');
        return dispatch<T>(request, signal);
    });
    tail = pending.then(
        () => {},
        () => {},
    );
    return pending;
}
export function stepInspection(source: string, points: unknown, includeTopology: boolean, signal?: AbortSignal) {
    return occtRequest<HeightMap>({ method: 'afr', source, points, includeTopology }, signal);
}
