import * as path from 'node:path';
import * as vscode from 'vscode';
import { operations } from './adapters';
import { settingsFor } from './configuration';
import { App, PathField, Preset, RunOptions, RunResult, Settings, message, record, strings } from './model';
import { loadPresets } from './presets';
import { openInProgram } from './processRunner';
import { Prompts, execute, preparePreset, rawJob } from './workflow';

let output: vscode.OutputChannel;
const openFiles = new Map<string, Settings>();
const cancelled = (): RunResult => ({
    status: 'cancelled',
    steps: [],
    files: [],
});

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
        throw new Error(`Could not open ${file} with the system file association.`);
    }
}

async function pickResult(files: string[]) {
    const selected =
        files.length === 1
            ? files[0]
            : (
                  await vscode.window.showQuickPick(
                      files.map((file) => ({
                          label: path.basename(file),
                          description: path.dirname(file),
                          file,
                      })),
                      { title: 'CAD/CAM results', matchOnDescription: true },
                  )
              )?.file;
    if (selected) {
        await openResult(selected, openFiles.get(selected) ?? settingsFor(vscode.Uri.file(selected)));
    }
}

function matches(uri: vscode.Uri, field: PathField) {
    return (
        uri.scheme === 'file' &&
        (!field.extensions || field.extensions.includes(path.extname(uri.fsPath).slice(1).toLowerCase()))
    );
}

function promptsFor(settings: Settings, candidate?: vscode.Uri): Prompts {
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
                    prompt: 'Enter a path relative to the workspace or leave empty',
                    ignoreFocusOut: true,
                });
            }
            const files = await vscode.window.showOpenDialog({
                title: field.label,
                defaultUri: vscode.Uri.file(settings.workspaceFolder),
                canSelectFiles: field.kind !== 'directory',
                canSelectFolders: field.kind === 'directory',
                canSelectMany: false,
                filters: field.extensions ? { 'Supported files': field.extensions } : undefined,
            });
            return files?.[0].fsPath;
        },
        async parameter(field) {
            if (field.choices) {
                const picked = await vscode.window.showQuickPick(
                    field.choices.map((value) => ({
                        label: value,
                        description: value === field.default ? 'Default' : undefined,
                        value,
                    })),
                    { title: field.label, ignoreFocusOut: true },
                );
                return picked?.value;
            }
            return vscode.window.showInputBox({
                title: field.label,
                value: field.default,
                validateInput: (value) => (!field.optional && !value.trim() ? 'Enter a value.' : undefined),
                ignoreFocusOut: true,
            });
        },
        async output(field, suggested) {
            const choice = await vscode.window.showQuickPick(['Use new default path', 'Choose a path'], {
                title: field.label,
                placeHolder: suggested,
                ignoreFocusOut: true,
            });
            if (!choice) {
                return;
            }
            if (choice === 'Use new default path') {
                return suggested;
            }
            if (field.kind === 'directory') {
                return vscode.window.showInputBox({
                    title: field.label,
                    prompt: 'Enter a new folder path',
                    value: suggested,
                    ignoreFocusOut: true,
                    validateInput: (value) => (value.trim() ? undefined : 'Enter a folder path.'),
                });
            }
            const uri = await vscode.window.showSaveDialog({
                title: field.label,
                defaultUri: vscode.Uri.file(path.join(settings.workspaceFolder, path.basename(suggested))),
                filters: field.extensions ? { 'Supported files': field.extensions } : undefined,
            });
            return uri?.fsPath;
        },
    };
}

interface Invocation extends RunOptions {
    preset?: string;
    args?: string[];
}

function inputFor(value: unknown) {
    const uri = value instanceof vscode.Uri ? value : vscode.window.activeTextEditor?.document.uri;
    const request = record(value) && !(value instanceof vscode.Uri) ? (value as Invocation) : undefined;
    return {
        uri: uri?.scheme === 'file' ? uri : undefined,
        request,
        interactive: request?.interactive ?? !request,
    };
}

async function runWithProgress(
    title: string,
    settings: Settings,
    jobs: Parameters<typeof execute>[0],
    interactive: boolean,
    directory?: string,
) {
    const result = await vscode.window.withProgress(
        {
            title: `CAD/CAM: ${title}`,
            location: vscode.ProgressLocation.Notification,
            cancellable: true,
        },
        async (progress, token) => {
            const controller = new AbortController();
            const subscription = token.onCancellationRequested(() => controller.abort());
            if (token.isCancellationRequested) {
                controller.abort();
            }
            try {
                return await execute(
                    jobs,
                    settings,
                    { signal: controller.signal, log: (text) => output.append(text) },
                    (message, completed) =>
                        progress.report({
                            message,
                            increment: completed === 0 ? 0 : 100 / jobs.length,
                        }),
                    directory,
                );
            } finally {
                subscription.dispose();
            }
        },
    );
    for (const file of result.files) {
        openFiles.set(file, settings);
    }
    if (interactive && result.status === 'ok') {
        const summary = result.steps.some((step) => step.simulation?.status === 'submitted')
            ? 'Simulation request submitted to EGP. Check playback in EGP.'
            : 'CAD/CAM finished.';
        void vscode.window
            .showInformationMessage(
                result.files.length ? `${summary} ${result.files.length} result path(s).` : summary,
                ...(result.files.length ? ['Open Result', 'Show Output'] : ['Show Output']),
            )
            .then((action) => {
                if (action === 'Open Result') {
                    void pickResult(result.files).catch((error) => showError(error, true));
                }
                if (action === 'Show Output') {
                    output.show(true);
                }
            });
    } else if (interactive && result.status === 'error') {
        showError(result.error, true);
    }
    return result;
}

