import * as path from 'node:path';
import type { Invocation } from '../commands';
import { t } from '../localization';
import { Preset, Settings, record } from '../model';
import { resolveWorkingDirectory } from '../settings';
import { Job, Prompts } from '../workflow';
import { nativeValidationArgs, withRecipeFile, writeNativeRecipe } from './nativeRecipe';
import { buildCadRecipe, CadRecipe } from './cadRecipe';
import { buildCamRecipe, CamRecipe } from './camRecipe';
import { RecipeCancelled, RecipePrompts, choices, enter, number, pick, positive, required } from './recipePrompts';
import {
    contourOptions,
    inspectDrawing,
    modelNames,
    parseHandles,
    pickContours,
    pickDrawingContours,
} from './selection';
import { buildSceneRecipe, importedScene, isModelFile, modelFile, SceneRecipe } from './sceneRecipe';

export { withRecipeFile };

export type GeneratedRecipe =
    | { kind: 'cad'; field: 'recipe'; value: CadRecipe }
    | { kind: 'cam'; field: 'recipe'; value: CamRecipe }
    | { kind: 'scene'; field: 'scene'; value: SceneRecipe };

const recipes: ReadonlyMap<
    string,
    { kind: GeneratedRecipe['kind']; field: GeneratedRecipe['field']; source?: string }
> = new Map([
    ['createDrawing', { kind: 'cad', field: 'recipe' }],
    ['applyCadRecipe', { kind: 'cad', field: 'recipe', source: 'source' }],
    ['generateCamOperations', { kind: 'cam', field: 'recipe', source: 'source' }],
    ['create3DModel', { kind: 'scene', field: 'scene' }],
    ['inspect3DModel', { kind: 'scene', field: 'scene' }],
    ['export3DModel', { kind: 'scene', field: 'scene' }],
    ['transfer3DToCam', { kind: 'scene', field: 'scene' }],
    ['json-to-drawing', { kind: 'cad', field: 'recipe' }],
    ['json-to-step', { kind: 'scene', field: 'scene' }],
    ['3d-to-cam', { kind: 'scene', field: 'scene' }],
    ['dxf-to-nc', { kind: 'cam', field: 'recipe', source: 'drawing' }],
] as const);

const directModels = new Set(['inspect3DModel', 'export3DModel']);
export const profileCommands = new Set(['extrudeProfiles', 'revolveProfiles']);

function asMeshExport(preset: Preset, mesh: boolean): Preset {
    if (!mesh || !['create3DModel', 'export3DModel'].includes(preset.id)) return preset;
    const result = preset.outputs!.result;
    return {
        ...preset,
        outputs: { result: { ...result, path: path.parse(result.path!).name + '.stl', extensions: ['stl'] } },
    };
}

function withDirectModel(preset: Preset, source: string): Preset {
    if (preset.inputs?.source) return preset;
    const [step] = preset.steps;
    const args = (step.args ?? []).filter((arg) => (typeof arg === 'string' ? arg !== '${scene}' : arg.equals !== ''));
    return asMeshExport(
        {
            ...preset,
            inputs: { source: { ...modelFile, label: t(modelFile.label) } },
            steps: [
                {
                    ...step,
                    args: ['--source', '${source}', ...args],
                    inputs: ['${source}'],
                },
            ],
        },
        path.extname(source).toLowerCase() === '.stl',
    );
}

