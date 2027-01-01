import { root, translate } from './configuration';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import type { Settings } from '../core/model';
type Launchers = Settings['launchers'];
let extensionLaunchers: Launchers | undefined;
export let databases: import('../ui/webServer').WebDatabases | undefined;
export function setLaunchers(value: Launchers, paths: import('../ui/webServer').WebDatabases) {
    databases = paths;
    const first = !extensionLaunchers;
    extensionLaunchers = value;
    return first;
}
function webSettings(launchers: Launchers) {
    return {
        workspaceFolder: root,
        workingDirectory: root,
        outputDirectory: root,
        presetsPath: path.join(root, '.cadcam', 'presets.json'),
        launchers,
        gui: {},
    };
}

export function egpSettings() {
    if (extensionLaunchers && !process.env.CADCAM_EGP_ENTRY) return webSettings(extensionLaunchers);
    const candidates = [];
    if (process.env.CADCAM_EGP_ENTRY) {
        candidates.push({
            entry: process.env.CADCAM_EGP_ENTRY,
            python: process.env.CADCAM_EGP_PYTHON || 'python',
            cwd: path.dirname(process.env.CADCAM_EGP_ENTRY),
        });
    }
    const checkout = path.resolve(root, '..', 'easy_gcode_plot');
    candidates.push({
        entry: path.join(checkout, 'cli_main.py'),
        python: path.join(checkout, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
        cwd: checkout,
    });
    const found = candidates.find(
        (item) => existsSync(item.entry) && (item.python === 'python' || existsSync(item.python)),
    );
    if (!found)
        throw Error(translate('EGP CLI is not available for dev:web. Set CADCAM_EGP_PYTHON and CADCAM_EGP_ENTRY.'));
    return webSettings({
        minicad: { path: 'minicad_cli' },
        egp: { path: found.python, args: [found.entry], cwd: found.cwd },
    });
}

export function minicadSettings() {
    if (extensionLaunchers) return webSettings(extensionLaunchers);
    const checkout = path.resolve(root, '..', 'minicad');
    const python =
        process.env.CADCAM_MINICAD_PYTHON ||
        path.join(checkout, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const entry = process.env.CADCAM_MINICAD_ENTRY || path.join(checkout, 'cad_cli.py');
    if (!existsSync(entry) || !existsSync(python))
        throw Error(
            translate('MiniCAD is not available for dev:web. Set CADCAM_MINICAD_PYTHON and CADCAM_MINICAD_ENTRY.'),
        );
    return webSettings({
        minicad: { path: python, args: [entry], cwd: path.dirname(entry) },
        egp: { path: 'easy_gcode_plot_cli' },
    });
}
