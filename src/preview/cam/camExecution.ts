import { writeFile } from 'node:fs/promises';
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

export const projectEdits = (draft: Pick<CamDraft, 'setup' | 'tools' | 'turning_tools'>) => ({
    ...(draft.setup !== undefined ? { setup: draft.setup } : {}),
    ...(draft.tools !== undefined ? { tools: draft.tools } : {}),
    ...(draft.turning_tools !== undefined ? { turning_tools: draft.turning_tools } : {}),
});

function report(value: unknown): CamReport {
    if (!record(value)) throw new Error(t('Invalid MiniCAD worker response.'));
    return value;
}

async function runCamFallback<T>(
    step: T,
    worker: (step: T, signal: AbortSignal) => Promise<unknown>,
    cli: CamCli,
    signal: AbortSignal,
    args: (step: T) => string[],
) {
    const result = await workerResult(step, worker, signal);
    if (result !== undefined) return report(result);
    signal.throwIfAborted();
    return report(await cli(args(step), signal));
}

export async function runCamExcel(
    step: CamExcelStep,
    worker: (step: CamExcelStep, signal: AbortSignal) => Promise<unknown>,
    cli: CamCli,
    signal: AbortSignal,
) {
    return runCamFallback(step, worker, cli, signal, (current) => [
        'cam',
        'export-excel',
        current.source,
        '-o',
        current.output,
        '--json',
        ...(current.overwrite ? ['--overwrite'] : []),
    ]);
}

export async function runCamStock(
    step: CamStockStep,
    worker: (step: CamStockStep, signal: AbortSignal) => Promise<unknown>,
    cli: CamCli,
    signal: AbortSignal,
) {
    return runCamFallback(step, worker, cli, signal, (current) => [
        'cam',
        'stock-removal',
        current.source,
        '--json',
        ...(current.output ? ['-o', current.output] : []),
        ...(current.operations?.length ? ['--operations', ...current.operations] : []),
    ]);
}

/** Prefer one warm worker request; older MiniCAD builds use one CLI call per stage. */
export async function runCamStep(step: CamStep, worker: CamWorker, cli: CamCli, signal: AbortSignal) {
    if ((await workerResult(step, worker, signal)) !== undefined) return;
    signal.throwIfAborted();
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
