import { execFile, execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import * as path from 'node:path';

const registryScript =
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-ItemPropertyValue -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{DE77CBC7-9D1B-4573-A319-CEE92338778C}_is1' -Name InstallLocation -ErrorAction Stop";

function executable(file: string) {
    try {
        return statSync(file, { throwIfNoEntry: false })?.isFile() ? file : undefined;
    } catch {
        return undefined;
    }
}

function executables(directory: string) {
    const cli = path.join(directory, 'minicad_cli', 'minicad_cli.exe');
    const gui = path.join(directory, 'MiniCAD', 'MiniCAD.exe');
    return {
        cli: executable(cli),
        gui: executable(gui),
    };
}

function standardInstallation(env: NodeJS.ProcessEnv): { cli?: string; gui?: string } {
    return env.LOCALAPPDATA ? executables(path.join(env.LOCALAPPDATA, 'Programs', 'MiniCAD')) : {};
}

function powershell(env: NodeJS.ProcessEnv) {
    return path.join(env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function installedAt(output: string) {
    const directory = output.trim();
    if (!directory || !path.isAbsolute(directory)) return undefined;
    const installed = executables(directory);
    return installed.cli || installed.gui ? installed : undefined;
}

// Matches the per-user Inno Setup installation and its uninstall registry key.
export function findMiniCadInstallation(
    platform = process.platform,
    env = process.env,
): { cli?: string; gui?: string } {
    if (platform !== 'win32') {
        return {};
    }
    const standard = standardInstallation(env);
    if (standard.cli && standard.gui) {
        return standard;
    }
    if (env.SystemRoot) {
        try {
            const output = execFileSync(
                powershell(env),
                ['-NoProfile', '-NonInteractive', '-Command', registryScript],
                {
                    encoding: 'utf8',
                    windowsHide: true,
                    timeout: 1500,
                    stdio: ['ignore', 'pipe', 'ignore'],
                },
            );
            const installed = installedAt(output);
            if (installed) return installed;
        } catch {
            // An absent/stale registration or unavailable registry must preserve PATH/manual launchers.
        }
    }
    return standard;
}

// Preview must never block on registry access; the async variant is used off the open path.
export function findMiniCadInstallationAsync(
    platform = process.platform,
    env = process.env,
): Promise<{ cli?: string; gui?: string }> {
    if (platform !== 'win32') {
        return Promise.resolve({});
    }
    const standard = standardInstallation(env);
    if (standard.cli && standard.gui) {
        return Promise.resolve(standard);
    }
    if (!env.SystemRoot) {
        return Promise.resolve(standard);
    }
    return new Promise((resolve) => {
        execFile(
            powershell(env),
            ['-NoProfile', '-NonInteractive', '-Command', registryScript],
            { encoding: 'utf8', windowsHide: true, timeout: 1500 },
            (error, stdout) => {
                resolve(error ? standard : (installedAt(String(stdout)) ?? standard));
            },
        );
    });
}
