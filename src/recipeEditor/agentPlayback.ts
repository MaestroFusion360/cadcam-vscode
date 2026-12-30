import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { Uri } from 'vscode';
import { assertWithinRoots } from '../workflow/destinations';
import { nativeScenePreview, rebaseScene, withRecipeFile, writeNativeRecipe } from '../minicad/nativeRecipe';
import { record, Settings } from '../core/model';
import { runProcess } from '../runtime/processRunner';
import type { Job } from '../workflow/workflow';
import { playDrawingRecipe } from './drawing';
import { decodeDxf } from './drawingSource';
import { playSceneRecipe, SceneEditorHost } from './scene';
import { recipeFrames } from './recipeFrames';

export async function previewAgentRecipe(
    extension: Uri,
    command: string,
    job: Job,
    settings: Settings,
    host: SceneEditorHost,
    signal: AbortSignal,
    progress: (label: string) => void,
    log: (text: string) => void,
) {
    const scene = command === 'create3DModel' && job.args[0] === '3d' && job.args[1] === 'apply';
    const drawing = command === 'createDrawing' && job.args[0] === 'cad' && job.args[1] === 'apply';
    if (job.app !== 'minicad' || (!scene && !drawing) || job.inputs?.length !== 1) return;
    const source = job.inputs[0];
    const recipe: unknown = JSON.parse(await readFile(source, { encoding: 'utf8', signal }));
    if (!record(recipe) || recipe.version !== 1) return;
    const value = scene ? rebaseScene(recipe, path.dirname(source)) : recipe;
    if (scene && settings.allowedRoots && Array.isArray(value.objects)) {
        await assertWithinRoots(
            settings.allowedRoots,
            value.objects.flatMap((object: unknown) =>
                record(object) && typeof object.source === 'string' ? [object.source] : [],
            ),
        );
    }
    if (scene) {
        await playSceneRecipe(extension, host, source, signal, async (inspect, emit, active) => {
            for (const frame of recipeFrames(value, true)) {
                active.throwIfAborted();
                progress(frame.label);
                const result = await nativeScenePreview(inspect, frame.value, { separate: true });
                await emit({ type: 'inspection-preview', ...result, liveStep: frame.label });
            }
        });
    } else {
        await playDrawingRecipe(extension, signal, async (emit, active) => {
            for (const frame of recipeFrames(value, false)) {
                active.throwIfAborted();
                progress(frame.label);
                const drawing = await withRecipeFile(async (file) => {
                    const destination = path.join(path.dirname(file), 'frame.dxf');
                    await writeNativeRecipe(file, frame.value);
                    const result = await runProcess(
                        job.launcher,
                        ['cad', 'apply', '--new', '--recipe', file, '-o', destination, '--json'],
                        job.cwd,
                        { signal: active, log },
                    );
                    if (result.exitCode !== 0) throw new Error(result.stderr || 'MiniCAD drawing preview failed.');
                    return decodeDxf(await readFile(destination, { signal: active }));
                });
                await emit({ type: 'loaded', drawing, source: frame.label });
            }
        });
    }
}
