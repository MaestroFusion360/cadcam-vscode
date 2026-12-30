import * as path from 'node:path';
import * as vscode from 'vscode';
import { promptNativeCommand } from './nativePrompts';
import { commandText } from './commandText';
import type { CommandPrompts } from './commands';
import { t } from '../core/localization';
import type { EntitySelectionOptions } from '../minicad/recipePrompts';
import { PathField, Settings, strings } from '../core/model';
import type { EngineeringPreview } from '../preview/editor/engineeringPreview';
import { previewFormat } from '../preview/editor/previewFormats';
import { showPointPicker } from '../ui/pointPicker';
import { createRecipeEditor } from '../recipeEditor/index';
import { openSceneInspector, type SceneEditorHost } from '../recipeEditor/scene';
import { savePendingScenario } from '../recipes/scenarioEditor';

function matches(uri: vscode.Uri, field: PathField) {
    return !field.extensions || field.extensions.includes(path.extname(uri.fsPath).slice(1).toLowerCase());
}

export function promptsFor(
    settings: Settings,
    engineeringPreview: EngineeringPreview,
    editorHost: () => SceneEditorHost,
    showError: (error: unknown) => void,
    candidate?: vscode.Uri,
    releaseSelections: (() => void)[] = [],
    extensionUri?: vscode.Uri,
): CommandPrompts {
    async function inputFile(field: PathField) {
        const files = await vscode.window.showOpenDialog({
            title: field.label,
            defaultUri: vscode.Uri.file(settings.workingDirectory),
            canSelectFiles: field.kind !== 'directory',
            canSelectFolders: field.kind === 'directory',
            canSelectMany: false,
            filters: field.extensions ? { [t('Supported files')]: field.extensions } : undefined,
        });
        return files?.[0]?.fsPath;
    }

    function folderPath(title: string, suggested: string) {
        return vscode.window.showInputBox({
            title,
            prompt: t('Enter an output folder path'),
            value: suggested,
            ignoreFocusOut: true,
            validateInput: (value) => (value.trim() ? undefined : t('Enter a folder path.')),
        });
    }

    async function selectEntities(title: string, file: string | undefined, options: EntitySelectionOptions) {
        if (!file || previewFormat(file) !== 'drawing') return undefined;
        const result = await engineeringPreview.select(vscode.Uri.file(file), {
            ...options,
            mode: 'entities',
            title: t(title),
            count: options.count ?? 0,
            min: options.min ?? 1,
        });
        if (!result) return result;
        releaseSelections.push(result.release);
        return result.picks;
    }

    return {
        miniCad: {
            activeFile: candidate?.fsPath,
            async pick(title, choices) {
                return (
                    await vscode.window.showQuickPick(choices, {
                        title,
                        ignoreFocusOut: true,
                        matchOnDescription: true,
                    })
                )?.value;
            },
            async select(title, choices) {
                const picked = await vscode.window.showQuickPick(choices, {
                    title,
                    canPickMany: true,
                    ignoreFocusOut: true,
                    matchOnDescription: true,
                    placeHolder: t('Select one or more items and press Enter'),
                });
                return picked?.map(({ value }) => value);
            },
            text: async (title, validateInput, prompt) =>
                vscode.window.showInputBox({ title, validateInput, prompt, ignoreFocusOut: true }),
            file: (field) => inputFile({ ...field, label: t(field.label) }),
            inspect: (args) => editorHost().inspect(args),
            async selectPoints(title, count, file) {
                const target = file;
                if (!target || previewFormat(target) !== 'drawing') {
                    return process.env.CADCAM_TEST_NODE ? undefined : showPointPicker(title, count);
                }
                const result = await engineeringPreview.select(vscode.Uri.file(target), {
                    mode: 'points',
                    title: t(title),
                    count,
                    min: count || 2,
                });
                if (!result) return result;
                releaseSelections.push(result.release);
                return result.points;
            },
            async selectEdges(title, count, file) {
                const picked = await selectEntities(title, file, { count, min: count, edges: true, editable: true });
                if (picked === undefined) throw new Error(t('Geometry selection is not available for this preview.'));
                return picked;
            },
            selectEntities,
            scenePanel: extensionUri
                ? (source, report, object) => openSceneInspector(extensionUri, editorHost(), source, report, object)
                : undefined,
            recipeEditor:
                extensionUri && !process.env.CADCAM_TEST_NODE
                    ? createRecipeEditor(extensionUri, editorHost())
                    : undefined,
        },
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
                    prompt: t('Enter a path relative to the working directory or leave empty'),
                    ignoreFocusOut: true,
                });
            }
            return inputFile(field);
        },
        async parameter(field) {
            if (field.choices) {
                const picked = await vscode.window.showQuickPick(
                    field.choices.map((value) => ({
                        label: t(value),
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
        async native(command) {
            return promptNativeCommand(
                command,
                {
                    input: inputFile,
                    async output(field, suggested) {
                        if (field.kind === 'directory') return folderPath(field.label, suggested);
                        return (
                            await vscode.window.showSaveDialog({
                                title: field.label,
                                defaultUri: vscode.Uri.file(suggested),
                                filters: field.extensions ? { [t('Supported files')]: field.extensions } : undefined,
                            })
                        )?.fsPath;
                    },
                    async value(argument, label) {
                        const title = `${commandText(command.id).title}: ${label}`;
                        if (argument.type === 'boolean') {
                            return (
                                await vscode.window.showQuickPick(
                                    [
                                        { label: t('Yes'), value: true },
                                        { label: t('No'), value: false },
                                    ],
                                    { title, ignoreFocusOut: true },
                                )
                            )?.value;
                        }
                        const multiple =
                            argument.arity === '+' ||
                            argument.arity === '*' ||
                            (typeof argument.arity === 'number' && argument.arity > 1);
                        if (argument.choices) {
                            const items = argument.choices.map((value) => ({ label: String(value), value }));
                            if (multiple) {
                                const selected = await vscode.window.showQuickPick(items, {
                                    title,
                                    canPickMany: true,
                                    ignoreFocusOut: true,
                                });
                                return selected?.map(({ value }) => value);
                            }
                            return (await vscode.window.showQuickPick(items, { title, ignoreFocusOut: true }))?.value;
                        }
                        const numeric = argument.type === 'number' || argument.type === 'integer';
                        const parse = (value: string) => (multiple ? value.trim().split(/\s+/) : [value]);
                        const supplied = await vscode.window.showInputBox({
                            title,
                            prompt: argument.description,
                            value:
                                argument.default === undefined
                                    ? ''
                                    : Array.isArray(argument.default)
                                      ? argument.default.join(' ')
                                      : String(argument.default),
                            ignoreFocusOut: true,
                            validateInput: (value) => {
                                const values = parse(value);
                                if (
                                    !value.trim() ||
                                    (typeof argument.arity === 'number' && values.length !== argument.arity)
                                )
                                    return t('Enter a value.');
                                if (
                                    numeric &&
                                    values.some(
                                        (item) =>
                                            !Number.isFinite(Number(item)) ||
                                            (argument.type === 'integer' && !Number.isInteger(Number(item))),
                                    )
                                )
                                    return t('Enter a valid number.');
                                return undefined;
                            },
                        });
                        if (supplied === undefined) return;
                        const values = parse(supplied).map((value) => (numeric ? Number(value) : value));
                        return multiple ? values : values[0];
                    },
                },
                settings.outputDirectory || settings.workingDirectory,
            );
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
        savePreset: (id) => savePendingScenario(settings.workspaceFolder, id),
        presetError: showError,
    };
}
