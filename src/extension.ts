import * as path from 'node:path';
import * as vscode from 'vscode';
import { commandText } from './commandText';
import { cancelled, commandIds, CommandPrompts, createCommands, Invocation, parseInvocation } from './commands';
import { configureApplications, settingsFor } from './configuration';
import { setTranslator, t } from './localization';
import { PathField, RunResult, Settings, message, record, strings } from './model';
import { openInProgram } from './processRunner';
import { execute } from './workflow';

let output: vscode.OutputChannel;
const openFiles = new Map<string, Settings>();
const editors = new Set([
    '.json',
    '.svg',
    '.nc',
    '.mpf',
    '.spf',
    '.ptp',
    '.tap',
    '.h',
    '.iso',
    '.gcode',
    '.csv',
    '.txt',
    '.html',
]);
const drawings = new Set(['.dxf', '.dwg', '.cnc']);

function requireTrust() {
    if (!vscode.workspace.isTrusted) {
        throw new Error(t('CAD/CAM commands require a trusted workspace.'));
    }
}

function activeFile() {
    const uri = vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? uri : undefined;
}

async function openResult(file: string, settings: Settings) {
    const uri = vscode.Uri.file(file);
    const kind = await vscode.workspace.fs.stat(uri);
    const extension = path.extname(file).toLowerCase();
    if (kind.type & vscode.FileType.Directory) {
        await vscode.commands.executeCommand('revealFileInOS', uri);
    } else if (editors.has(extension)) {
        await vscode.window.showTextDocument(uri, { preview: true });
    } else if (drawings.has(extension) && settings.gui.minicad) {
        await openInProgram(settings.gui.minicad, file, settings.workingDirectory);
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

function matches(uri: vscode.Uri, field: PathField) {
    return !field.extensions || field.extensions.includes(path.extname(uri.fsPath).slice(1).toLowerCase());
}

function promptsFor(settings: Settings, candidate?: vscode.Uri): CommandPrompts {
    function folderPath(title: string, suggested: string) {
        return vscode.window.showInputBox({
            title,
            prompt: t('Enter an output folder path'),
            value: suggested,
            ignoreFocusOut: true,
            validateInput: (value) => (value.trim() ? undefined : t('Enter a folder path.')),
        });
    }

    return {
        async input(field) {
            if (candidate && matches(candidate, field)) {
                const type = await vscode.workspace.fs.stat(candidate).then(
                    (info) => info.type,
                    () => 0,
                );
                if (type & (field.kind === 'directory' ? vscode.FileType.Directory : vscode.FileType.File)) {
                    const filename = candidate.fsPath;
                    candidate = undefined;
                    return filename;
                }
            }
            if (field.optional) {
                return vscode.window.showInputBox({
                    title: field.label,
                    prompt: t('Enter a path relative to the workspace or leave empty'),
                    ignoreFocusOut: true,
                });
            }
            const files = await vscode.window.showOpenDialog({
                title: field.label,
                defaultUri: vscode.Uri.file(settings.workspaceFolder),
                canSelectFiles: field.kind !== 'directory',
                canSelectFolders: field.kind === 'directory',
                canSelectMany: false,
                filters: field.extensions ? { [t('Supported files')]: field.extensions } : undefined,
            });
            return files?.[0]?.fsPath;
        },
        async parameter(field) {
            if (field.choices) {
                const picked = await vscode.window.showQuickPick(
                    field.choices.map((value) => ({
                        label: vscode.l10n.bundle?.[value] ?? value,
                        description: value === field.default ? t('Default') : undefined,
                        value,
                    })),
                    { title: field.label, ignoreFocusOut: true },
                );
                return picked?.value;
            }
            return vscode.window.showInputBox({
                title: field.label,
                value: field.default,
                validateInput: (value) => (!field.optional && !value.trim() ? t('Enter a value.') : undefined),
                ignoreFocusOut: true,
            });
        },
        async output(field, suggested) {
            if (field.kind === 'directory') {
                const folder = await folderPath(field.label, suggested);
                return folder && path.resolve(path.dirname(suggested), folder);
            }
            const uri = await vscode.window.showSaveDialog({
                title: field.label,
                defaultUri: vscode.Uri.file(suggested),
                filters: field.extensions ? { [t('Supported files')]: field.extensions } : undefined,
            });
            return uri?.fsPath;
        },
        async outputDirectory(suggested) {
            return folderPath(t('Output folder'), suggested);
        },
        async args(app) {
            const supplied = await vscode.window.showInputBox({
                title: commandText(app === 'minicad' ? 'runMiniCadCommand' : 'runEgpCommand').title,
                prompt: t('Enter a JSON array of CLI arguments'),
                value: '["--help"]',
                ignoreFocusOut: true,
                validateInput: (value) => {
                    try {
                        if (strings(JSON.parse(value))) {
                            return undefined;
                        }
                    } catch {
                        // Use the same message for invalid JSON and invalid argument types.
                    }
                    return t('Enter a JSON array of strings.');
                },
            });
            return supplied === undefined ? undefined : JSON.parse(supplied);
        },
        async preset(presets) {
            return (
                await vscode.window.showQuickPick(
                    presets.map((preset) => ({
                        label: preset.name,
                        description: preset.id,
                        detail: preset.description,
                        preset,
                    })),
                    { title: t('CAD/CAM preset'), matchOnDescription: true, matchOnDetail: true },
                )
            )?.preset;
        },
        presetError(error) {
            showError(error, true);
        },
    };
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
    jobs: Parameters<typeof execute>[0],
    interactive: boolean,
    directory?: string,
    toolToken?: vscode.CancellationToken,
) {
    async function executeJobs(
        token?: vscode.CancellationToken,
        progress?: vscode.Progress<{ message?: string; increment?: number }>,
    ) {
        const controller = new AbortController();
        const subscription = token?.onCancellationRequested(() => controller.abort());
        if (token?.isCancellationRequested) {
            controller.abort();
        }
        try {
            return await execute(
                jobs,
                settings,
                { signal: controller.signal, log: (text) => output.append(text) },
                (message, completed) =>
                    progress?.report({ message, increment: completed === 0 ? 0 : 100 / jobs.length }),
                directory,
            );
        } finally {
            subscription?.dispose();
        }
    }

    const result = interactive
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
            : '';
        const summary = [saved, simulation].filter(Boolean).join(' ') || t('CAD/CAM finished.');
        const open = commandText('openResult').title;
        const show = t('Show Output');
        void vscode.window.showInformationMessage(summary, ...(files.length ? [open, show] : [show])).then((action) => {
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

async function invocationSettings(request: Invocation, uri?: vscode.Uri) {
    if (!request.workspaceFolder) {
        return settingsFor(uri);
    }
    const folder = vscode.Uri.file(path.resolve(request.workspaceFolder));
    if (!((await vscode.workspace.fs.stat(folder)).type & vscode.FileType.Directory)) {
        throw new Error(t('Workspace path is not a directory: {0}', folder.fsPath));
    }
    return settingsFor(folder, true);
}

export function activate(context: vscode.ExtensionContext) {
    setTranslator((message, ...args) => vscode.l10n.t(message, ...args));
    output = vscode.window.createOutputChannel('CAD/CAM');
    context.subscriptions.push(output, { dispose: () => openFiles.clear() });
    const commands = createCommands(context.asAbsolutePath('presets/builtin.json'), commandText);

    async function invoke(command: string, value: unknown, token?: vscode.CancellationToken) {
        const requestValue = value instanceof vscode.Uri ? undefined : value;
        const interactive =
            !token && (requestValue === undefined || (record(requestValue) && requestValue.interactive === true));
        try {
            requireTrust();
            const request = requestValue === undefined ? {} : parseInvocation(requestValue);
            let uri = value instanceof vscode.Uri && value.scheme === 'file' ? value : activeFile();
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
            const settings = await invocationSettings(request, uri);
            return await commands.invoke(
                command,
                request,
                settings,
                (name, jobs, directory) => run(name, settings, jobs, interactive, directory, token),
                interactive ? promptsFor(settings, uri) : undefined,
            );
        } catch (error) {
            return showError(error, interactive);
        }
    }

    // Palette commands and agent tools share the command catalog and the same workflow runner.
    for (const id of commandIds) {
        context.subscriptions.push(vscode.commands.registerCommand('cadcam.' + id, (value) => invoke(id, value)));
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.configureApplications', async (value) => {
            try {
                requireTrust();
                return await configureApplications(activeFile() ?? vscode.workspace.workspaceFolders?.[0]?.uri, value);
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
                    const settings = await invocationSettings(request, activeFile());
                    return toolResult(await commands.list(settings, request));
                } catch (error) {
                    return toolResult(showError(error, false));
                }
            },
        }),
        vscode.lm.registerTool<{ command: string } & Invocation>('cadcam_run_command', {
            prepareInvocation: ({ input }) => ({ invocationMessage: t('Running CAD/CAM command {0}', input.command) }),
            async invoke({ input }, token) {
                return toolResult(await invoke(input.command, input, token));
            },
        }),
    );
}