async function prepareProfiles(preset: Preset, request: Invocation, cwd: string, prompts: Prompts, ui: RecipePrompts) {
    const inputs = { ...request.inputs };
    inputs.source = path.resolve(cwd, inputs.source ?? required(await prompts.input(preset.inputs!.source)));
    ui = { ...ui, activeFile: inputs.source };
    const parameters = { ...request.parameters };
    if (ui.profileEditor) {
        const edited = await ui.profileEditor(
            preset.id === 'extrudeProfiles' ? 'extrude' : 'revolve',
            inputs.source,
            parameters,
        );
        if (!edited) throw new RecipeCancelled();
        return { ...request, inputs, parameters: { ...parameters, ...edited } };
    }
    if (parameters.handles === undefined) {
        const { drawing } = await inspectDrawing(ui, inputs.source);
        const contours = contourOptions(drawing, true);
        const handles = await pickDrawingContours(ui, contours, 'Select closed profiles');
        if (handles) {
            parameters.handles = handles.join(' ');
        } else {
            const method = await pick(
                ui,
                'Closed profiles to use',
                choices({
                    all: 'All closed profiles',
                    ...(contours.length ? { pick: 'Select profiles' } : {}),
                    handles: 'Enter entity handles',
                }),
            );
            if (method !== 'all') {
                parameters.handles =
                    method === 'pick'
                        ? (await pickContours(ui, contours)).join(' ')
                        : await enter(ui, 'Entity handles', (value) =>
                              parseHandles(value) ? undefined : t('Enter hexadecimal entity handles.'),
                          );
            }
        }
        if (!parameters.handles) delete parameters.handles;
    }
    parameters.plane ??= await pick(ui, 'Construction plane', choices({ XY: 'XY', XZ: 'XZ', YZ: 'YZ' }));
    if (preset.id === 'extrudeProfiles') {
        parameters.thickness ??= String(await number(ui, 'Extrusion depth (mm)', positive));
    } else {
        parameters.axis ??= await pick(ui, 'Revolution axis in the profile plane', choices({ X: 'X', Y: 'Y' }));
        parameters.angle ??= String(
            await number(ui, 'Revolution angle (degrees)', (value) => value > 0 && value <= 360),
        );
    }
    return { ...request, inputs, parameters };
}

async function selectBody(ui: RecipePrompts, names: string[], allowAll: boolean) {
    if (!names.length) throw new Error(t('MiniCAD did not return any 3D bodies.'));
    if (names.length === 1) return names[0];
    return pick(ui, 'Select a 3D body', [
        ...(allowAll ? [{ value: '', label: t('All bodies') }] : []),
        ...names.map((name) => ({ value: name, label: name })),
    ]);
}