function showError(error: unknown, interactive: boolean): RunResult {
    const result: RunResult = {
        status: 'error',
        steps: [],
        files: [],
        error: message(error),
    };
    output.appendLine(`[error] ${result.error}`);
    if (interactive) {
        void vscode.window.showErrorMessage(result.error!, 'Show Output').then((action) => {
            if (action) {
                output.show(true);
            }
        });
    }
    return result;
}

async function invoke(context: vscode.ExtensionContext, value: unknown, operation?: Preset, app?: App) {
    const { uri, request, interactive } = inputFor(value);
    try {
        if (!vscode.workspace.isTrusted) {
            throw new Error('CAD/CAM commands require a trusted workspace.');
        }
        const workspace =
            !uri && interactive && (vscode.workspace.workspaceFolders?.length ?? 0) > 1
                ? await vscode.window.showWorkspaceFolderPick({
                      placeHolder: 'Select the CAD/CAM workspace folder',
                  })
                : undefined;
        if (!uri && interactive && (vscode.workspace.workspaceFolders?.length ?? 0) > 1 && !workspace) {
            return cancelled();
        }
        const settings = settingsFor(uri ?? workspace?.uri);
        if (app) {
            let args = request?.args;
            if (interactive && args === undefined) {
                const supplied = await vscode.window.showInputBox({
                    title: `Run ${app === 'minicad' ? 'MiniCAD' : 'EGP'} Command`,
                    prompt: 'Enter a JSON array of CLI arguments',
                    value: '["--help"]',
                    ignoreFocusOut: true,
                    validateInput: (value) => {
                        try {
                            if (strings(JSON.parse(value))) {
                                return undefined;
                            }
                        } catch {
                            /* validation below */
                        }
                        return 'Enter a JSON array of strings.';
                    },
                });
                if (supplied === undefined) {
                    return cancelled();
                }
                args = JSON.parse(supplied);
            }
            if (!strings(args)) {
                throw new Error('Supply args as a JSON array of strings.');
            }
            return await runWithProgress(app, settings, [rawJob(app, args, settings, request?.cwd)], interactive);
        }
        if (!operation) {
            const builtIn = await loadPresets(context.asAbsolutePath('presets/builtin.json'));
            let custom: Preset[] = [];
            try {
                custom = await loadPresets(settings.presetsPath, true);
            } catch (error) {
                if (!interactive || request?.preset) {
                    throw error;
                }
                showError(error, true);
            }
            const byId = new Map(builtIn.map((preset) => [preset.id, preset]));
            for (const preset of custom) {
                byId.set(preset.id, preset);
            }
            if (request?.preset !== undefined) {
                operation = byId.get(request.preset);
                if (!operation) {
                    throw new Error(`Preset not found: ${request.preset}`);
                }
            } else if (interactive) {
                operation = (
                    await vscode.window.showQuickPick(
                        [...byId.values()].map((preset) => ({
                            label: preset.name,
                            description: preset.id,
                            detail: preset.description,
                            preset,
                        })),
                        {
                            title: 'CAD/CAM preset',
                            matchOnDescription: true,
                            matchOnDetail: true,
                        },
                    )
                )?.preset;
                if (!operation) {
                    return cancelled();
                }
            } else {
                throw new Error('Supply the preset ID in the preset field.');
            }
        }
        const plan = await preparePreset(
            operation,
            settings,
            request ?? {},
            interactive ? promptsFor(settings, uri) : undefined,
        );
        return plan
            ? await runWithProgress(operation.name, settings, plan.jobs, interactive, plan.directory)
            : cancelled();
    } catch (error) {
        return showError(error, interactive);
    }
}

export function activate(context: vscode.ExtensionContext) {
    output = vscode.window.createOutputChannel('CAD/CAM');
    context.subscriptions.push(output);
    const titles = new Map<string, string>(
        context.extension.packageJSON.contributes.commands.map((command: { command: string; title: string }) => [
            command.command,
            command.title,
        ]),
    );
    for (const operation of operations) {
        const command = 'cadcam.' + operation.id;
        context.subscriptions.push(
            vscode.commands.registerCommand(command, (value) =>
                invoke(context, value, {
                    ...operation,
                    name: titles.get(command) ?? operation.name,
                }),
            ),
        );
    }
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.runMiniCadCommand', (value) =>
            invoke(context, value, undefined, 'minicad'),
        ),
        vscode.commands.registerCommand('cadcam.runEgpCommand', (value) => invoke(context, value, undefined, 'egp')),
        vscode.commands.registerCommand('cadcam.runPreset', (value) => invoke(context, value)),
        vscode.commands.registerCommand('cadcam.openResult', async () => {
            try {
                if (openFiles.size) {
                    await pickResult([...openFiles.keys()].reverse());
                } else {
                    void vscode.window.showInformationMessage('Run a CAD/CAM command to produce results.');
                }
            } catch (error) {
                showError(error, true);
            }
        }),
    );
}
