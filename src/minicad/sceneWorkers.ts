import * as path from 'node:path';
import type { Settings } from '../model';
import { resolveWorkingDirectory } from '../settings';
import { SceneWorker } from './sceneWorker';

// The process belongs to the extension, not to an editor panel. The effective
// working directory and launcher must match: relative input paths and launcher
// arguments can differ between workspace folders or explicit cwd overrides.
export class SceneWorkers {
    private readonly workers = new Map<string, SceneWorker>();
    private disposed = false;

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
        return worker;
    }

    dispose() {
        this.disposed = true;
        for (const worker of this.workers.values()) worker.dispose();
        this.workers.clear();
    }
}
