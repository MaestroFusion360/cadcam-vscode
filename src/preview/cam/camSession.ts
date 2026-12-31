import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from '../../core/localization';
import type { CamDraft } from '../../../types/protocol/preview';

import { projectEdits, type CamStep, type CamExports, type CamReport } from './camExecution';
export {
    runCamExcel,
    runCamStock,
    runCamStep,
    type CamStep,
    type CamExports,
    type CamReport,
    type CamWorker,
    type CamCli,
    type CamExcelStep,
    type CamStockStep,
} from './camExecution';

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
