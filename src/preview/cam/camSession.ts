import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from '../../core/localization';
import { record } from '../../core/model';
import type { CamDraft, CamEdit } from '../../../types/protocol/preview';

/** One MiniCAD transaction: read `source`, apply the draft, write `output`. */
export type CamStep = {
    source: string;
    output: string;
    edits?: CamEdit[];
    order?: string[];
    regenerate?: string[];
} & Pick<CamDraft, 'setup' | 'tools' | 'turning_tools'>;

export type CamExcelStep = { source: string; output: string; overwrite?: boolean };
export type CamStockStep = { source: string; output?: string; operations?: string[] };
export type CamReport = Record<string, unknown>;
export type CamExports = {
    excel: (step: CamExcelStep, signal: AbortSignal) => Promise<CamReport>;
    stock: (step: CamStockStep, signal: AbortSignal) => Promise<CamReport>;
    inspect?: (source: string, signal: AbortSignal) => Promise<CamReport>;
};

export type CamWorker = (step: CamStep, signal: AbortSignal) => Promise<unknown>;
export type CamCli = (args: string[], signal: AbortSignal) => Promise<unknown>;

// MiniCAD builds with a worker but without the `cam` method reject the request
// before touching any file, so only this exact reply may fall back to the CLI.
const unsupportedMethod = /^Expected preview, stats or topology$/;

async function workerResult<T>(
    step: T,
    worker: (step: T, signal: AbortSignal) => Promise<unknown>,
    signal: AbortSignal,
) {
    signal.throwIfAborted();
    try {
        return await worker(step, signal);
    } catch (error) {
        if (!(error instanceof Error && unsupportedMethod.test(error.message))) throw error;
    }
}

const projectEdits = (draft: Pick<CamDraft, 'setup' | 'tools' | 'turning_tools'>) => ({
    ...(draft.setup !== undefined ? { setup: draft.setup } : {}),
    ...(draft.tools !== undefined ? { tools: draft.tools } : {}),
    ...(draft.turning_tools !== undefined ? { turning_tools: draft.turning_tools } : {}),
});

function report(value: unknown): CamReport {
    if (!record(value)) throw new Error(t('Invalid MiniCAD worker response.'));
    return value;
}

export async function runCamExcel(
    step: CamExcelStep,
    worker: (step: CamExcelStep, signal: AbortSignal) => Promise<unknown>,
    cli: CamCli,
    signal: AbortSignal,
) {
    const result = await workerResult(step, worker, signal);
    if (result !== undefined) return report(result);
    signal.throwIfAborted();
    return report(
        await cli(
            [
                'cam',
                'export-excel',
                step.source,
                '-o',
                step.output,
                '--json',
                ...(step.overwrite ? ['--overwrite'] : []),
            ],
            signal,
        ),
    );
}

export async function runCamStock(
    step: CamStockStep,
    worker: (step: CamStockStep, signal: AbortSignal) => Promise<unknown>,
    cli: CamCli,
    signal: AbortSignal,
) {
    const result = await workerResult(step, worker, signal);
    if (result !== undefined) return report(result);
    signal.throwIfAborted();
    return report(
        await cli(
            [
                'cam',
                'stock-removal',
                step.source,
                '--json',
                ...(step.output ? ['-o', step.output] : []),
                ...(step.operations?.length ? ['--operations', ...step.operations] : []),
            ],
            signal,
        ),
    );
}

/** Prefer one warm worker request; older MiniCAD builds use one CLI call per stage. */
export async function runCamStep(step: CamStep, worker: CamWorker, cli: CamCli, signal: AbortSignal) {
    if ((await workerResult(step, worker, signal)) !== undefined) return;
    const directory = path.dirname(step.output);
    const stages: string[][] = [];
    const fields = projectEdits(step);
    if (step.edits !== undefined || Object.keys(fields).length) {
        const recipe = path.join(directory, 'edit.json');
        await writeFile(
            recipe,
            JSON.stringify({ version: 1, ...(step.edits !== undefined ? { operations: step.edits } : {}), ...fields }),
            { flag: 'wx' },
        );
        stages.push(['edit', '--recipe', recipe]);
    }
    if (step.order) stages.push(['reorder', '--operations', ...step.order]);
    if (step.regenerate) stages.push(['regenerate', '--operations', ...step.regenerate]);
    let input = step.source;
    for (const [index, [action, ...options]] of stages.entries()) {
        signal.throwIfAborted();
        const output = index === stages.length - 1 ? step.output : path.join(directory, `${action}.cnc`);
        await cli(['cam', action, input, '-o', output, '--json', ...options], signal);
        input = output;
    }
}

const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const empty = (): CamDraft => ({ operations: [] });
const changed = (draft: CamDraft) =>
    !!(draft.operations.length || draft.order || Object.keys(projectEdits(draft)).length);

export type CamAction = 'regenerate' | 'save' | 'discard';

/**
 * Unsaved CAM state of one .cnc document. The draft is plain data and costs no
 * MiniCAD call; `working` is a recalculated project that is not on disk yet.
 */
