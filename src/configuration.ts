import * as path from 'node:path';
import * as vscode from 'vscode';
import { Launcher, Settings, record, strings } from './model';

export function settingsFor(uri?: vscode.Uri): Settings {
    const folder =
        (uri && vscode.workspace.getWorkspaceFolder(uri)) ??
        (vscode.workspace.workspaceFolders?.length === 1 ? vscode.workspace.workspaceFolders[0] : undefined);
    const workspaceFolder = folder?.uri.fsPath ?? (uri?.scheme === 'file' ? path.dirname(uri.fsPath) : process.cwd());
    const config = vscode.workspace.getConfiguration('cadcam', uri ?? folder?.uri);
    const replaceWorkspace = (value: string) => value.replaceAll('${workspaceFolder}', () => workspaceFolder);
    const resolve = (value: string) => path.resolve(workspaceFolder, replaceWorkspace(value));

    function launcher(setting: string, fallback?: string): Launcher | undefined {
        const value = config.get<unknown>(setting);
        if (value === undefined || value === '') {
            return fallback ? { path: fallback } : undefined;
        }
        const spec = typeof value === 'string' ? { path: value } : value;
        if (
            !record(spec) ||
            typeof spec.path !== 'string' ||
            !spec.path.trim() ||
            (spec.args !== undefined && !strings(spec.args)) ||
            (spec.cwd !== undefined && typeof spec.cwd !== 'string')
        ) {
            throw new Error(`Invalid cadcam.${setting}. Use a program path or { "path", "args", "cwd" }.`);
        }
        return {
            path: /[\\/]/.test(spec.path) || spec.path.includes('${workspaceFolder}') ? resolve(spec.path) : spec.path,
            args: spec.args?.map(replaceWorkspace),
            cwd: spec.cwd ? resolve(spec.cwd) : undefined,
        };
    }

    const suffix = process.platform === 'win32' ? '.exe' : '';
    return {
        workspaceFolder,
        workingDirectory: resolve(config.get<string>('workingDirectory') || '.'),
        outputDirectory: resolve(config.get<string>('outputDirectory') || '.cadcam/out'),
        presetsPath: resolve(config.get<string>('presetsPath') || '.cadcam/presets.json'),
        launchers: {
            minicad: launcher('minicad.executable', `minicad_cli${suffix}`)!,
            egp: launcher('egp.executable', `easy_gcode_plot_cli${suffix}`)!,
        },
        gui: {
            minicad: launcher('minicad.guiExecutable'),
            egp: launcher('egp.guiExecutable'),
        },
    };
}
