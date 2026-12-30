import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { cancelled } from '../commands/commands';
import { t } from '../core/localization';
import { RunResult } from '../core/model';
import { RecipeSource, loadUserPresets, removeUserPresets, saveUserPreset } from './recipeStore';
import { registerScenarioEditor } from './scenarioEditor';
import { resolvePresetsPath } from '../config/settings';

export interface ScenarioTarget {
    folder: vscode.Uri;
    id: string;
}

type ScenarioSelection = ScenarioTarget | { scenarioTarget?: ScenarioTarget };

function selectedScenario(selection?: ScenarioSelection) {
    return selection && ('folder' in selection ? selection : selection.scenarioTarget);
}

export function recipeSource(folder: vscode.WorkspaceFolder): RecipeSource {
    const value = vscode.workspace.getConfiguration('cadcam', folder.uri).get('presetsPath');
    return { workspaceFolder: folder.uri.fsPath, presetsPath: resolvePresetsPath(folder.uri.fsPath, value) };
}

export function recipeInvocation(folder: vscode.WorkspaceFolder, preset: string) {
    return { preset, workspaceFolder: folder.uri.fsPath, interactive: true };
}

async function pickFolder(uri?: vscode.Uri) {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) {
        throw new Error(t('Open a workspace folder to manage CAD/CAM scenarios.'));
    }
    if (uri instanceof vscode.Uri) {
        return folders.find((folder) => folder.uri.toString() === uri.toString());
    }
    return folders.length === 1
        ? folders[0]
        : vscode.window.showWorkspaceFolderPick({ placeHolder: t('Select the CAD/CAM workspace folder') });
}

export function registerRecipeCommands(
    context: vscode.ExtensionContext,
    refresh: () => void,
    requireTrust: () => void,
    showError: (error: unknown, interactive: boolean) => RunResult,
) {
    function register<T>(id: string, handler: (argument?: T) => Promise<RunResult>) {
        context.subscriptions.push(
            vscode.commands.registerCommand(id, async (argument?: T) => {
                try {
                    requireTrust();
                    return await handler(argument);
                } catch (error) {
                    return showError(error, true);
                }
            }),
        );
    }

    context.subscriptions.push(
        vscode.workspace.onDidChangeWorkspaceFolders(refresh),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (event.affectsConfiguration('cadcam.presetsPath')) {
                refresh();
            }
        }),
        vscode.commands.registerCommand('cadcam.refreshScenarios', refresh),
    );

    const editor = registerScenarioEditor(
        context,
        (uri) => {
            const folder = vscode.workspace.workspaceFolders?.find((item) => item.uri.toString() === uri);
            if (!folder) {
                throw new Error(t('Open a workspace folder to manage CAD/CAM scenarios.'));
            }
            return recipeSource(folder);
        },
        requireTrust,
        refresh,
    );

    register('cadcam.addScenario', async (uri?: vscode.Uri) => {
        const folder = await pickFolder(uri);
        if (!folder) {
            return cancelled();
        }
        const name = await vscode.window.showInputBox({
            title: t('Scenario name'),
            validateInput: (value) => (value.trim() ? undefined : t('Enter a scenario name.')),
        });
        if (!name?.trim()) {
            return cancelled();
        }
        const preset = { id: 'user-' + randomUUID(), name: name.trim(), steps: [] };
        await saveUserPreset(recipeSource(folder), preset);
        refresh();
        await editor.open(folder.uri, preset);
        return { status: 'ok', steps: [], files: [] };
    });

    register('cadcam.editScenario', async (selection?: ScenarioSelection) => {
        const target = selectedScenario(selection);
        const folder = target && (await pickFolder(target.folder));
        if (!target || !folder) {
            return cancelled();
        }
        const current = (await loadUserPresets(recipeSource(folder))).find(({ id }) => id === target.id);
        if (!current) {
            return cancelled();
        }
        await editor.open(folder.uri, current);
        return { status: 'ok', steps: [], files: [] };
    });

    async function remove(folder: vscode.WorkspaceFolder, id?: string): Promise<RunResult> {
        const source = recipeSource(folder);
        const presets = await loadUserPresets(source);
        const preset = id === undefined ? undefined : presets.find((item) => item.id === id);
        if (!presets.length || (id !== undefined && !preset)) {
            return cancelled();
        }
        const confirm = preset ? t('Delete Scenario') : t('Clear Scenarios');
        const title = preset ? t('Delete scenario "{0}"?', preset.name) : t('Clear all custom scenarios?');
        if (
            (await vscode.window.showWarningMessage(title, { modal: true, detail: folder.name }, confirm)) !== confirm
        ) {
            return cancelled();
        }
        await removeUserPresets(source, id);
        editor.deleted(folder.uri, id);
        refresh();
        return { status: 'ok', steps: [], files: [] };
    }

    register('cadcam.clearScenarios', async (uri?: vscode.Uri) => {
        const folder = await pickFolder(uri);
        return folder ? remove(folder) : cancelled();
    });
    register('cadcam.deleteScenario', async (selection?: ScenarioSelection) => {
        const target = selectedScenario(selection);
        const folder = target && (await pickFolder(target.folder));
        return folder && target ? remove(folder, target.id) : cancelled();
    });
}
