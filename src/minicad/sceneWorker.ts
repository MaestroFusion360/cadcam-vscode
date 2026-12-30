import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { t } from '../core/localization';
import type { CamStep, CamExcelStep, CamStockStep } from '../preview/cam/camSession';
import { Launcher, record } from '../core/model';
import { stopProcess, trackComputation } from '../runtime/processRunner';

export type SceneQuery =
    | { method: 'stats'; scene: string }
    | { method: 'topology'; scene: string; object: string; kind: string }
    | ({ method: 'preview'; object?: string } & ({ scene: string } | { source: string }))
    | ({ method: 'cam' } & CamStep)
    | ({ method: 'cam-excel' } & CamExcelStep)
    | ({ method: 'cam-stock' } & CamStockStep);

type Pending = {
    id: number;
    line: string;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    cleanup: () => void;
    timer?: NodeJS.Timeout;
};

const MAX_REPLY = 256 * 1024 * 1024;
const cancelled = () => new Error(t('Operation cancelled.'));
const protocolError = () => new Error(t('Invalid MiniCAD worker response.'));

// One child per launcher/working directory. Only an explicit rejection of the
// worker command permits fallback. Never replay a failed geometry operation.
export class SceneWorker {
    private child?: ChildProcessWithoutNullStreams;
    private ready = false;
    private unsupported = false;
    private disposed = false;
    private nextId = 0;
    private startupTimer?: NodeJS.Timeout;
    private startup?: { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void };
    private active?: Pending;
    private readonly queue: Pending[] = [];
    private readonly untrack: () => void;
    private lastUsed = Date.now();

    get idleSince(): number | undefined {
        return this.active || this.queue.length || this.startup ? undefined : this.lastUsed;
    }

    constructor(
        private readonly launcher: Launcher,
        private readonly cwd: string,
        private readonly timeoutMs = 300_000,
    ) {
        this.untrack = trackComputation(() => this.dispose());
    }

    warmUp(): Promise<void> {
        this.lastUsed = Date.now();
        if (this.disposed) return Promise.reject(cancelled());
        if (this.unsupported || (this.child && this.ready)) return Promise.resolve();
        if (this.startup) return this.startup.promise;
        let resolve!: () => void;
        let reject!: (error: Error) => void;
        const promise = new Promise<void>((done, failed) => {
            resolve = done;
            reject = failed;
        });
        this.startup = { promise, resolve, reject };
        try {
            if (!this.child) this.start();
        } catch (error) {
            this.fail(error instanceof Error ? error : protocolError());
        }
        return promise;
    }

    private finishStartup(error?: Error) {
        clearTimeout(this.startupTimer);
        this.startupTimer = undefined;
        const startup = this.startup;
        this.startup = undefined;
        if (error) startup?.reject(error);
        else startup?.resolve();
    }

