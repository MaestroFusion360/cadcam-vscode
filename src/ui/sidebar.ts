import * as path from 'node:path';
import * as vscode from 'vscode';
import { registerCommandsView } from './commandView';
import { technologyDatabase } from '../technology/integration';
import { toolLibraryDatabase } from '../technology/toolLibraryDatabase';
import { ToolLibrary } from '../technology/library';
import { WebServer } from './webServer';
import { settingsForCommand } from '../config/configuration';
import { cancelled } from '../commands/commands';
import { t } from '../core/localization';
import { RunResult, message } from '../core/model';
import { ScenarioTarget, recipeInvocation, recipeSource, registerRecipeCommands } from '../recipes/recipeCommands';
import { loadUserPresets } from '../recipes/recipeStore';
import { RunEntry, RunHistory, RunReplay } from '../workflow/runHistory';

interface Item extends vscode.TreeItem {
    children?: () => Item[] | Promise<Item[]>;
    scenarioTarget?: ScenarioTarget;
    historyId?: string;
}

function action(label: string, command: string, args: unknown[] = [], icon?: string): Item {
    return {
        label,
        command: { title: label, command, arguments: args },
        iconPath: icon ? new vscode.ThemeIcon(icon) : undefined,
    };
}

function group(id: string, label: string, children: Item['children']): Item {
    return { id, label, collapsibleState: vscode.TreeItemCollapsibleState.Collapsed, children };
}

function registerView(
    context: vscode.ExtensionContext,
    id: string,
    title: string,
    roots: () => Item[] | Promise<Item[]>,
    messageForView?: () => string | undefined,
) {
    const changes = new vscode.EventEmitter<void>();
    const view = vscode.window.createTreeView<Item>(id, {
        treeDataProvider: {
            onDidChangeTreeData: changes.event,
            getTreeItem: (item) => item,
            getChildren: (item) => (item ? (item.children?.() ?? []) : roots()),
        },
    });
    view.title = title;
    view.message = messageForView?.();
    context.subscriptions.push(changes, view);
    return () => {
        view.message = messageForView?.();
        changes.fire();
    };
}

async function recipes(folder: vscode.WorkspaceFolder): Promise<Item[]> {
    try {
        const presets = await loadUserPresets(recipeSource(folder));
        return presets.map((preset): Item => {
            const scenarioTarget = { folder: folder.uri, id: preset.id };
            const draft = !preset.steps.length;
            return {
                ...(draft
                    ? action(preset.name, 'cadcam.editScenario', [scenarioTarget], 'note')
                    : action(preset.name, 'cadcam.runPreset', [recipeInvocation(folder, preset.id)], 'play')),
                id: `scenario:${folder.uri.toString()}:${preset.id}`,
                scenarioTarget,
                contextValue: 'cadcamScenario',
                description: draft ? t('Draft') : undefined,
                tooltip: draft ? t('Scenario "{0}" has no steps.', preset.name) : (preset.description ?? preset.name),
                collapsibleState: vscode.TreeItemCollapsibleState.None,
            };
        });
    } catch (error) {
        return [{ label: t('Could not load scenarios'), description: message(error), tooltip: message(error) }];
    }
}

function recipeRoots() {
    const folders = vscode.workspace.workspaceFolders ?? [];
    if (!folders.length) {
        return [action(t('Open Folder'), 'vscode.openFolder', [], 'folder-opened')];
    }
    return folders.length === 1
        ? recipes(folders[0])
        : folders.map((folder) => group(`recipes:${folder.uri.toString()}`, folder.name, () => recipes(folder)));
}

function diagnostics(entry: RunEntry) {
    return [
        entry.title,
        new Date(entry.finishedAt).toISOString(),
        entry.status,
        entry.durationMs === undefined ? '' : entry.durationMs + ' ms',
        ...(entry.steps ?? []),
        entry.error,
        entry.stderr,
    ]
        .filter(Boolean)
        .join('\n');
}
function historyItem(entry: RunEntry): Item {
    const status = {
        ok: { icon: 'pass', label: t('Succeeded') },
        error: { icon: 'error', label: t('Failed') },
        cancelled: { icon: 'circle-slash', label: t('Cancelled') },
    }[entry.status];
    const elapsed = entry.durationMs;
    const description = [
        status.label,
        elapsed === undefined
            ? ''
            : elapsed < 1000
              ? t('{0} ms', String(elapsed))
              : t('{0} s', (elapsed / 1000).toFixed(2)),
        new Date(entry.finishedAt).toLocaleString(),
    ]
        .filter(Boolean)
        .join(' · ');
    const fileItem = (label: string, file: string, icon: string) => ({
        ...action(label, 'cadcam.openHistoryResult', [entry.id, file], icon),
        tooltip: file,
    });
    const children: Item[] = [];
    if (entry.error) {
        children.push({ label: entry.error, tooltip: entry.error, iconPath: new vscode.ThemeIcon('error') });
    }
    if (entry.status === 'error') {
        for (const label of entry.steps ?? [])
            children.push({ label, tooltip: entry.stderr || label, iconPath: new vscode.ThemeIcon('terminal') });
        children.push(action(t('Copy diagnostics'), 'cadcam.copyDiagnostics', [{ historyId: entry.id }], 'copy'));
    }
    if (entry.directory) {
        children.push(fileItem(t('Open result folder'), entry.directory, 'folder-opened'));
    }
    for (const file of entry.files) {
        if (file !== entry.directory) {
            children.push(fileItem(path.basename(file), file, 'file'));
        }
    }
    if (entry.fileCount > entry.files.length) {
        children.push({ label: t('{0} more results', entry.fileCount - entry.files.length) });
    }
    return {
        id: `run:${entry.id}`,
        historyId: entry.id,
        contextValue: entry.replay ? 'cadcamRepeatableRun' : 'cadcamRun',
        label: entry.title,
        description,
        tooltip: [entry.title, description, entry.workspaceFolder, ...(entry.steps ?? []), entry.error]
            .filter(Boolean)
            .join('\n'),
        iconPath: new vscode.ThemeIcon(status.icon),
        collapsibleState: children.length
            ? vscode.TreeItemCollapsibleState.Collapsed
            : vscode.TreeItemCollapsibleState.None,
        children: () => children,
    };
}

