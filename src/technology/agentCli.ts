import { inspectModel } from './modelInspection';
import * as path from 'node:path';
import type { Settings, RunResult } from '../core/model';
import { execute, rawJob } from '../workflow/workflow';
import { ToolLibrary } from './library';
import { bundledCatalog } from './catalogFile';
import { CuttingDataStore } from './cuttingDatabase';
import { queries, queryTechnology } from './agentSelection';
import { useTool, validateCam, verificationRequest, verificationResult } from './agentService';
import { withRecipeFile, writeNativeRecipe } from '../minicad/nativeRecipe';
import { forAgent } from '../workflow/agentResult';
import type { Invocation } from '../commands/commands';

export const actions = [
    ...queries,
    'inspect_model',
    'use_library_tool',
    'validate_cam',
    'generate_cam',
    'verify_program',
].map((n) => n.replaceAll('_', '-'));
export async function executeAgent(
    action: string,
    input: Record<string, unknown>,
    settings: Settings,
    signal: AbortSignal,
    run: (command: string, request: Invocation) => Promise<RunResult>,
) {
    const mode = action.replaceAll('-', '_');
    if (mode === 'inspect_model') return inspectModel(input, settings, run, signal);
    if (mode === 'verify_program') return verificationResult(await run('runPreset', verificationRequest(input)));
    const store = new CuttingDataStore(process.env.CADCAM_TECHNOLOGY_DATABASE || bundledCatalog, false);
    async function inspect(args: string[]) {
        const response = await execute([rawJob('minicad', args, settings)], settings, {
            signal,
            log: (text) => process.stderr.write(text),
        });
        if (response.status !== 'ok') throw Error(response.error ?? 'MiniCAD failed.');
        return response.steps[0]?.report;
    }
    const library = new ToolLibrary(inspect, process.env.CADCAM_TOOL_LIBRARY_DATABASE || undefined);
    if (mode === 'use_library_tool') return (await useTool(input, settings, library, signal)).value;
    if (mode === 'validate_cam' || mode === 'generate_cam') {
        const checked = await validateCam(input, settings, store, () => library.list(), inspect);
        if (checked.status !== 'ok' || mode === 'validate_cam') return checked;
        if (typeof input.output !== 'string' || !/\.(cnc|dxf)$/i.test(input.output))
            throw Error('Supply a .cnc or .dxf output.');
        const target = path.resolve(settings.workspaceFolder, input.output);
        const source = path.resolve(settings.workspaceFolder, String(input.source));
        return withRecipeFile(async (file) => {
            await writeNativeRecipe(file, input.recipe);
            return forAgent(
                await run('generateCamOperations', { inputs: { source, recipe: file }, outputs: { result: target } }),
            );
        }, settings.workspaceFolder);
    }
    return queryTechnology(mode, input, store, () => library.list());
}
