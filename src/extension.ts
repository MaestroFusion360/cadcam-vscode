import { registerStartPage } from './ui/startPage';
import * as path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { registerNcEditor } from './nc/ncEditor';
import { activeUri, fileKind } from './ui/activeFile';
import { commandText } from './commands/commandText';
import { promptsFor } from './commands/commandPrompts';
import { forAgent } from './workflow/agentResult';
import {
    cancelled,
    commandApplication,
    commandIds,
    nativeCommandIds,
    createCommands,
    engineeringResourceProviders,
    Invocation,
    parseInvocation,
} from './commands/commands';
import { configureApplications, settingsFor, settingsForCommand } from './config/configuration';
import { EngineeringPreview, supportsEngineeringPreview } from './preview/editor/engineeringPreview';
import { registerPdfTools } from './preview/pdf/pdfTool';
import { setTranslator, t } from './core/localization';
import { RecipeCancelled } from './minicad/recipePrompts';
import { RunResult, Settings, message, record } from './core/model';
import type { SceneQuery } from './minicad/sceneWorker';
import { SceneWorkers } from './minicad/sceneWorkers';
import { launchProgram, runProcess, stopRunningProcesses } from './runtime/processRunner';
import { Job, execute, planJob, rawJob } from './workflow/workflow';
import { assertWithinRoots } from './workflow/destinations';
import { resolveWorkingDirectory } from './config/settings';
import { registerSidebar } from './ui/sidebar';
import { RunReplay, repeatInvocation } from './workflow/runHistory';
import { previewAgentRecipe } from './recipeEditor/agentPlayback';
import { openDrawingEditor } from './recipeEditor/drawing';
import { validateEditorScene } from './recipeEditor/sceneTransform';
import { rebaseScene, withRecipeFile, writeNativeRecipe } from './minicad/nativeRecipe';
import { registerTemplateTools } from './templates/tools';
import { registerTechnology } from './technology/integration';

let output: vscode.OutputChannel;
let engineeringPreview: EngineeringPreview;
let sceneWorkers: SceneWorkers;
const openFiles = new Map<string, Settings>();
const editors = new Set(['.json', '.csv', '.txt', '.html', '.svg']);

function requireTrust() {
    if (!vscode.workspace.isTrusted) {
        throw new Error(t('CAD/CAM commands require a trusted workspace.'));
    }
}

async function runMiniCadInspection(args: string[], settings: Settings, cwd: string | undefined, signal: AbortSignal) {
    const job = rawJob('minicad', args, settings, cwd);
    const result = await execute([job], settings, { signal, log: (value) => output.append(value) });
    if (result.status === 'cancelled') throw new RecipeCancelled();
    if (result.status !== 'ok') throw new Error(result.error);
    return result.steps[0]?.report;
}

async function miniCadInspect(args: string[], settings: Settings, cwd?: string, signal?: AbortSignal) {
    return withInspectionProgress(signal, (abort) => runMiniCadInspection(args, settings, cwd, abort));
}

async function withInspectionProgress(signal: AbortSignal | undefined, run: (abort: AbortSignal) => Promise<unknown>) {
    return vscode.window.withProgress(
        {
            title: t('Reading MiniCAD input'),
            location: vscode.ProgressLocation.Notification,
            cancellable: true,
        },
        async (_progress, token) => {
            const controller = new AbortController();
            const subscription = token.onCancellationRequested(() => controller.abort());
            if (token.isCancellationRequested) controller.abort();
            try {
                return await run(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal);
            } finally {
                subscription.dispose();
            }
        },
    );
}

function editorHost(settings: Settings, cwd?: string) {
    return {
        connect(lifetime: AbortSignal) {
            return (query: SceneQuery) =>
                withInspectionProgress(lifetime, (signal) => sceneWorkers.get(settings, cwd).request(query, signal));
        },
        inspect: (args: string[], signal?: AbortSignal) => miniCadInspect(args, settings, cwd, signal),
        workingDirectory: resolveWorkingDirectory(settings, cwd),
        workspaceFolder: settings.workspaceFolder,
    };
}

