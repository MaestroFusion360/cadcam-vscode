import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import * as path from 'node:path';

// Matches the per-user Inno Setup installation and its uninstall registry key.
export function findMiniCadInstallation(
    platform = process.platform,
    env = process.env,
): { cli?: string; gui?: string } {
    if (platform !== 'win32') {
        return {};
    }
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

    const standard: { cli?: string; gui?: string } = env.LOCALAPPDATA
        ? executables(path.join(env.LOCALAPPDATA, 'Programs', 'MiniCAD'))
        : {};
    if (standard.cli && standard.gui) {
        return standard;
    }
    if (env.SystemRoot) {
        try {
            const output = execFileSync(
                path.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
                [
                    '-NoProfile',
                    '-NonInteractive',
                    '-Command',
                    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); Get-ItemPropertyValue -LiteralPath 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{DE77CBC7-9D1B-4573-A319-CEE92338778C}_is1' -Name InstallLocation -ErrorAction Stop",
                ],
                { encoding: 'utf8', windowsHide: true, timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] },
            );
            const directory = output.trim();
            if (directory && path.isAbsolute(directory)) {
                const installed = executables(directory);
                if (installed.cli || installed.gui) {
                    return installed;
                }
            }
        } catch {
            // An absent/stale registration or unavailable registry must preserve PATH/manual launchers.
        }
    }
    return standard;
}
