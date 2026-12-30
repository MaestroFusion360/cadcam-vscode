import * as path from 'node:path';
import type { Settings } from '../core/model';
import { resolveWorkingDirectory } from '../config/settings';
import { SceneWorker } from './sceneWorker';

// The process belongs to the extension, not to an editor panel. The effective
// working directory and launcher must match: relative input paths and launcher
// arguments can differ between workspace folders or explicit cwd overrides.
export class SceneWorkers {
    private readonly workers = new Map<string, SceneWorker>();
    private disposed = false;
    private readonly timer: NodeJS.Timeout;

    constructor(
        private readonly maxIdle = 4,
        private readonly idleMs = 60_000,
    ) {
        this.timer = setInterval(() => this.prune(), Math.min(idleMs, 30_000));
        this.timer.unref();
    }

    private prune(keep?: SceneWorker) {
        const idle = [...this.workers.entries()]
            .filter(([, worker]) => worker !== keep && worker.idleSince !== undefined)
            .sort((a, b) => a[1].idleSince! - b[1].idleSince!);
        let remaining = idle.length;
        for (const [key, worker] of idle) {
            if (remaining <= this.maxIdle && Date.now() - worker.idleSince! < this.idleMs) break;
            worker.dispose();
            this.workers.delete(key);
            remaining--;
        }
    }

    get isDisposed() {
        return this.disposed;
    }

    get(settings: Settings, cwd?: string): SceneWorker {
        if (this.disposed) throw new Error('MiniCAD worker pool is disposed.');
        const launcher = settings.launchers.minicad;
        const directory = path.resolve(launcher.cwd ?? resolveWorkingDirectory(settings, cwd));
        const key = JSON.stringify([launcher.path, launcher.args ?? [], directory]);
        let worker = this.workers.get(key);
        if (!worker) {
            worker = new SceneWorker(launcher, directory);
            this.workers.set(key, worker);
        }
        this.prune(worker);
        return worker;
    }

    dispose() {
        this.disposed = true;
        clearInterval(this.timer);
        for (const worker of this.workers.values()) worker.dispose();
        this.workers.clear();
    }
}