async function openResult(file: string, settings: Settings, refresh = false) {
    const uri = vscode.Uri.file(file);
    const kind = await vscode.workspace.fs.stat(uri);
    const extension = path.extname(file).toLowerCase();
    if (kind.type & vscode.FileType.Directory) {
        await vscode.commands.executeCommand('revealFileInOS', uri);
    } else if (supportsEngineeringPreview(uri)) {
        await engineeringPreview.open(uri, settings, vscode.ViewColumn.Active, refresh);
    } else if (extension === '.svg') {
        try {
            await vscode.commands.executeCommand('vscode.openWith', uri, 'imagePreview.previewEditor', {
                preview: true,
            });
        } catch {
            await vscode.window.showTextDocument(uri, { preview: true });
        }
    } else if (editors.has(extension)) {
        await vscode.window.showTextDocument(uri, { preview: true });
    } else if (extension === '.dwg' && settings.gui.minicad) {
        await launchProgram(settings.gui.minicad, [file], settings.workingDirectory);
    } else if (!(await vscode.env.openExternal(uri))) {
        throw new Error(t('Could not open {0} with the system file association.', file));
    }
}

async function pickResult(files: string[]) {
    const file =
        files.length === 1
            ? files[0]
            : (
                  await vscode.window.showQuickPick(
                      files.map((file) => ({ label: path.basename(file), description: path.dirname(file), file })),
                      { title: t('CAD/CAM results'), matchOnDescription: true },
                  )
              )?.file;
    if (!file) {
        return cancelled();
    }
    const settings = openFiles.get(file);
    if (!settings) {
        throw new Error(t('This file is not a CAD/CAM result from the current session: {0}', file));
    }
    await openResult(file, settings);
    return { status: 'ok', steps: [], files: [file] } satisfies RunResult;
}

function showError(error: unknown, interactive: boolean): RunResult {
    const result: RunResult = { status: 'error', steps: [], files: [], error: message(error) };
    output.appendLine(`[error] ${result.error}`);
    if (interactive) {
        void vscode.window.showErrorMessage(result.error!, t('Show Output')).then((action) => {
            if (action) {
                output.show(true);
            }
        });
    }
    return result;
}

