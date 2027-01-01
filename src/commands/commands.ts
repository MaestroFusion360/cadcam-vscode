import { localizePreset, createCommandCatalog, type CommandText } from './commandCatalog';
import { byId, rawApps, engineeringResourceProviders } from './commandRegistry';
export {
    commandIds,
    nativeCommandIds,
    engineeringResourceProviders,
    commandApplication,
    commandScope,
    miniCadCommandFormats,
} from './commandRegistry';
import { type Invocation, nativeArguments } from './commandContracts';
export { type Invocation, parseInvocation } from './commandContracts';
import { applyOperationVariant } from '../workflow/adapters';
import { t } from '../core/localization';
import {
    directModelPreset,
    prepareMiniCad,
    profileArguments,
    validationArguments,
    withRecipeFile,
    writeRecipe,
} from '../minicad/interactive';
import { RecipeCancelled, RecipePrompts } from '../minicad/recipePrompts';
import { writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { assertWithinRoots, repeatCliOutputs } from '../workflow/destinations';
import { App, Preset, RunResult, Settings, record, reportFromStdout } from '../core/model';
import { nativeArgv, nativeCommand } from './nativeCommands';
import { loadPresets } from '../recipes/presets';
import { loadUserPresets } from '../recipes/recipeStore';
import { resolveWorkingDirectory } from '../config/settings';
import { Job, Prompts, execute, preparePreset, rawJob } from '../workflow/workflow';
import { readAgentReport } from '../workflow/agentResult';

export interface CommandPrompts extends Prompts {
    miniCad?: RecipePrompts;
    preset(presets: Preset[]): Promise<Preset | undefined>;
    args(app: App): Promise<string[] | undefined>;
    native?(
        command: NonNullable<ReturnType<typeof nativeCommand>>,
    ): Promise<Pick<Invocation, 'options' | 'positionals'> | undefined>;
    presetError(error: unknown): void;
    savePreset?(id: string): Promise<boolean>;
}

type Run = (
    name: string,
    jobs: Job[],
    directory?: string,
    resolved?: Invocation,
    preset?: boolean,
    signal?: AbortSignal,
) => Promise<RunResult>;

async function postprocessFilename(
    settings: Settings,
    request: Invocation,
    variables: Readonly<Record<string, string>>,
    inspect?: (args: string[]) => Promise<unknown>,
    signal?: AbortSignal,
) {
    if (variables.programName) {
        return variables.programName;
    }
    let postprocessor: unknown = variables.postprocessor;
    if (postprocessor === 'Saved Setup') {
        const job = rawJob(
            'minicad',
            ['cam', 'list', '--json', '--summary', '--', variables.source],
            settings,
            request.cwd,
        );
        let report: unknown;
        if (inspect) {
            report = await inspect(job.args);
        } else {
            const timeout = AbortSignal.timeout(60000);
            const result = await execute([job], settings, {
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
                log: () => undefined,
            });
            if (result.status === 'cancelled') {
                if (signal?.aborted) throw new RecipeCancelled();
                throw new Error(result.error ?? t('Operation cancelled.'));
            }
            if (result.status !== 'ok') throw new Error(result.error);
            report = result.steps[0]?.report;
        }
        if (!record(report) || (report.setup !== null && !record(report.setup))) {
            throw new Error(t('MiniCAD did not report the saved postprocessor.'));
        }
        postprocessor = report.setup?.postprocessor;
    }
    const extension = postprocessor === 'sin840d' ? 'mpf' : postprocessor === 'itnc530' ? 'h' : 'nc';
    return `program.${extension}`;
}

export const cancelled = (): RunResult => ({ status: 'cancelled', steps: [], files: [] });

export function createCommands(builtinPath: string, text: CommandText) {
    const builtInPresets = new WeakSet<Preset>();
    async function presets(settings: Settings, onError?: (error: unknown) => void) {
        const builtIn = (await loadPresets(builtinPath)).map(localizePreset);
        for (const preset of builtIn) builtInPresets.add(preset);
        const byId = new Map(builtIn.map((preset) => [preset.id, preset]));
        try {
            for (const preset of await loadUserPresets(settings)) {
                byId.set(preset.id, preset);
            }
        } catch (error) {
            if (!onError) {
                throw error;
            }
            onError(error);
        }
        return byId;
    }

    async function invoke(
        command: string,
        request: Invocation,
        settings: Settings,
        run: Run,
        prompts?: CommandPrompts,
        repeating = false,
        signal?: AbortSignal,
    ) {
        if (settings.allowedRoots) {
            const cwd = resolveWorkingDirectory(settings, request.cwd);
            await assertWithinRoots(settings.allowedRoots, [
                cwd,
                ...(request.outputDirectory ? [path.resolve(cwd, request.outputDirectory)] : []),
                ...Object.values(request.inputs ?? {})
                    .filter(Boolean)
                    .map((value) => path.resolve(cwd, value)),
                ...Object.values(request.outputs ?? {})
                    .filter(Boolean)
                    .map((value) => path.resolve(cwd, value)),
            ]);
        }
        async function nativeJob(app: App, args: string[]) {
            const job = rawJob(app, args, settings, request.cwd);
            if (!repeating || !prompts) {
                return job;
            }
            const next = await repeatCliOutputs(app, args, job.launcher.cwd ?? job.cwd, (output, suggested) =>
                prompts.output(
                    { label: t('Choose a new path for {0}', path.basename(output.path)), kind: output.kind },
                    suggested,
                ),
            );
            return next && (next === args ? job : { ...job, args: next, overwrite: false });
        }
        const id = command.replace(/^cadcam\./, '');
        if (request.recipe && !['createDrawing', 'applyCadRecipe'].includes(id))
            throw new Error(t('Inline CAD recipes are supported by createDrawing and applyCadRecipe.'));
        if (id === 'engineeringResources') {
            const provider = request.parameters?.provider;
            if (!provider || !Object.hasOwn(engineeringResourceProviders, provider))
                throw Error('Select an engineering resource provider.');
            const resource = engineeringResourceProviders[provider as keyof typeof engineeringResourceProviders];
            const result = await run(t('Engineering Resources'), [
                rawJob(resource.app, resource.args, settings, request.cwd),
            ]);
            const step = result.steps.at(-1);
            if (result.status === 'ok' && step && step.report === undefined) {
                try {
                    step.report = JSON.parse(step.stdout);
                    step[reportFromStdout] = true;
                } catch {
                    return {
                        ...result,
                        status: 'error' as const,
                        error: 'Native resource catalog did not return JSON.',
                    };
                }
            }
            return result;
        }
        if (id === 'readReport') {
            return { status: 'ok' as const, steps: [], files: [], report: readAgentReport(request.parameters) };
        }
        const native = nativeCommand(id);
        if (native) {
            if (request.args || request.subcommand) {
                throw new Error(t('Use the named arguments for {0}.', id));
            }
            if (prompts?.native && request.options === undefined && request.positionals === undefined) {
                const supplied = await prompts.native(native);
                if (!supplied) return cancelled();
                request = { ...request, ...supplied };
            }
            const args = nativeArgv(native, request.options, request.positionals);
            const job = await nativeJob(native.app, args);
            return job
                ? run(id, [job], undefined, {
                      options: request.options,
                      positionals: request.positionals,
                      cwd: job.cwd,
                  })
                : cancelled();
        }
        const app = rawApps.get(id);
        if (app) {
            let args = nativeArguments(app, request);
            if (args === undefined && prompts) {
                args = await prompts.args(app);
                if (args === undefined) {
                    return cancelled();
                }
            }
            if (args === undefined) {
                throw new Error(t('Supply a native subcommand or an array of CLI arguments.'));
            }
            const job = await nativeJob(app, args);
            return job ? run(text(id).title, [job], undefined, { args: job.args, cwd: job.cwd }) : cancelled();
        }

        const operation = byId.get(id);
        let preset: Preset | undefined;
        if (operation) {
            preset = localizePreset({ ...operation, name: text(id).title });
            if (preset.parameters?.targetProfile) {
                const parameters = { ...request.parameters };
                const option = id === 'exportNc' ? 'mode' : 'format';
                const field = preset.parameters[option];
                const selection = parameters[option] ?? (prompts ? await prompts.parameter(field) : field.default);
                if (selection === undefined) {
                    return cancelled();
                }
                parameters[option] = selection;
                if (selection === (id === 'exportNc' ? 'expanded' : 'nc')) {
                    const profile =
                        parameters.targetProfile ??
                        (prompts ? await prompts.parameter(preset.parameters.targetProfile) : 'Auto');
                    if (profile === undefined) {
                        return cancelled();
                    }
                    parameters.targetProfile = profile;
                } else if (parameters.targetProfile && parameters.targetProfile !== 'Auto') {
                    throw new Error(t('Target post profiles require expanded NC export.'));
                } else {
                    parameters.targetProfile ??= 'Auto';
                }
                preset = applyOperationVariant(preset, parameters);
                if (preset.parameters?.language.prompt === false && parameters.language === 'Auto') {
                    parameters.language = 'fanuc_mill';
                }
                request = { ...request, parameters };
            }
        } else if (id === 'runPreset') {
            if (request.preset === undefined && !prompts) {
                throw new Error(t('Supply the preset ID in the preset field.'));
            }
            const available = await presets(settings, request.preset === undefined ? prompts?.presetError : undefined);
            if (request.preset !== undefined) {
                preset = available.get(request.preset);
                if (!preset) {
                    throw new Error(t('Preset not found: {0}', request.preset));
                }
            } else {
                preset = await prompts?.preset([...available.values()]);
            }
            // An interactive editor may contain a newer definition than the catalog snapshot.
            if (preset && (await prompts?.savePreset?.(preset.id))) {
                const selectedId = preset.id;
                preset = (await presets(settings)).get(selectedId);
                if (!preset) {
                    throw new Error(t('Preset not found: {0}', selectedId));
                }
            }
        } else {
            throw new Error(t('Unknown CAD/CAM command: {0}', command));
        }
        if (!preset) return cancelled();
        const key = id === 'runPreset' && builtInPresets.has(preset) ? preset.id : id;
        if (operation) preset = directModelPreset(preset, request);
        try {
            const miniCad = prompts?.miniCad;
            const inspect = miniCad?.inspect;
            const scenePanel = miniCad?.scenePanel;
            if (
                id === 'inspect3DModel' &&
                prompts &&
                miniCad &&
                inspect &&
                scenePanel &&
                !request.outputs &&
                request.outputDirectory === undefined
            ) {
                let source = request.inputs?.source ?? request.inputs?.scene;
                if (!source) {
                    const kind = await miniCad.pick(t('3D model input'), [
                        { value: 'model', label: t('STEP or STL model') },
                        { value: 'scene', label: t('3D scene recipe') },
                    ]);
                    if (!kind) return cancelled();
                    source = await prompts.input(
                        kind === 'model'
                            ? { label: t('STEP or STL model'), extensions: ['step', 'stp', 'stl'] }
                            : { label: t('3D scene recipe'), extensions: ['json'] },
                    );
                }
                if (!source) return cancelled();
                const resolved = path.resolve(resolveWorkingDirectory(settings, request.cwd), source);
                const object = typeof request.parameters?.object === 'string' ? request.parameters.object : '';
                const report = await inspect([
                    '3d',
                    'stats',
                    ...(/\.(step|stp|stl)$/i.test(resolved) ? ['--source', resolved] : [resolved]),
                    ...(object ? ['--object', object] : []),
                    '--json',
                ]);
                await scenePanel(resolved, report, object || undefined);
                return { status: 'ok' as const, steps: [], files: [] };
            }
            if (
                id === 'inspectDrawing' &&
                prompts &&
                miniCad?.recipeEditor &&
                !request.outputs &&
                request.outputDirectory === undefined
            ) {
                const field = preset.inputs!.source;
                const source = request.inputs?.source ?? (await prompts.input(field));
                if (!source) return cancelled();
                const resolved = path.resolve(resolveWorkingDirectory(settings, request.cwd), source);
                await miniCad.recipeEditor({ mode: 'inspect', source: resolved });
                return { status: 'ok' as const, steps: [], files: [] };
            }
            if (
                prompts &&
                miniCad?.recipeEditor &&
                (id === 'createDrawing' || id === 'applyCadRecipe') &&
                request.inputs?.recipe === undefined &&
                request.generatedRecipe === undefined &&
                request.recipe === undefined
            ) {
                const mode = id === 'createDrawing' ? 'create' : 'edit';
                const applyPreset = byId.get('applyCadRecipe')!;
                const drawingPreset = { ...preset, inputs: applyPreset.inputs, steps: applyPreset.steps };
                const submitDrawing = (dxf: string, editorSignal?: AbortSignal) =>
                    withRecipeFile(async (recipe) => {
                        const drawing = path.join(path.dirname(recipe), 'drawing.dxf');
                        const plan = await preparePreset(
                            drawingPreset,
                            settings,
                            { ...request, inputs: { ...request.inputs, source: drawing, recipe } },
                            prompts,
                        );
                        if (!plan || editorSignal?.aborted) return cancelled();
                        await writeFile(drawing, dxf, { flag: 'wx' });
                        // MiniCAD uses a nonempty recipe to save the edited DXF as a native drawing or project.
                        await writeRecipe(
                            {
                                kind: 'cad',
                                field: 'recipe',
                                value: { version: 1, actions: [{ op: 'layer', name: '0' }] },
                            },
                            recipe,
                        );
                        return run(
                            drawingPreset.name,
                            plan.jobs,
                            plan.directory,
                            {
                                ...plan.resolved,
                                inputs: request.inputs,
                                generatedDrawing: dxf,
                            },
                            true,
                            editorSignal,
                        );
                    });
                if (repeating && typeof request.generatedDrawing === 'string') {
                    return submitDrawing(request.generatedDrawing);
                }
                let source: string | undefined;
                if (mode === 'edit') {
                    const input = request.inputs?.source ?? (await prompts.input(preset.inputs!.source));
                    if (!input) return cancelled();
                    source = path.resolve(resolveWorkingDirectory(settings, request.cwd), input);
                }
                return (await miniCad.recipeEditor({ mode, source, apply: submitDrawing })) ?? cancelled();
            }
            const inline = request.recipe
                ? { kind: 'cad' as const, field: 'recipe' as const, value: request.recipe }
                : undefined;
            const prepared =
                !inline &&
                prompts?.miniCad &&
                (await prepareMiniCad(
                    preset,
                    request,
                    settings,
                    prompts,
                    prompts.miniCad,
                    key,
                    repeating ? request.generatedRecipe : undefined,
                ));
            const selected = prepared ? prepared.preset : preset;
            const invocation = prepared ? prepared.request : request;
            const draft = inline ?? (prepared ? prepared.draft : undefined);
            const submit = async (file?: string) => {
                const plan = await preparePreset(
                    selected,
                    settings,
                    file && draft
                        ? { ...invocation, inputs: { ...invocation.inputs, [draft.field]: file } }
                        : invocation,
                    prompts,
                    id === 'postprocess'
                        ? (variables) =>
                              postprocessFilename(settings, invocation, variables, prompts?.miniCad?.inspect, signal)
                        : undefined,
                );
                if (!plan) return cancelled();
                // Only a scene-editor draft is an explicit Apply and must reach
                // MiniCAD. Prompt-built and inline model recipes use the local
                // OCCT exporter, including direct STEP export.
                const explicitApply = draft?.kind === 'scene' && draft.explicitApply === true;
                if (!explicitApply && ['export3DModel', 'create3DModel', 'json-to-step'].includes(key)) {
                    for (const job of plan.jobs) job.occtExport = true;
                }
                profileArguments(id, plan.jobs, plan.resolved.parameters ?? {});
                const resolved: Invocation = { ...plan.resolved, preset: id === 'runPreset' ? selected.id : undefined };
                if (file && draft) {
                    await writeRecipe(draft, file);
                    delete resolved.inputs?.[draft.field];
                    if (inline) resolved.recipe = inline.value;
                    else resolved.generatedRecipe = draft;
                    const source = resolved.inputs?.source || resolved.inputs?.drawing;
                    const args = validationArguments(draft, file, source);
                    if (args) {
                        const first = plan.jobs[0];
                        plan.jobs.unshift({
                            app: 'minicad',
                            args,
                            cwd: first.cwd,
                            launcher: first.launcher,
                            inputs: [file, ...(source ? [source] : [])],
                        });
                    }
                }
                const result = await run(selected.name, plan.jobs, plan.directory, resolved, true);
                const scenePanel = prompts?.miniCad?.scenePanel;
                if (id === 'inspect3DModel' && result.status === 'ok' && scenePanel) {
                    const report = result.steps[result.steps.length - 1]?.report;
                    const source = file ?? plan.jobs.at(-1)?.inputs?.[0];
                    const object =
                        typeof invocation.parameters?.object === 'string' ? invocation.parameters.object : undefined;
                    if (report !== undefined && source) await scenePanel(source, report, object);
                }
                return result;
            };
            return draft ? await withRecipeFile(submit, inline ? settings.workspaceFolder : undefined) : await submit();
        } catch (error) {
            if (error instanceof RecipeCancelled) return cancelled();
            throw error;
        }
    }

    return { list: createCommandCatalog(text, presets), invoke };
}
