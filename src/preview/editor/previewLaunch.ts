import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { resolveEgpLanguage } from '../../egp/egp';
import { t } from '../../core/localization';
import { Launcher, Settings } from '../../core/model';
import { launchProgram, runProcess, RunContext } from '../../runtime/processRunner';

export type PreviewLanguage = 'auto' | 'fanuc_mill' | 'fanuc_turn';
export type NativeApp = 'minicad' | 'egp';
type Launch = { launcher: Launcher; args: string[]; viaCli?: boolean };

const windows = process.platform === 'win32';
const minicadGui = windows ? 'MiniCAD.exe' : 'minicad';
const egpGui = windows ? 'easy_gcode_plot.exe' : 'easy_gcode_plot';
const egpCli = windows ? 'easy_gcode_plot_cli.exe' : 'easy_gcode_plot_cli';

export async function availableLauncher(launcher: Launcher, cwd: string): Promise<Launcher | undefined> {
    const workingDirectory = launcher.cwd ?? cwd;
    if (!(await stat(workingDirectory).catch(() => undefined))?.isDirectory()) return;
    const configured = launcher.path;
    const names = windows && !path.extname(configured) ? [configured + '.exe', configured + '.com'] : [configured];
    const directories = /[\\/]/.test(configured)
        ? [workingDirectory]
        : (process.env.PATH ?? '').split(path.delimiter).map((entry) => entry.trim().replace(/^"|"$/g, ''));
    for (const directory of directories) {
        if (!directory) continue;
        for (const name of names) {
            const candidate = path.resolve(workingDirectory, directory, name);
            if (windows && /\.(bat|cmd)$/i.test(candidate)) continue;
            try {
                if (!(await stat(candidate)).isFile()) continue;
                await access(candidate, constants.X_OK);
                return { ...launcher, path: candidate };
            } catch {
                // Continue looking in PATH, if the launcher was a program name.
            }
        }
    }
}

export async function resolvePreviewLaunch(
    app: NativeApp,
    file: string,
    language: PreviewLanguage,
    settings: Settings,
): Promise<Launch | string> {
    const cwd = settings.workingDirectory;
    if (app === 'minicad') {
        const launcher = await availableLauncher(settings.gui.minicad ?? { path: minicadGui }, cwd);
        return launcher
            ? { launcher, args: [file] }
            : t('Configure the MiniCAD desktop executable in CAD/CAM settings.');
    }

    const [cli, gui] = await Promise.all([
        availableLauncher(settings.launchers.egp, cwd),
        availableLauncher(settings.gui.egp ?? { path: egpGui }, cwd),
    ]);
    const companion = cli && (await availableLauncher({ path: path.join(path.dirname(cli.path), egpGui) }, cwd));
    const desktop = gui ?? companion;
    const args = ['simulate', file];
    const resolved =
        language === 'auto' ? await resolveEgpLanguage(args, cli?.cwd ?? cwd) : [...args, '--lang', language];
    if (desktop && resolved.length > args.length) {
        return { launcher: desktop, args: ['--simulate', ...resolved.slice(1)] };
    }
    // The packaged CLI launches the desktop executable from its own directory.
    if (cli && (companion || path.basename(cli.path).toLowerCase() !== egpCli || cli.args?.length)) {
        return { launcher: cli, args: resolved, viaCli: true };
    }
    return desktop
        ? t('Select Milling or Turning to open the program in EGP.')
        : t('Configure the EGP desktop executable in CAD/CAM settings.');
}

export async function launchPreview(launch: Launch, settings: Settings, context: RunContext) {
    const { launcher, args } = launch;
    if (!launch.viaCli) {
        await launchProgram(launcher, args, settings.workingDirectory, context);
        return;
    }
    const result = await runProcess(launcher, args, settings.workingDirectory, context, true);
    if (result.exitCode !== 0) {
        throw new Error(t('Could not open the program in EGP. See the CAD/CAM output.'));
    }
}