async function run(
    title: string,
    settings: Settings,
    jobs: Job[],
    interactive: boolean,
    directory?: string,
    toolToken?: vscode.CancellationToken,
    editorSignal?: AbortSignal,
    agent?: { extension: vscode.Uri; command: string; openPreview: boolean; previewSteps: boolean },
) {
    async function executeJobs(
        token?: vscode.CancellationToken,
        progress?: vscode.Progress<{ message?: string; increment?: number }>,
    ) {
        const controller = new AbortController();
        const subscription = token?.onCancellationRequested(() => controller.abort());
        const toolSubscription = toolToken !== token && toolToken?.onCancellationRequested(() => controller.abort());
        if (token?.isCancellationRequested || toolToken?.isCancellationRequested) {
            controller.abort();
        }
        let reported = 0;
        const warnings: string[] = [];
        const warn = (error: unknown) => {
            const warning = `Preview: ${message(error)}`;
            warnings.push(warning);
            output.appendLine(`[warning] ${warning}`);
        };
        try {
            const result = await execute(
                jobs,
                settings,
                {
                    signal: editorSignal ? AbortSignal.any([controller.signal, editorSignal]) : controller.signal,
                    log: (text) => output.append(text),
                },
                (message, completed) => {
                    const percent = (100 * completed) / jobs.length;
                    progress?.report({ message, increment: percent - reported });
                    if (agent) output.appendLine(`[progress] ${message} (${completed}/${jobs.length})`);
                    reported = percent;
                },
                directory,
                agent && {
                    beforeJob: agent.previewSteps
                        ? async (job, signal) => {
                              try {
                                  await previewAgentRecipe(
                                      agent.extension,
                                      agent.command,
                                      job,
                                      settings,
                                      {
                                          connect: (lifetime) => (query) =>
                                              sceneWorkers.get(settings, job.cwd).request(query, lifetime),
                                          // Only internally generated temporary recipe/mesh paths reach this fallback.
                                          inspect: async (args, active) => {
                                              const step = await runProcess(job.launcher, args, job.cwd, {
                                                  signal: active ?? signal,
                                                  log: (text) => output.append(text),
                                              });
                                              if (step.exitCode !== 0)
                                                  throw new Error(step.stderr || 'MiniCAD preview failed.');
                                              return step.report;
                                          },
                                      },
                                      signal,
                                      (label) => {
                                          progress?.report({ message: label });
                                          output.appendLine(`[preview] ${label}`);
                                      },
                                      (text) => output.append(text),
                                  );
                              } catch (error) {
                                  if (signal.aborted) signal.throwIfAborted();
                                  warn(error);
                              }
                          }
                        : undefined,
                    afterJob: agent.openPreview
                        ? async (files, signal) => {
                              for (const file of files) {
                                  if (signal.aborted) return;
                                  if (
                                      !supportsEngineeringPreview(vscode.Uri.file(file)) &&
                                      path.extname(file).toLowerCase() !== '.svg'
                                  )
                                      continue;
                                  try {
                                      requireTrust();
                                      if (settings.allowedRoots) await assertWithinRoots(settings.allowedRoots, [file]);
                                      await openResult(file, settings, true);
                                  } catch (error) {
                                      warn(error);
                                  }
                              }
                          }
                        : undefined,
                },
            );
            if (warnings.length) (result.warnings ??= []).push(...warnings);
            return result;
        } finally {
            subscription?.dispose();
            if (toolSubscription) toolSubscription.dispose();
        }
    }

    const result =
        interactive || agent
            ? await vscode.window.withProgress(
                  { title: `CAD/CAM: ${title}`, location: vscode.ProgressLocation.Notification, cancellable: true },
                  (progress, token) => executeJobs(token, progress),
              )
            : await executeJobs(toolToken);
    for (const file of result.files) {
        openFiles.set(file, settings);
    }
    if (interactive && result.status === 'ok') {
        const files = result.files;
        const saved =
            files.length === 1
                ? t('Saved {0}.', path.basename(files[0]))
                : files.length > 1
                  ? t('Results are ready ({0}).', files.length)
                  : '';
        const simulation = result.steps.some((step) => step.simulation?.status === 'submitted')
            ? t('Simulation request submitted to EGP. Check playback in EGP.')
            : result.steps.some((step) => step.simulation?.status === 'completed')
              ? t('EGP stock verification completed.')
              : '';
        const summary = [saved, simulation].filter(Boolean).join(' ') || t('CAD/CAM finished.');
        const open = commandText('openResult').title;
        const show = t('Show Output');
        const actions = files.length ? [open, show] : [show];
        const notification = result.warnings?.length
            ? vscode.window.showWarningMessage([...result.warnings, summary].join(' '), ...actions)
            : vscode.window.showInformationMessage(summary, ...actions);
        void notification.then((action) => {
            if (action === open) {
                void pickResult(result.files).catch((error) => showError(error, true));
            }
            if (action === show) {
                output.show(true);
            }
        });
    } else if (interactive && result.status === 'error') {
        showError(result.error, true);
    }
    return result;
}

async function invocationSettings(request: Invocation, uri?: vscode.Uri, interactive = false) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    const roots = folders.map((folder) => folder.uri.fsPath);
    if (!interactive && !roots.length) {
        throw new Error(t('Open a workspace folder before running CAD/CAM noninteractively.'));
    }
    if (!interactive && (!uri || !vscode.workspace.getWorkspaceFolder(uri))) {
        uri = folders[0]?.uri;
    }
    const folder = request.workspaceFolder && vscode.Uri.file(path.resolve(request.workspaceFolder));
    if (folder) {
        if (!interactive) {
            await assertWithinRoots(roots, [folder.fsPath]);
        }
        if (!((await vscode.workspace.fs.stat(folder)).type & vscode.FileType.Directory)) {
            throw new Error(t('Workspace path is not a directory: {0}', folder.fsPath));
        }
    }
    const settings = await settingsForCommand(folder || uri, Boolean(folder));
    if (!interactive) {
        // The extra root comes from VS Code configuration, never from the request.
        const configuredFolder = vscode.workspace.getWorkspaceFolder(folder || uri || folders[0].uri);
        const configuredOutput = settingsFor(configuredFolder?.uri ?? folders[0].uri, true, {}).outputDirectory;
        settings.allowedRoots = [...roots, ...(configuredOutput ? [configuredOutput] : [])];
    }
    return settings;
}