export class CamSession {
    working?: Buffer;
    private draft = empty();
    private baseHash?: string;
    private readonly applied = new WeakSet<CamDraft>();
    private tail: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly source: string,
        private readonly run: (step: CamStep, signal: AbortSignal) => Promise<void>,
        private readonly write: (data: Buffer) => PromiseLike<void>,
        private readonly exports?: CamExports,
    ) {}

    get state() {
        const unsaved = !!this.working || changed(this.draft);
        return { ...this.draft, unsaved };
    }

    /** Pin the bytes decoded for the panel, before any edit or native call. */
    loaded(data: Buffer) {
        if (!this.working && !changed(this.draft)) this.baseHash = digest(data);
    }

    private async disk() {
        const data = await readFile(this.source);
        if (this.baseHash !== undefined && digest(data) !== this.baseHash)
            throw new Error(t('The CNC file changed on disk. Discard the CAM changes and repeat them.'));
        return data;
    }

    setDraft(draft: CamDraft) {
        // Repeated messages from queued actions must not create a newer draft identity.
        if (JSON.stringify(this.draft) !== JSON.stringify(draft)) this.draft = structuredClone(draft);
    }

    /** Keep an export isolated until its destination has been written.
     * On failure the webview can still undo against the original working copy. */
    exportDraft<T extends { status: string }>(action: (copy: CamSession) => Promise<T>) {
        const draft = this.draft;
        return this.enqueue(async () => {
            const copy = new CamSession(this.source, this.run, this.write, this.exports);
            copy.working = this.working;
            copy.baseHash = this.baseHash;
            copy.draft = this.applied.has(draft) ? empty() : draft;
            const result = await action(copy);
            if (result.status === 'ok' && copy.working !== this.working) {
                this.working = copy.working;
                this.baseHash = copy.baseHash;
                this.applied.add(draft);
                if (this.draft === draft) this.draft = empty();
            }
            return result;
        });
    }

    /** Actions on one document run strictly in order; none is silently dropped. */
    perform(action: CamAction, ids: string[], signal: AbortSignal): Promise<void> {
        const draft = this.draft;
        const selected = [...ids];
        return this.enqueue(() => this.execute(action, selected, signal, draft));
    }

    private enqueue<T>(action: () => Promise<T>): Promise<T> {
        const result = this.tail.then(action);
        this.tail = result.catch(() => undefined);
        return result;
    }

    exportExcel(destination: string, signal: AbortSignal): Promise<CamReport> {
        return this.materialize(signal, async (source) => {
            if (!this.exports) throw new Error(t('CAM export is unavailable.'));
            return this.exports.excel({ source, output: destination }, signal);
        });
    }

    stock(operations: string[], output: string, signal: AbortSignal): Promise<CamReport> {
        return this.materialize(signal, async (source) => {
            if (!this.exports) throw new Error(t('CAM export is unavailable.'));
            return this.exports.stock({ source, output, ...(operations.length ? { operations } : {}) }, signal);
        });
    }

    inspect(signal: AbortSignal): Promise<CamReport> {
        return this.materialize(
            signal,
            async (source) => {
                if (!this.exports?.inspect) throw new Error(t('CAM export is unavailable.'));
                return this.exports.inspect(source, signal);
            },
            false,
        );
    }

    private materialize<T>(signal: AbortSignal, action: (source: string) => Promise<T>, applyDraft = true) {
        const draft = this.draft;
        return this.enqueue(async () => {
            signal.throwIfAborted();
            if (applyDraft && changed(draft) && !this.applied.has(draft)) await this.recalculate(draft, [], signal);
            const temporary = await mkdtemp(path.join(path.dirname(this.source), '.cadcam-export-'));
            try {
                const source = path.join(temporary, 'input.cnc');
                await writeFile(source, this.working ?? (await this.disk()));
                signal.throwIfAborted();
                return await action(source);
            } finally {
                await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
            }
        });
    }

    private async execute(action: CamAction, ids: string[], signal: AbortSignal, snapshot: CamDraft) {
        signal.throwIfAborted();
        if (action === 'discard') {
            this.working = undefined;
            this.baseHash = undefined;
            this.applied.add(snapshot);
            if (this.draft === snapshot) this.draft = empty();
            return;
        }
        const draft = this.applied.has(snapshot) ? empty() : snapshot;
        if (changed(draft) || action === 'regenerate')
            await this.recalculate(draft, action === 'regenerate' ? ids : [], signal);
        if (action !== 'save' || !this.working) return;
        await this.disk();
        signal.throwIfAborted();
        await this.write(this.working);
        this.baseHash = digest(this.working);
        this.working = undefined;
    }

    private async recalculate(draft: CamDraft, regenerate: string[], signal: AbortSignal) {
        const temporary = await mkdtemp(path.join(path.dirname(this.source), '.cadcam-edit-'));
        try {
            const data = this.working ?? (await this.disk());
            const input = path.join(temporary, 'input.cnc');
            const output = path.join(temporary, 'output.cnc');
            await writeFile(input, data);
            await this.run(
                {
                    source: input,
                    output,
                    ...(draft.operations.length ? { edits: draft.operations } : {}),
                    ...(draft.order ? { order: draft.order } : {}),
                    ...(regenerate.length ? { regenerate } : {}),
                    ...projectEdits(draft),
                },
                signal,
            );
            const working = await readFile(output);
            signal.throwIfAborted();
            this.baseHash ??= digest(data);
            this.working = working;
            this.applied.add(draft);
            // A newer draft may have arrived from another panel while MiniCAD was running.
            if (this.draft === draft) this.draft = empty();
        } finally {
            await rm(temporary, { recursive: true, force: true }).catch(() => undefined);
        }
    }
}
