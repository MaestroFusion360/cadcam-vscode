import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../core/localization';
import { RunResult, record } from '../core/model';
import { resolveSettings } from './settings';
import { findMiniCadInstallationAsync } from '../minicad/minicadInstallation';

export function settingsFor(uri?: vscode.Uri, directory = false, installed?: { cli?: string; gui?: string }) {
    const folders = vscode.workspace.workspaceFolders;
    const folder =
        (uri && vscode.workspace.getWorkspaceFolder(uri)) ?? (!uri || folders?.length === 1 ? folders?.[0] : undefined);
    const workspace =
        directory && uri ? uri.fsPath : (folder?.uri.fsPath ?? (uri ? path.dirname(uri.fsPath) : process.cwd()));
    const config = vscode.workspace.getConfiguration('cadcam', uri ?? folder?.uri);
    return resolveSettings(workspace, (key) => config.get(key), installed);
}

// Resolve launchers off the extension host's synchronous command path.
export async function settingsForCommand(uri?: vscode.Uri, directory = false) {
    const folders = vscode.workspace.workspaceFolders;
    const folder =
        (uri && vscode.workspace.getWorkspaceFolder(uri)) ?? (!uri || folders?.length === 1 ? folders?.[0] : undefined);
    const config = vscode.workspace.getConfiguration('cadcam', uri ?? folder?.uri);
    const detect = ['minicad.cliPath', 'minicad.guiPath'].some((key) => {
        const value = config.get(key);
        return value === undefined || value === '';
    });
    return settingsFor(uri, directory, detect ? await findMiniCadInstallationAsync() : {});
}

export async function configureApplications(uri: vscode.Uri | undefined, value: unknown): Promise<RunResult> {
    const choices = [
        { label: t('MiniCAD CLI'), setting: 'minicad.cliPath' },
        { label: t('MiniCAD desktop'), setting: 'minicad.guiPath' },
        { label: t('Easy G-Code Plot CLI'), setting: 'egp.cliPath' },
        { label: t('Easy G-Code Plot desktop'), setting: 'egp.guiPath' },
    ];
    const request = record(value) && !(value instanceof vscode.Uri) ? value : undefined;
    const selected = request
        ? choices.find((choice) => choice.setting === request.setting)
        : await vscode.window.showQuickPick(choices, { title: t('Configure MiniCAD and EGP') });
    if (request && (!selected || typeof request.path !== 'string')) {
        throw new Error(t('Supply an application setting and executable path.'));
    }
    let file = request?.path as string | undefined;
    if (selected && file === undefined) {
        file = (await vscode.window.showOpenDialog({ title: selected.label, canSelectMany: false }))?.[0]?.fsPath;
    }
    if (!selected || file === undefined) {
        return { status: 'cancelled', steps: [], files: [] };
    }
    const config = vscode.workspace.getConfiguration('cadcam', uri);
    const current = config.inspect(selected.setting);
    const target =
        current?.workspaceFolderValue !== undefined
            ? vscode.ConfigurationTarget.WorkspaceFolder
            : current?.workspaceValue !== undefined
              ? vscode.ConfigurationTarget.Workspace
              : vscode.ConfigurationTarget.Global;
    await config.update(selected.setting, file, target);
    if (!request) {
        void vscode.window.showInformationMessage(t('Saved the executable path for {0}.', selected.label));
    }
    return { status: 'ok', steps: [], files: [] };
}