async function confirmRun(
    command: string,
    jobs: Job[],
    settings: Settings,
    token?: vscode.CancellationToken,
    recipe?: Invocation['recipe'],
) {
    const planned = await Promise.all(jobs.map((job) => planJob(job, settings)));
    const files = [...new Set(planned.flatMap(({ outputs }) => outputs.map(({ path }) => path)))];
    if (token?.isCancellationRequested) {
        return false;
    }
    const id = command.replace(/^cadcam\./, '');
    const detail = [
        ...jobs.map((job) =>
            JSON.stringify(
                {
                    executable: job.launcher.path,
                    args: [...(job.launcher.args ?? []), ...job.args],
                    cwd: job.launcher.cwd ?? job.cwd,
                    inputs: job.inputs ?? [],
                },
                null,
                2,
            ),
        ),
        ...(recipe ? [t('CAD recipe'), JSON.stringify(recipe, null, 2)] : []),
        t('Output paths: {0}', files.length ? files.join('\n') : t('No explicit output paths')),
        ...(jobs.some((job) => job.overwrite) ? [t('Existing outputs may be overwritten.')] : []),
        ...(['runMiniCadCommand', 'runEgpCommand'].includes(id) ? [t('This request uses raw CLI arguments.')] : []),
    ].join('\n\n');
    const run = t('Run Command');
    const choice = await vscode.window.showWarningMessage(
        t('Run CAD/CAM command {0}?', command),
        { modal: true, detail },
        run,
    );
    return choice === run && !token?.isCancellationRequested;
}

export function deactivate() {
    sceneWorkers?.dispose();
    stopRunningProcesses();
}

