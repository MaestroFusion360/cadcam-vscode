import { mkdir, writeFile } from 'node:fs/promises';
import { forAgent } from '../workflow/agentResult';
import { openDrawingEditor } from '../recipeEditor/drawing';
import { validateEditorScene } from '../recipeEditor/sceneTransform';
import { rebaseScene, withRecipeFile, writeNativeRecipe } from '../minicad/nativeRecipe';
import * as vscode from 'vscode';
import * as path from 'node:path';
import { activeUri } from '../ui/activeFile';
import { cancelled, parseInvocation, type Invocation, type createCommands } from './commands';
import { record, type RunResult, type Settings } from '../core/model';
import { t } from '../core/localization';
import { assertWithinRoots } from '../workflow/destinations';

import { inspectModel } from '../technology/modelInspection';
import { verificationRequest, verificationResult } from '../technology/agentService';
import { agentGuide, guideMarkdown } from '../technology/agentGuide';
interface CommandHost {
    checkCam(
        input: Record<string, unknown>,
        settings: Settings,
        token: vscode.CancellationToken,
    ): Promise<{ status: string; errors?: unknown }>;
    commands: Pick<ReturnType<typeof createCommands>, 'list'>;
    requireTrust(): void;
    invocationSettings(request: Invocation, uri?: vscode.Uri): Promise<Settings>;
    invoke(command: string, value: unknown, token: vscode.CancellationToken, fromTool: true): Promise<RunResult>;
    showError(error: unknown, interactive: false): RunResult;
}

