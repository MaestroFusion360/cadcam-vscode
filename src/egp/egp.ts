import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from '../core/localization';
import { message, record, Settings } from '../core/model';
import { runProcess, RunContext } from '../runtime/processRunner';

export async function listEgpKinematics(settings: Settings, context: RunContext): Promise<string[]> {
    const result = await runProcess(
        settings.launchers.egp,
        ['catalog', '--resource', 'kinematics', '--action', 'list'],
        settings.workingDirectory,
        context,
    );
    if (result.exitCode !== 0) {
        throw new Error(t('Could not load EGP kinematics profiles.'));
    }
    let profiles: unknown;
    try {
        profiles = JSON.parse(result.stdout);
    } catch (error) {
        throw new Error(t('Could not load EGP kinematics profiles.'), { cause: error });
    }
    if (!Array.isArray(profiles)) throw new Error(t('Could not load EGP kinematics profiles.'));
    return [
        ...new Set(
            profiles.filter(
                (item): item is string =>
                    typeof item === 'string' &&
                    item.length <= 128 &&
                    item.trim() === item &&
                    item.length > 0 &&
                    !item.startsWith('-'),
            ),
        ),
    ];
}

export async function manifestLanguage(filename: string) {
    let data: unknown;
    try {
        data = JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
    } catch (error) {
        throw new Error(t('Could not read the EGP simulation manifest {0}: {1}', filename, message(error)));
    }
    if (record(data) && data.version === 1) {
        return 'fanuc_mill';
    }
    if (record(data) && data.version === 2 && (data.dialect === 'fanuc_mill' || data.dialect === 'fanuc_turn')) {
        return data.dialect;
    }
    throw new Error(t('Unsupported EGP simulation manifest: {0}', filename));
}

export async function resolveEgpLanguage(args: string[], cwd: string) {
    const [command, source] = args;
    if (!['analyze', 'export', 'simulate', 'trace'].includes(command) || !source || source.startsWith('-')) {
        return args;
    }
    const separator = args.indexOf('--');
    const end = separator < 0 ? args.length : separator;
    const options = args.slice(2, end);
    const option = (name: string) =>
        options.findIndex((arg) => {
            const flag = arg.split('=', 1)[0];
            return flag.startsWith('--') && name.startsWith(flag);
        });
    if (option('--lang') !== -1 || option('--help') !== -1 || options.includes('-h')) {
        return args;
    }
    const bundleIndex = command === 'simulate' ? option('--bundle') : -1;
    const arg = options[bundleIndex];
    const bundle = arg && (arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : options[bundleIndex + 1]);
    const absolute = (filename: string) => (path.isAbsolute(filename) ? filename : cwd + path.sep + filename);
    const language = bundle && !bundle.startsWith('-') ? await manifestLanguage(absolute(bundle)) : undefined;
    return language ? [...args.slice(0, end), '--lang', language, ...args.slice(end)] : args;
}