export function activate(context: vscode.ExtensionContext) {
    setTranslator((message, ...args) => vscode.l10n.t(message, ...args));
    registerStartPage(context);
    registerTemplateTools(context, requireTrust);
    registerTechnology(context, {
        requireTrust,
        settings: (request, interactive) => invocationSettings(request, activeUri(), interactive),
        call: (args, settings, signal) => runMiniCadInspection(args, settings, undefined, signal),
        activeSource: () => activeUri()?.fsPath,
        openResult: (file, settings) => openResult(file, settings, true),
    });
    output = vscode.window.createOutputChannel('CAD/CAM');
    registerPdfTools(context, requireTrust, output);
    registerNcEditor(context, requireTrust, output);
    const workers = new SceneWorkers();
    engineeringPreview = new EngineeringPreview(context.extensionUri, requireTrust, output, workers);
    sceneWorkers = workers;
    context.subscriptions.push(workers);
    // Resolve the same launcher and cwd as a normal editor request. Do not
    // block extension activation, run commands in untrusted workspaces, or
    // create a process when no workspace folder is open.
    const uri = activeUri();
    const folder = (uri && vscode.workspace.getWorkspaceFolder(uri)) ?? vscode.workspace.workspaceFolders?.[0];
    if (folder && vscode.workspace.isTrusted) {
        void settingsForCommand(folder.uri, true)
            .then((settings) => workers.get(settings).warmUp())
            .catch((error) => {
                // A failed warm-up must not prevent activation or subsequent CLI use.
                if (!workers.isDisposed) output.appendLine(message(error));
            });
    }
    context.subscriptions.push(output, engineeringPreview.register(), { dispose: () => openFiles.clear() });
    const commands = createCommands(context.asAbsolutePath('presets/builtin.json'), commandText);
    const recordRun = registerSidebar(context, {
        requireTrust,
        openResult: async (file, workspaceFolder) =>
            openResult(file, await settingsForCommand(vscode.Uri.file(workspaceFolder), true)),
        showError,
        repeat: (entry) => {
            const replay = repeatInvocation(entry);
            return replay
                ? invoke(replay.command, replay.request, undefined, false, replay)
                : Promise.resolve(cancelled());
        },
    });

    async function invoke(
        command: string,
        value: unknown,
        token?: vscode.CancellationToken,
        fromTool = false,
        repeating?: Pick<RunReplay, 'workingDirectory'>,
        temporarySource = false,
    ): Promise<RunResult> {
        const requestValue = value instanceof vscode.Uri ? undefined : value;
        const interactive =
            !fromTool && (requestValue === undefined || (record(requestValue) && requestValue.interactive === true));
        let title = t('Run Command');
        let workspaceFolder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
        let replay: RunReplay | undefined;
        let started = false;
        const releaseSelections: (() => void)[] = [];
        const controller = new AbortController();
        const cancellation = token?.onCancellationRequested(() => controller.abort());
        if (token?.isCancellationRequested) controller.abort();
        const saveHistory = async (result: RunResult) => {
            await recordRun(title, workspaceFolder, result, replay).catch((error) => {
                output.appendLine(t('Could not save CAD/CAM history: {0}', message(error)));
            });
        };
        try {
            requireTrust();
            if (typeof command !== 'string') {
                throw new Error(t('Unknown CAD/CAM command: {0}', String(command)));
            }
            title = commandText(command.replace(/^cadcam\./, '')).title;
            const request = requestValue === undefined ? {} : parseInvocation(requestValue);
            let uri = value instanceof vscode.Uri && value.scheme === 'file' ? value : activeUri();
            if (
                !uri &&
                !request.workspaceFolder &&
                interactive &&
                (vscode.workspace.workspaceFolders?.length ?? 0) > 1
            ) {
                uri = (
                    await vscode.window.showWorkspaceFolderPick({
                        placeHolder: t('Select the CAD/CAM workspace folder'),
                    })
                )?.uri;
                if (!uri) {
                    return cancelled();
                }
            }
            workspaceFolder =
                request.workspaceFolder ??
                (uri && vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath) ??
                workspaceFolder;
            const settings = await invocationSettings(request, uri, interactive);
            // Restore the default without overriding a scenario's own cwd template.
            settings.workingDirectory = repeating?.workingDirectory ?? settings.workingDirectory;
            workspaceFolder = settings.workspaceFolder;
            const selectingPreset = command === 'runPreset' || command === 'cadcam.runPreset';
            // Do not feed a MiniCAD project to an EGP command (or the reverse) from the active tab.
            const application = commandApplication(command.replace(/^cadcam\./, ''));
            const kind = uri ? await fileKind(uri) : undefined;
            const candidateFile = application && kind && kind !== application ? undefined : uri;
            const candidate =
                selectingPreset && candidateFile && path.relative(settings.presetsPath, candidateFile.fsPath) === ''
                    ? undefined
                    : candidateFile;
            const result = await commands.invoke(
                command,
                request,
                settings,
                async (name, jobs, directory, resolved, preset = false, editorSignal) => {
                    title = name;
                    if (resolved && !temporarySource) {
                        replay = { command, request: resolved, preset, workingDirectory: settings.workingDirectory };
                    }
                    if (fromTool) {
                        // The Language Model Tools host already obtained confirmation
                        // from prepareInvocation.confirmationMessages. Re-read scope to
                        // enforce workspace or output root changes made while waiting.
                        requireTrust();
                        const workspace = vscode.Uri.file(settings.workspaceFolder);
                        settings.allowedRoots = (await invocationSettings(request, workspace)).allowedRoots;
                    } else if (repeating) {
                        // Repeated runs from Run History are ordinary UI actions and
                        // keep the explicit extension confirmation dialog.
                        if (!(await confirmRun(command, jobs, settings, token, request.recipe))) {
                            return cancelled();
                        }
                        requireTrust();
                    }
                    started = true;
                    return run(
                        name,
                        settings,
                        jobs,
                        interactive,
                        directory,
                        token,
                        editorSignal,
                        fromTool
                            ? {
                                  extension: context.extensionUri,
                                  command: command.replace(/^cadcam\./, ''),
                                  openPreview: request.openPreview !== false,
                                  previewSteps: request.previewSteps === true,
                              }
                            : undefined,
                    );
                },
                interactive
                    ? promptsFor(
                          settings,
                          engineeringPreview,
                          () => editorHost(settings, request.cwd),
                          (error) => showError(error, true),
                          candidate,
                          releaseSelections,
                          context.extensionUri,
                      )
                    : undefined,
                Boolean(repeating),
                controller.signal,
            );
            if (started || result.status === 'error') {
                await saveHistory(result);
            }
            return result;
        } catch (error) {
            const result = showError(error, interactive);
            await saveHistory(result);
            return result;
        } finally {
            cancellation?.dispose();
            for (const release of releaseSelections) release();
        }
    }

    // Palette commands and agent tools share the command catalog and the same workflow runner.
    for (const id of [...commandIds, ...nativeCommandIds]) {
        context.subscriptions.push(
            vscode.commands.registerCommand('cadcam.' + id, (value, temporarySource) =>
                invoke(id, value, undefined, false, undefined, id === 'generateDimensions' && temporarySource === true),
            ),
        );
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.engineeringResources', async (value?: unknown) => {
            const supplied =
                record(value) && record(value.parameters) && typeof value.parameters.provider === 'string'
                    ? value.parameters.provider
                    : undefined;
            const provider =
                supplied ??
                (await vscode.window.showQuickPick([t('Tool Library'), ...Object.keys(engineeringResourceProviders)], {
                    title: t('Engineering Resources'),
                }));
            if (!provider) return;
            if (provider === t('Tool Library')) return vscode.commands.executeCommand('cadcam.toolLibrary');
            const result = await invoke('engineeringResources', { parameters: { provider } });
            if (result.status !== 'ok') return result;
            const report = result.steps.at(-1)?.report;
            if (report !== undefined)
                await vscode.window.showTextDocument(
                    await vscode.workspace.openTextDocument({
                        language: 'json',
                        content: JSON.stringify(report, null, 2),
                    }),
                );
            return result;
        }),
        vscode.commands.registerCommand('cadcam.configureApplications', async (value) => {
            try {
                requireTrust();
                return await configureApplications(activeUri() ?? vscode.workspace.workspaceFolders?.[0]?.uri, value);
            } catch (error) {
                return showError(error, !record(value));
            }
        }),
        vscode.commands.registerCommand('cadcam.openResult', async (file?: string) => {
            try {
                requireTrust();
                if (typeof file === 'string') {
                    return await pickResult([file]);
                }
                if (openFiles.size) {
                    return await pickResult([...openFiles.keys()].reverse());
                }
                void vscode.window.showInformationMessage(t('Run a CAD/CAM command to produce results.'));
                return cancelled();
            } catch (error) {
                return showError(error, file === undefined);
            }
        }),
    );

    const toolResult = (value: unknown) =>
        new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value))]);
    context.subscriptions.push(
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
                    const settings = await invocationSettings(request, activeUri());
                    if (!input.output || path.extname(input.output).toLowerCase() !== '.dxf')
                        throw Error('Choose a new DXF output path.');
                    const target = path.resolve(settings.workspaceFolder, input.output);
                    const roots = settings.allowedRoots ?? [settings.workspaceFolder];
                    await assertWithinRoots(roots, [target]);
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
                    const settings = await invocationSettings(request, activeUri());
                    const target = path.resolve(settings.workspaceFolder, input.output);
                    const roots = settings.allowedRoots ?? [settings.workspaceFolder];
                    await assertWithinRoots(roots, [target]);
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
                    const settings = await invocationSettings(request, activeUri());
                    const target = path.resolve(settings.workspaceFolder, input.output);
                    const roots = settings.allowedRoots ?? [settings.workspaceFolder];
                    await assertWithinRoots(roots, [target]);
                    const result = await withRecipeFile(async (file) => {
                        await writeNativeRecipe(file, input.recipe);
                        return invoke(
                            'generateCamOperations',
                            {
                                inputs: { source: input.source, recipe: file },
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
                        input.postprocessor ?? 'Saved Setup',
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
                        postprocessor: input.postprocessor ?? 'Saved Setup',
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