    request(query: SceneQuery, signal: AbortSignal): Promise<unknown> {
        this.lastUsed = Date.now();
        if (this.disposed || signal.aborted) return Promise.reject(cancelled());
        if (this.unsupported) return Promise.resolve(undefined);
        return new Promise((resolve, reject) => {
            const id = ++this.nextId;
            const line = JSON.stringify({ ...query, id }) + '\n';
            const abort = () => this.cancel(item, cancelled());
            const item: Pending = {
                id,
                line,
                resolve,
                reject,
                cleanup: () => {
                    clearTimeout(item.timer);
                    signal.removeEventListener('abort', abort);
                },
            };
            signal.addEventListener('abort', abort, { once: true });
            this.queue.push(item);
            this.pump();
        });
    }

    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.untrack();
        for (const pending of this.queue.splice(0)) {
            pending.cleanup();
            pending.reject(cancelled());
        }
        this.fail(cancelled());
    }

    private cancel(item: Pending, error: Error) {
        if (this.active === item) {
            // Nothing has been sent yet: cancelling one caller must not abort
            // the shared initialization or other callers waiting for it.
            if (!this.ready) return this.finish(undefined, error);
            return this.fail(error);
        }
        const index = this.queue.indexOf(item);
        if (index < 0) return;
        this.queue.splice(index, 1);
        item.cleanup();
        item.reject(error);
    }

    private pump() {
        if (this.disposed || this.active || !this.queue.length) return;
        this.active = this.queue.shift();
        try {
            if (!this.child) this.start();
            else if (this.ready) this.write();
        } catch (error) {
            this.fail(error instanceof Error ? error : protocolError());
        }
    }

    private write() {
        const child = this.child;
        const item = this.active;
        if (!child || !item || item.timer) return;
        item.timer = setTimeout(() => this.cancel(item, new Error(t('MiniCAD operation timed out.'))), this.timeoutMs);
        child.stdin.write(item.line, 'utf8', (error) => {
            if (error && this.child === child) this.fail(error);
        });
    }

    private finish(value: unknown, error?: Error) {
        this.lastUsed = Date.now();
        const current = this.active;
        this.active = undefined;
        if (current) {
            current.cleanup();
            if (error) current.reject(error);
            else current.resolve(value);
        }
        queueMicrotask(() => this.pump());
    }

    private fail(error: Error) {
        const child = this.child;
        this.child = undefined;
        this.ready = false;
        this.finishStartup(error);
        if (child && child.exitCode === null && child.signalCode === null) stopProcess(child);
        this.finish(undefined, error);
    }

    private start() {
        this.ready = false;
        const child = spawn(this.launcher.path, [...(this.launcher.args ?? []), '3d', 'worker'], {
            cwd: this.launcher.cwd ?? this.cwd,
            windowsHide: true,
            detached: process.platform !== 'win32',
            env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
            stdio: 'pipe',
        });
        this.child = child;
        this.startupTimer = setTimeout(() => {
            if (this.child === child) this.fail(new Error(t('MiniCAD operation timed out.')));
        }, this.timeoutMs);
        let diagnostics = '';
        let size = 0;
        let chunks: Buffer[] = [];
        const fail = (error: Error) => {
            if (this.child === child) this.fail(error);
        };
        child.on('error', fail);
        child.stdin.on('error', fail);
        child.stdout.on('error', fail);
        child.stderr.on('error', fail);
        child.stderr.setEncoding('utf8').on('data', (data: string) => {
            diagnostics = (diagnostics + data).slice(-4096);
        });
        child.stdout.on('data', (chunk: Buffer) => {
            if (this.child !== child) return;
            let start = 0;
            while (start < chunk.length) {
                const newline = chunk.indexOf(10, start);
                const end = newline === -1 ? chunk.length : newline;
                size += end - start;
                if (size > MAX_REPLY) return fail(protocolError());
                chunks.push(chunk.subarray(start, end));
                if (newline === -1) return;
                try {
                    const message: unknown = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
                    chunks = [];
                    size = 0;
                    this.receive(message);
                } catch {
                    return fail(protocolError());
                }
                start = end + 1;
            }
        });
        child.once('close', (code, signal) => {
            if (this.child !== child) return;
            this.child = undefined;
            if (
                !this.ready &&
                code === 2 &&
                /invalid choice[^\n]*worker|worker[^\n]*invalid choice/i.test(diagnostics)
            ) {
                this.unsupported = true;
                this.finishStartup();
                for (const pending of this.queue.splice(0)) {
                    pending.cleanup();
                    pending.resolve(undefined);
                }
                this.finish(undefined);
                return;
            }
            this.fail(new Error(t('MiniCAD worker stopped ({0}).', String(signal ?? code)) + ' ' + diagnostics.trim()));
        });
    }

    private receive(message: unknown) {
        if (!record(message)) throw protocolError();
        if (!this.ready) {
            if (message.ready !== 1) throw protocolError();
            this.ready = true;
            this.finishStartup();
            this.write();
            return;
        }
        if (!this.active || message.id !== this.active.id) throw protocolError();
        if (typeof message.error === 'string') this.finish(undefined, new Error(message.error));
        else if (record(message.result)) this.finish(message.result);
        else throw protocolError();
    }
}