export function registerCommandTools(context: vscode.ExtensionContext, host: CommandHost) {
    const { commands, requireTrust, invocationSettings, invoke, showError } = host;

    async function destination(request: Invocation, output: string) {
        const settings = await invocationSettings(request, activeUri());
        const target = path.resolve(settings.workspaceFolder, output);
        const roots = settings.allowedRoots ?? [settings.workspaceFolder];
        await assertWithinRoots(roots, [target]);
        return { target, roots, settings };
    }

    const toolResult = (value: unknown) =>
        new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value))]);
    context.subscriptions.push(
        vscode.lm.registerTool<Record<string, unknown>>('cadcam_agent_guide', {
            async invoke({ input }) {
                try {
                    requireTrust();
                    const value = record(input) && input.format === 'markdown' ? guideMarkdown() : agentGuide;
                    return new vscode.LanguageModelToolResult([
                        new vscode.LanguageModelTextPart(typeof value === 'string' ? value : JSON.stringify(value)),
                    ]);
                } catch (e) {
                    return toolResult(showError(e, false));
                }
            },
        }),
        vscode.lm.registerTool<Record<string, unknown>>('cadcam_inspect_model', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Inspect 3D Model'),
                confirmationMessages: {
                    title: t('Inspect 3D Model'),
                    message: t(
                        'Inspect {0} and export requested views to {1}?',
                        String(input.source),
                        String(input.outputDirectory ?? '—'),
                    ),
                },
            }),
            async invoke({ input }, token) {
                try {
                    requireTrust();
                    const settings = await invocationSettings(
                        {
                            workspaceFolder:
                                typeof input.workspaceFolder === 'string' ? input.workspaceFolder : undefined,
                        },
                        activeUri(),
                    );
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    const controller = new AbortController();
                    const cancellation = token.onCancellationRequested(() => controller.abort());
                    try {
                        return toolResult(
                            await inspectModel(
                                input,
                                settings,
                                (name, request) => invoke(name, request, token, true),
                                controller.signal,
                            ),
                        );
                    } finally {
                        cancellation.dispose();
                    }
                } catch (e) {
                    return toolResult(token.isCancellationRequested ? cancelled() : showError(e, false));
                }
            },
        }),
        vscode.lm.registerTool<Record<string, unknown>>('cadcam_validate_cam', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Validate CAM Recipe'),
                confirmationMessages: {
                    title: t('Validate CAM Recipe'),
                    message: t('Check CAM on a private copy of {0}?', String(input.source)),
                },
            }),
            async invoke({ input }, token) {
                try {
                    requireTrust();
                    const settings = await invocationSettings(
                        {
                            workspaceFolder:
                                typeof input.workspaceFolder === 'string' ? input.workspaceFolder : undefined,
                        },
                        activeUri(),
                    );
                    return toolResult(await host.checkCam(input, settings, token));
                } catch (e) {
                    return toolResult(token.isCancellationRequested ? cancelled() : showError(e, false));
                }
            },
        }),
        vscode.lm.registerTool<Record<string, unknown>>('cadcam_verify_program', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Verify FANUC project'),
                confirmationMessages: {
                    title: t('Verify FANUC project'),
                    message: t(
                        'Postprocess {0} and write EGP verification files to {1}?',
                        String(input.source),
                        String(input.outputDirectory),
                    ),
                },
            }),
            async invoke({ input }, token) {
                try {
                    requireTrust();
                    return toolResult(
                        verificationResult(await invoke('runPreset', verificationRequest(input), token, true)),
                    );
                } catch (e) {
                    return toolResult(showError(e, false));
                }
            },
        }),
        vscode.lm.registerTool<Invocation>('cadcam_list_commands', {
            async invoke({ input }) {
                try {
                    requireTrust();
                    const request = parseInvocation(input);
                    const settings = await invocationSettings(request, activeUri());
                    return toolResult(await commands.list(settings, request));
                } catch (error) {
                    return toolResult(showError(error, false));
                }
            },
        }),
        vscode.lm.registerTool<{
            actions: unknown[];
            output: string;
            workspaceFolder?: string;
            previewSteps?: boolean;
        }>('cadcam_create_drawing', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Create Drawing'),
                confirmationMessages: {
                    title: t('Create Drawing'),
                    message: t(
                        'Create a drawing in the Drawing Editor? Actions: {0}. Output: {1}.',
                        Array.isArray(input?.actions) ? input.actions.length : 0,
                        typeof input?.output === 'string' ? input.output : '',
                    ),
                },
            }),
            async invoke({ input }, token) {
                const controller = new AbortController();
                const cancellation = token.onCancellationRequested(() => controller.abort());
                try {
                    requireTrust();
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    if (!Array.isArray(input.actions)) throw Error('Drawing actions are required.');
                    const actions = input.actions.map((action) => {
                        if (
                            !record(action) ||
                            ![
                                'line',
                                'centerline',
                                'circle',
                                'arc',
                                'rectangle',
                                'lwpolyline',
                                'layer',
                                'hatch',
                                'dimension',
                            ].includes(String(action.op))
                        )
                            throw Error('Unsupported live drawing action.');
                        return action;
                    });
                    const request = parseInvocation({
                        recipe: {
                            version: 1,
                            actions: actions.map((action) =>
                                action.op === 'centerline' ? { ...action, op: 'line' } : action,
                            ),
                        },
                        outputs: { result: input.output },
                        workspaceFolder: input.workspaceFolder,
                        previewSteps: input.previewSteps ?? true,
                    });
                    if (!input.output || path.extname(input.output).toLowerCase() !== '.dxf')
                        throw Error('Choose a new DXF output path.');
                    const { target, roots } = await destination(request, input.output);
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    let created = false;
                    const result = await openDrawingEditor(context.extensionUri, {
                        mode: 'create',
                        agent: {
                            actions,
                            previewSteps: input.previewSteps !== false,
                            signal: controller.signal,
                            output: target,
                        },
                        async apply(dxf, signal) {
                            signal?.throwIfAborted();
                            await assertWithinRoots(roots, [target]);
                            await mkdir(path.dirname(target), { recursive: true });
                            await writeFile(target, dxf, { encoding: 'utf8', flag: created ? 'w' : 'wx' });
                            created = true;
                            return { status: 'ok', steps: [], files: [target] };
                        },
                    });
                    return toolResult(forAgent(result ?? cancelled()));
                } catch (error) {
                    return toolResult(showError(error, false));
                } finally {
                    cancellation.dispose();
                }
            },
        }),
        vscode.lm.registerTool<{ command: string } & Invocation>('cadcam_run_command', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Running CAD/CAM command {0}', input.command),
                confirmationMessages: {
                    title: t('Run CAD/CAM command'),
                    message: t('Run CAD/CAM command {0}?', input.command),
                },
            }),
            async invoke({ input }, token) {
                if (['generateCamOperations', 'minicad.cam.generate'].includes(input.command.replace(/^cadcam\./, '')))
                    return toolResult({ status: 'error', error: 'Use cadcam_generate_cam with operation checks.' });
                return toolResult(forAgent(await invoke(input.command, input, token, true)));
            },
        }),
    );

    context.subscriptions.push(
        vscode.lm.registerTool<{
            scene: Record<string, unknown>;
            output: string;
            workspaceFolder?: string;
            previewSteps?: boolean;
            openPreview?: boolean;
        }>('cadcam_create_3d_model', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Create 3D Model'),
                confirmationMessages: {
                    title: t('Create 3D Model'),
                    message: t('Create 3D model with MiniCAD? Output: {0}.', input.output),
                },
            }),
            async invoke({ input }, token) {
                try {
                    requireTrust();
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    if (!record(input.scene) || input.scene.version !== 1 || !Array.isArray(input.scene.objects)) {
                        throw Error('Scene recipe v1 with objects is required.');
                    }
                    if (typeof input.output !== 'string' || !/\.(step|stp|stl)$/i.test(input.output)) {
                        throw Error('Choose an output path ending in .step, .stp or .stl.');
                    }
                    const request = parseInvocation({
                        inputs: { scene: input.output },
                        outputs: { result: input.output },
                        workspaceFolder: input.workspaceFolder,
                        previewSteps: input.previewSteps === true,
                        openPreview: input.openPreview,
                    });
                    const { target, settings } = await destination(request, input.output);
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    // Resolve relative STEP/STL imports before the temporary recipe moves out of the workspace.
                    const scene = rebaseScene(input.scene, settings.workingDirectory);
                    const errors = validateEditorScene(scene);
                    if (errors.length) throw Error(errors.join('\n'));
                    const result = await withRecipeFile(async (file) => {
                        await writeNativeRecipe(file, scene);
                        return invoke(
                            'create3DModel',
                            {
                                inputs: { scene: file },
                                outputs: { result: target },
                                workspaceFolder: input.workspaceFolder,
                                previewSteps: input.previewSteps === true,
                                openPreview: input.openPreview,
                            },
                            token,
                            true,
                        );
                    }, settings.workspaceFolder);
                    return toolResult(forAgent(result));
                } catch (error) {
                    return toolResult(showError(error, false));
                }
            },
        }),
        vscode.lm.registerTool<{
            source: string;
            recipe: Record<string, unknown>;
            checks: unknown[];
            output: string;
            workspaceFolder?: string;
            openPreview?: boolean;
        }>('cadcam_generate_cam', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Generate CAM Operations'),
                confirmationMessages: {
                    title: t('Generate CAM Operations'),
                    message: t('Generate CAM operations for {0}? Output: {1}.', input.source, input.output),
                },
            }),
            async invoke({ input }, token) {
                try {
                    requireTrust();
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    if (typeof input.source !== 'string' || !input.source.trim()) {
                        throw Error('Choose an existing drawing path in source.');
                    }
                    if (
                        !record(input.recipe) ||
                        input.recipe.version !== 1 ||
                        !Array.isArray(input.recipe.operations) ||
                        !input.recipe.operations.length
                    ) {
                        throw Error('Supply a complete version 1 CAM recipe with operations.');
                    }
                    if (typeof input.output !== 'string' || !/\.(cnc|dxf)$/i.test(input.output)) {
                        throw Error('Choose a .cnc or .dxf output path.');
                    }
                    const request = parseInvocation({
                        inputs: { source: input.source, recipe: input.output },
                        outputs: { result: input.output },
                        workspaceFolder: input.workspaceFolder,
                        openPreview: input.openPreview,
                    });
                    const { target, settings } = await destination(request, input.output);
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    const preflight = await host.checkCam(input, settings, token);
                    if (preflight.status !== 'ok') return toolResult(preflight);
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    const result = await withRecipeFile(async (file) => {
                        await writeNativeRecipe(file, input.recipe);
                        return invoke(
                            'generateCamOperations',
                            {
                                inputs: { source: path.resolve(settings.workspaceFolder, input.source), recipe: file },
                                outputs: { result: target },
                                workspaceFolder: input.workspaceFolder,
                                openPreview: input.openPreview,
                            },
                            token,
                            true,
                        );
                    }, settings.workspaceFolder);
                    return toolResult(forAgent(result));
                } catch (error) {
                    return toolResult(showError(error, false));
                }
            },
        }),
        vscode.lm.registerTool<{
            source: string;
            postprocessor?: string;
            output: string;
            programName?: string;
            workspaceFolder?: string;
            openPreview?: boolean;
        }>('cadcam_postprocess', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Postprocess'),
                confirmationMessages: {
                    title: t('Postprocess'),
                    message: t(
                        'Postprocess {0} with {1}? Output: {2}.',
                        input.source,
                        input.postprocessor ?? 'fanuc',
                        input.output,
                    ),
                },
            }),
            async invoke({ input }, token) {
                try {
                    requireTrust();
                    if (token.isCancellationRequested) return toolResult(cancelled());
                    if (typeof input.source !== 'string' || !input.source.trim()) {
                        throw Error('Choose an existing .cnc project path in source.');
                    }
                    if (
                        typeof input.output !== 'string' ||
                        !/\.(nc|ptp|mpf|spf|tap|h|txt|gcode|iso)$/i.test(input.output)
                    ) {
                        throw Error('Choose an output NC program path.');
                    }
                    const parameters: Record<string, string> = {
                        postprocessor: input.postprocessor ?? 'fanuc',
                    };
                    if (input.programName) parameters.programName = input.programName;
                    const request = parseInvocation({
                        inputs: { source: input.source },
                        outputs: { result: input.output },
                        parameters,
                        workspaceFolder: input.workspaceFolder,
                        openPreview: input.openPreview,
                    });
                    const result = await invoke('postprocess', request, token, true);
                    return toolResult(forAgent(result));
                } catch (error) {
                    return toolResult(showError(error, false));
                }
            },
        }),
    );
}
