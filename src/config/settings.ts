import * as path from 'node:path';
import { findMiniCadInstallation } from '../minicad/minicadInstallation';
import { t } from '../core/localization';
import { Launcher, Settings, record, strings } from '../core/model';

export function resolveWorkingDirectory(settings: Settings, cwd?: string) {
    return cwd ? path.resolve(settings.workspaceFolder, cwd) : settings.workingDirectory;
}

function resolveSettingPath(workspaceFolder: string, value: unknown, fallback: string) {
    return typeof value === 'string' && value.trim()
        ? path.resolve(
              workspaceFolder,
              value.replaceAll('${workspaceFolder}', () => workspaceFolder),
          )
        : fallback;
}

export function resolvePresetsPath(workspaceFolder: string, value: unknown) {
    return resolveSettingPath(workspaceFolder, value, path.resolve(workspaceFolder, '.cadcam/presets.json'));
}

// VS Code and the standalone CLI use the same launcher and path rules.
export function resolveSettings(
    workspaceFolder: string,
    get: (key: string) => unknown,
    installed?: { cli?: string; gui?: string },
): Settings {
    const replaceWorkspace = (value: string) => value.replaceAll('${workspaceFolder}', () => workspaceFolder);
    const resolve = (value: string) => path.resolve(workspaceFolder, replaceWorkspace(value));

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
    const detected =
        installed ??
        (['minicad.cliPath', 'minicad.guiPath'].some((key) => get(key) === undefined || get(key) === '')
            ? findMiniCadInstallation()
            : {});
    return {
        workspaceFolder,
        workingDirectory: resolveSettingPath(workspaceFolder, get('workingDirectory'), workspaceFolder),
        outputDirectory: resolveSettingPath(workspaceFolder, get('outputDirectory'), ''),
        presetsPath: resolvePresetsPath(workspaceFolder, get('presetsPath')),
        launchers: {
            minicad: launcher('minicad.cliPath', detected.cli ?? `minicad_cli${suffix}`)!,
            egp: launcher('egp.cliPath', `easy_gcode_plot_cli${suffix}`)!,
        },
        gui: {
            minicad: launcher('minicad.guiPath', detected.gui),
            egp: launcher('egp.guiPath'),
        },
    };
}
