import { randomUUID } from 'node:crypto';
import type { Memento } from 'vscode';
import type { RunResult } from './model';

const historyKey = 'cadcam.runHistory.v1';
const maxRuns = 30;
const maxFiles = 30;

export interface RunEntry {
    id: string;
    title: string;
    workspaceFolder: string;
    finishedAt: number;
    status: RunResult['status'];
    files: string[];
    fileCount: number;
    directory?: string;
    error?: string;
}

export class RunHistory {
    private runs: readonly RunEntry[];
    private pending = Promise.resolve();

    constructor(private readonly storage: Memento) {
        this.runs = storage.get<RunEntry[]>(historyKey, []);
    }

    get entries() {
        return this.runs;
    }

    clear() {
        return this.save([]);
    }

    record(title: string, workspaceFolder: string, result: RunResult) {
        const entry: RunEntry = {
            id: randomUUID(),
            title,
            workspaceFolder,
            finishedAt: Date.now(),
            status: result.status,
            files: result.files.slice(0, maxFiles),
            fileCount: result.files.length,
            directory: result.runDirectory,
            error: result.error?.slice(0, 500),
        };
        return this.save([entry, ...this.runs].slice(0, maxRuns));
    }

    private save(runs: readonly RunEntry[]) {
        this.runs = runs;
        // Queue snapshots so simultaneous commands cannot persist an older list last.
        this.pending = this.pending.catch(() => {}).then(() => this.storage.update(historyKey, runs));
        return this.pending;
    }
}
