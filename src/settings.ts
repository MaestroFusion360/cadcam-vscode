import * as path from 'node:path';
import { t } from './localization';
import { Launcher, Settings, record, strings } from './model';

// VS Code and the standalone CLI use the same launcher and path rules.
export function resolveSettings(workspaceFolder: string, get: (key: string) => unknown): Settings {
    const replaceWorkspace = (value: string) => value.replaceAll('${workspaceFolder}', () => workspaceFolder);
    const resolve = (value: string) => path.resolve(workspaceFolder, replaceWorkspace(value));
    const settingPath = (key: string, fallback: string) => {
        const value = get(key);
        return typeof value === 'string' && value.trim() ? resolve(value) : fallback;
    };

    function launcher(setting: string, fallback?: string): Launcher | undefined {
        const value = get(setting);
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
            throw new Error(t('Invalid launcher setting: {0}. Supply a program path or a launcher object.', setting));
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
        workingDirectory: settingPath('workingDirectory', workspaceFolder),
        outputDirectory: settingPath('outputDirectory', ''),
        presetsPath: settingPath('presetsPath', resolve('.cadcam/presets.json')),
        launchers: {
            minicad: launcher('minicad.cliPath', `minicad_cli${suffix}`)!,
            egp: launcher('egp.cliPath', `easy_gcode_plot_cli${suffix}`)!,
        },
        gui: {
            minicad: launcher('minicad.guiPath'),
            egp: launcher('egp.guiPath'),
        },
    };
}
