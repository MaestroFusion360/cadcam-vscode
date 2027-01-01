import { nativeCommand, nativeArgv } from '../commands/nativeCommands';
import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import { record, type Settings, type RunResult } from '../core/model';
import { assertWithinRoots } from '../workflow/destinations';
import { isToolKind } from './rules';
import { type LibraryTool, type LibrarySnapshot, type ToolLibrary, fingerprint, positive } from './library';
import type { CuttingDataStore } from './cuttingDatabase';
import { checkRecipe } from './agentValidation';
import { withRecipeFile, writeNativeRecipe } from '../minicad/nativeRecipe';
function sourcePath(value: unknown, settings: Settings) {
    if (typeof value !== 'string' || !/\.(dxf|cnc)$/i.test(value)) throw Error('Choose a DXF or CNC project.');
    return path.resolve(settings.workspaceFolder, value);
}
async function newProjectOutput(source: string, output: unknown, settings: Settings) {
    const target = sourcePath(output, settings);
    const sidecar = (filename: string) =>
        /\.dxf$/i.test(filename) ? [filename, filename.slice(0, -4) + '.cam.json'] : [filename];
    const inputs = sidecar(source),
        outputs = sidecar(target);
    if (inputs.some((file) => outputs.some((other) => path.relative(file, other) === '')))
        throw Error('Choose a separate output project.');
    if (settings.allowedRoots) await assertWithinRoots(settings.allowedRoots, [...inputs, ...outputs]);
    if (
        await stat(source).then(
            (value) => !value.isFile(),
            () => true,
        )
    )
        throw Error('Source project is unavailable.');
    for (const filename of outputs) {
        if (
            await stat(filename).then(
                () => true,
                (error: NodeJS.ErrnoException) => {
                    if (error.code === 'ENOENT') return false;
                    throw error;
                },
            )
        )
            throw Error('Output already exists. Choose a new project path.');
    }
    return target;
}
function findTool(tools: LibraryTool[], value: unknown) {
    if (!record(value) || !isToolKind(value.kind) || typeof value.key !== 'string')
        throw Error('Choose a tool library record.');
    const found = tools.find((entry) => entry.kind === value.kind && entry.key === value.key);
    if (!found) throw Error('Tool is no longer in the library. Refresh and retry.');
    return found;
}

export async function useTool(
    input: Record<string, unknown>,
    settings: Settings,
    lib: ToolLibrary,
    signal: AbortSignal,
) {
    const source = sourcePath(input.source, settings);
    const target = await newProjectOutput(source, input.output, settings);
    const entry = findTool((await lib.list()).tools, input);
    const number = input.number;
    if (
        number !== undefined &&
        (!positive(number) || !Number.isInteger(number) || number > (entry.kind === 'milling' ? 9999 : 99))
    )
        throw Error('Invalid project tool number.');
    if (input.fingerprint !== fingerprint(entry))
        throw Error('Missing or stale fingerprint. Select the library tool again.');
    signal.throwIfAborted();
    return { value: await lib.use(entry, source, target, number), target };
}

export async function validateCam(
    input: Record<string, unknown>,
    settings: Settings,
    store: CuttingDataStore,
    list: () => Promise<LibrarySnapshot>,
    inspect: (args: string[]) => Promise<unknown>,
) {
    const source = sourcePath(input.source, settings);
    if (settings.allowedRoots)
        await assertWithinRoots(settings.allowedRoots, [
            source,
            ...(/\.dxf$/i.test(source) ? [source.slice(0, -4) + '.cam.json'] : []),
        ]);
    const recipe = input.recipe;
    if (
        !record(recipe) ||
        recipe.version !== 1 ||
        !Array.isArray(recipe.operations) ||
        !recipe.operations.length ||
        !Array.isArray(input.checks) ||
        input.checks.length !== recipe.operations.length
    )
        throw Error('Supply one check per operation with the confirmed feature, strategy and selection facts.');
    const count = recipe.operations.length;
    const project = await inspect(
        nativeArgv(nativeCommand('minicad.cam.list')!, { source, summary: true, json: true }),
    );
    const snapshot = input.checks.every((c) => record(c) && c.machine === 'cutting')
        ? { database: '', tools: [] }
        : await list();
    const errors = checkRecipe(recipe, input.checks, project, store, snapshot);
    if (errors.length) return { status: 'error', stage: 'technology', errors };
    return withRecipeFile(async (file) => {
        await writeNativeRecipe(file, recipe);
        const report = await inspect(
            nativeArgv(nativeCommand('minicad.cam.validate')!, { source, recipe: file, json: true }),
        );
        if (
            !record(report) ||
            (report.status !== 'ok' && report.valid !== true && report.ok !== true) ||
            report.status === 'error' ||
            report.valid === false ||
            report.ok === false
        )
            throw Error(
                'MiniCAD validation failed: ' +
                    String(record(report) ? (report.error ?? report.status) : 'missing report'),
            );
        return { status: 'ok', stage: 'native', operations: count, warnings: report.warnings };
    }, settings.workspaceFolder);
}

export function verificationRequest(input: Record<string, unknown>) {
    if (
        typeof input.source !== 'string' ||
        !/\.(cnc|dxf)$/i.test(input.source) ||
        typeof input.outputDirectory !== 'string' ||
        !input.outputDirectory.trim()
    )
        throw Error('Supply a saved FANUC CAM project and outputDirectory.');
    return {
        preset: 'minicad-to-simulation',
        inputs: { project: input.source },
        outputDirectory: input.outputDirectory,
        workspaceFolder: typeof input.workspaceFolder === 'string' ? input.workspaceFolder : undefined,
        openPreview: false,
    };
}
export function verificationResult(run: RunResult) {
    const simulation = run.steps.find((s) => s.simulation && 'verdict' in s.simulation)?.simulation;
    const passed =
        run.status === 'ok' &&
        simulation?.status === 'completed' &&
        simulation.completion === 'complete' &&
        'verdict' in simulation &&
        simulation.verdict === 'passed';
    return {
        status: passed ? 'ok' : run.status === 'cancelled' ? 'cancelled' : 'error',
        simulation,
        files: run.files,
        error: run.error ?? (passed ? undefined : 'No completed passing EGP verification.'),
    };
}