interface SidebarActions {
    inspectLibrary(args: string[], settings: import('../core/model').Settings): Promise<unknown>;
    requireTrust(): void;
    openResult(file: string, workspaceFolder: string): Promise<void>;
    showError(error: unknown, interactive: boolean): RunResult;
    repeat(entry: RunEntry): Promise<RunResult>;
}

export function registerSidebar(context: vscode.ExtensionContext, actions: SidebarActions) {
    const history = new RunHistory(context.workspaceState);
    registerCommandsView(context);
    const refreshRecipes = registerView(context, 'cadcam-sidebar-recipes', t('Custom Scenarios'), recipeRoots);
    const refreshHistory = registerView(
        context,
        'cadcam-sidebar-history',
        t('Run History'),
        () => history.entries.map(historyItem),
        () => (history.entries.length ? undefined : t('Completed CAD/CAM runs will appear here.')),
    );
    registerRecipeCommands(context, refreshRecipes, actions.requireTrust, actions.showError);

    const web = new WebServer(context.extensionPath);
    context.subscriptions.push(
        web,
        vscode.commands.registerCommand('cadcam.openWeb', async () => {
            try {
                actions.requireTrust();
                const settings = await settingsForCommand(vscode.window.activeTextEditor?.document.uri);
                const technology = technologyDatabase(context);
                let library: string | undefined, libraryError: string | undefined;
                try {
                    library =
                        toolLibraryDatabase() ??
                        (await new ToolLibrary((args) => actions.inspectLibrary(args, settings)).list()).database;
                } catch (error) {
                    libraryError = message(error);
                }
                const url = await web.start(vscode.env.language, settings.launchers, {
                    technology,
                    library,
                    libraryError,
                });
                await vscode.env.openExternal(vscode.Uri.parse(url));
            } catch (error) {
                return actions.showError(error, true);
            }
        }),
        vscode.commands.registerCommand('cadcam.openSettings', async () => {
            await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${context.extension.id}`);
        }),
        vscode.commands.registerCommand('cadcam.clearHistory', async () => {
            try {
                actions.requireTrust();
                if (!history.entries.length) {
                    return cancelled();
                }
                const clear = t('Clear History');
                const choice = await vscode.window.showWarningMessage(
                    t('Clear CAD/CAM run history?'),
                    { modal: true, detail: t('Generated files will remain on disk.') },
                    clear,
                );
                if (choice !== clear) {
                    return cancelled();
                }
                await history.clear();
                refreshHistory();
                return { status: 'ok', steps: [], files: [] } satisfies RunResult;
            } catch (error) {
                return actions.showError(error, true);
            }
        }),
        vscode.commands.registerCommand('cadcam.copyDiagnostics', async (item?: Item) => {
            const entry = history.entries.find((run) => run.id === item?.historyId);
            if (!entry) return;
            await vscode.env.clipboard.writeText(diagnostics(entry));
            void vscode.window.setStatusBarMessage(t('Diagnostics copied'), 2500);
        }),
        vscode.commands.registerCommand('cadcam.repeatHistory', async (item?: Item) => {
            try {
                actions.requireTrust();
                const entry = history.entries.find((run) => run.id === item?.historyId);
                if (!entry?.replay) {
                    return cancelled();
                }
                return await actions.repeat(entry);
            } catch (error) {
                return actions.showError(error, true);
            }
        }),
        vscode.commands.registerCommand('cadcam.openHistoryResult', async (id: string, file: string) => {
            try {
                actions.requireTrust();
                const entry = history.entries.find((run) => run.id === id);
                if (!entry || typeof file !== 'string' || (entry.directory !== file && !entry.files.includes(file))) {
                    throw new Error(t('This file is no longer in CAD/CAM history.'));
                }
                await actions.openResult(file, entry.workspaceFolder);
                return { status: 'ok', steps: [], files: [file] } satisfies RunResult;
            } catch (error) {
                return actions.showError(error, true);
            }
        }),
    );

    return (title: string, workspaceFolder: string, result: RunResult, replay?: RunReplay) => {
        const saved = history.record(title, workspaceFolder, result, replay);
        refreshHistory();
        return saved;
    };
}
