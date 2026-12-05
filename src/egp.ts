import { open, readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from './localization';
import { message, record } from './model';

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

async function hasMillingHeader(filename: string) {
    if (['.h', '.mpf', '.spf'].includes(path.extname(filename).toLowerCase()) || !(await stat(filename)).isFile()) {
        return false;
    }
    const file = await open(filename);
    try {
        // FANUC programs normally declare their machining mode in the header.
        const buffer = Buffer.alloc(128 * 1024);
        const { bytesRead } = await file.read(buffer);
        let source = buffer.toString('latin1', 0, bytesRead);
        if (bytesRead === buffer.length) {
            source = source.slice(0, source.lastIndexOf('\n') + 1);
        }
        const code = source.replace(/\([^\r\n)]*\)?|;[^\r\n]*|#<[^>\r\n]*>/g, '');
        const words = new Set(
            [...code.matchAll(/([GM])[ \t]*0*(\d+)(?:\.(\d+))?/gi)]
                .filter((match) => !match[3] || Number(match[3]) === 0)
                .map((match) => match[1].toUpperCase() + match[2]),
        );
        return !words.has('G96') && (words.has('G17') || words.has('G19') || (words.has('M6') && !words.has('G18')));
    } finally {
        await file.close();
    }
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
    const language =
        bundle && !bundle.startsWith('-')
            ? await manifestLanguage(absolute(bundle))
            : (await hasMillingHeader(absolute(source)))
              ? 'fanuc_mill'
              : undefined;
    return language ? [...args.slice(0, end), '--lang', language, ...args.slice(end)] : args;
}
