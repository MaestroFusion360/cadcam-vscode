import { summary, excerpt } from '../runtime/diagnostics';
import { randomUUID } from 'node:crypto';
import type { Memento } from 'vscode';
import type { RunResult } from '../core/model';
import type { Invocation } from '../commands/commands';

const historyKey = 'cadcam.runHistory.v1';
const maxRuns = 30;
const maxFiles = 30;
const maxReplayBytes = 512 * 1024;

export interface RunReplay {
    command: string;
    request: Invocation;
    preset: boolean;
    workingDirectory?: string;
}

export interface RunEntry {
    id: string;
    title: string;
    workspaceFolder: string;
    finishedAt: number;
    durationMs?: number;
    steps?: string[];
    stderr?: string;
    status: RunResult['status'];
    files: string[];
    fileCount: number;
    directory?: string;
    error?: string;
    replay?: RunReplay;
}

// Keep the original input and parameter choices, but use the normal destination
// prompts for declared outputs instead of reusing paths that may already exist.
export function repeatInvocation(entry: RunEntry) {
    if (!entry.replay) {
        return undefined;
    }
    const { command, request, preset, workingDirectory } = structuredClone(entry.replay);
    request.workspaceFolder = entry.workspaceFolder;
    request.interactive = true;
    if (preset && Object.keys(request.outputs ?? {}).length) {
        request.outputs = Object.fromEntries(Object.entries(request.outputs ?? {}).filter(([, value]) => !value));
        delete request.outputDirectory;
    }
    return { command, request, ...(workingDirectory === undefined ? {} : { workingDirectory }) };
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

    record(title: string, workspaceFolder: string, result: RunResult, replay?: RunReplay) {
        const entry: RunEntry = {
            id: randomUUID(),
            title,
            workspaceFolder,
            finishedAt: Date.now(),
            status: result.status,
            files: result.files.slice(0, maxFiles),
            fileCount: result.files.length,
            directory: result.runDirectory,
            error: result.error && excerpt(result.error).slice(0, 500),
            durationMs: result.durationMs,
            steps: summary(result),
            stderr:
                result.status === 'error' ? excerpt(result.steps.at(-1)?.stderr?.trim() ?? '') || undefined : undefined,
            replay:
                replay && Buffer.byteLength(JSON.stringify(replay)) <= maxReplayBytes
                    ? structuredClone(replay)
                    : undefined,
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