export async function prepareMiniCad(
    preset: Preset,
    request: Invocation,
    settings: Settings,
    prompts: Prompts,
    ui: RecipePrompts,
    key: string,
    saved?: GeneratedRecipe,
): Promise<{ preset: Preset; request: Invocation; draft?: GeneratedRecipe }> {
    const cwd = resolveWorkingDirectory(settings, request.cwd);
    if (profileCommands.has(key)) {
        return { preset, request: await prepareProfiles(preset, request, cwd, prompts, ui) };
    }
    const spec = recipes.get(key);
    if (!spec) return { preset, request };
    const inputs = { ...request.inputs };
    const parameters = { ...request.parameters };
    const active = ui.activeFile;
    const field = spec.field;
    let draft = saved;

    if (
        !draft &&
        inputs[field] === undefined &&
        directModels.has(key) &&
        (inputs.source || (active && isModelFile(active)))
    ) {
        inputs.source ??= active!;
        parameters.object ??= '';
        return { preset: withDirectModel(preset, inputs.source), request: { ...request, inputs, parameters } };
    }
    if (!draft && inputs[field] === undefined && key === 'createDrawing' && ui.drawingEditor) {
        draft = { kind: 'cad', field: 'recipe', value: await buildCadRecipe(ui) };
    } else if (!draft && inputs[field] === undefined && key === 'create3DModel' && ui.sceneEditor) {
        draft = { kind: 'scene', field: 'scene', value: await buildSceneRecipe(ui, false, true) };
    } else if (!draft && inputs[field] === undefined) {
        const mode = await pick(
            ui,
            field === 'scene' ? '3D model input' : 'Recipe input',
            choices({
                build: field === 'scene' ? 'Build a 3D scene' : 'Enter parameters',
                ...(field === 'scene' && key === 'transfer3DToCam' && active && isModelFile(active)
                    ? { active: 'Use the active STEP or STL' }
                    : {}),
                ...(directModels.has(key) || key === 'transfer3DToCam' ? { model: 'Open a STEP or STL model' } : {}),
                file: 'Use an existing recipe file',
            }),
        );
        if (mode === 'file') {
            inputs[field] = required(await prompts.input(preset.inputs![field]));
        } else if (mode === 'model' || mode === 'active') {
            const source = mode === 'active' ? active! : required(await ui.file(modelFile));
            if (directModels.has(key)) {
                if (!isModelFile(source)) throw new Error(t('Select a STEP or STL file.'));
                parameters.object ??= '';
                return {
                    preset: withDirectModel(preset, source),
                    request: { ...request, inputs: { ...inputs, source }, parameters },
                };
            }
            draft = { kind: 'scene', field: 'scene', value: importedScene(source) };
        } else if (spec.kind === 'scene') {
            draft = {
                kind: 'scene',
                field: 'scene',
                value: await buildSceneRecipe(ui, key === 'json-to-step', true),
            };
        } else {
            const sourceKey = spec.source;
            const source = sourceKey
                ? path.resolve(cwd, inputs[sourceKey] ?? required(await prompts.input(preset.inputs![sourceKey])))
                : undefined;
            if (sourceKey) inputs[sourceKey] = source!;
            draft =
                spec.kind === 'cad'
                    ? { kind: 'cad', field: 'recipe', value: await buildCadRecipe(ui, source) }
                    : { kind: 'cam', field: 'recipe', value: await buildCamRecipe(ui, source!, key === 'dxf-to-nc') };
        }
    }

    const evaluated =
        draft?.kind === 'scene' &&
        (draft.value.actions?.length || draft.value.objects.some(({ assembly }) => assembly === true))
            ? await withRecipeFile(async (file) => {
                  await writeNativeRecipe(file, draft!.value);
                  return ui.inspect(nativeValidationArgs('scene', file));
              })
            : undefined;
    if (field === 'scene' && preset.parameters?.object && parameters.object === undefined) {
        const names =
            evaluated !== undefined
                ? modelNames(evaluated)
                : draft?.kind === 'scene'
                  ? draft.value.objects.map(({ name }) => name)
                  : modelNames(await ui.inspect(['3d', 'stats', '--json', '--', path.resolve(cwd, inputs.scene)]));
        parameters.object = await selectBody(ui, names, directModels.has(key));
    }
    if (draft?.kind === 'scene') {
        const includesMesh =
            record(evaluated) && Array.isArray(evaluated.objects)
                ? evaluated.objects.some(
                      (object: unknown) =>
                          record(object) &&
                          object.kind === 'stl' &&
                          (!parameters.object || parameters.object === object.name),
                  )
                : draft.value.objects.some(
                      ({ name, source }) =>
                          source &&
                          path.extname(source).toLowerCase() === '.stl' &&
                          (!parameters.object || parameters.object === name),
                  );
        preset = asMeshExport(preset, includesMesh);
    }
    if (key === 'transfer3DToCam' && inputs.drawing === undefined) {
        const existing =
            active && preset.inputs?.drawing.extensions?.includes(path.extname(active).slice(1).toLowerCase())
                ? active
                : undefined;
        const mode = await pick(
            ui,
            'CNC project for the reference',
            choices({
                new: 'Create a new CNC project',
                ...(existing ? { active: 'Use the active drawing or project' } : {}),
                file: 'Choose a drawing or project',
            }),
        );
        inputs.drawing =
            mode === 'active'
                ? existing!
                : mode === 'new'
                  ? ''
                  : required(await ui.file({ ...preset.inputs!.drawing, optional: false }));
    }
    return { preset, request: { ...request, inputs, parameters }, draft };
}

export function directModelPreset(preset: Preset, request: Invocation) {
    if (!directModels.has(preset.id) || !request.inputs?.source) return preset;
    if (Object.hasOwn(request.inputs, 'scene')) throw new Error(t('Choose a model file or a scene recipe.'));
    if (!isModelFile(request.inputs.source)) throw new Error(t('Select a STEP or STL file.'));
    return withDirectModel(preset, request.inputs.source);
}

export function profileArguments(id: string, jobs: Job[], parameters: Record<string, string>) {
    if (!profileCommands.has(id)) return;
    if (parameters.handles) {
        const handles = parseHandles(parameters.handles);
        if (!handles) throw new Error(t('Enter hexadecimal entity handles.'));
        jobs[0].args.push('--handles', ...handles);
    }
    const distance = Number(parameters.thickness ?? parameters.angle);
    if (!Number.isFinite(distance) || distance <= 0 || (id === 'revolveProfiles' && distance > 360)) {
        throw new Error(t('Enter a positive depth or an angle greater than 0 and up to 360 degrees.'));
    }
}

export function validationArguments(draft: GeneratedRecipe, file: string, source?: string) {
    return nativeValidationArgs(draft.kind, file, source);
}

export async function writeRecipe(draft: GeneratedRecipe, file: string) {
    await writeNativeRecipe(file, draft.value);
}
