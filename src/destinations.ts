import { lstat, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from './localization';
import { App, PathKind } from './model';
import { nativeCommandForArgv } from './nativeCommands';

export interface Destination {
    path: string;
    kind: PathKind;
    sidecar?: boolean;
    jsonReport?: boolean;
}

const active = new Set<string>();

async function exists(filename: string) {
    try {
        await lstat(filename);
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return false;
        }
        throw error;
    }
}

async function canonical(filename: string): Promise<string> {
    if (await exists(filename)) {
        return realpath(filename);
    }
    const parent = path.dirname(filename);
    return parent === filename ? filename : path.join(await canonical(parent), path.basename(filename));
}

function key(filename: string) {
    return process.platform === 'win32' ? filename.toLowerCase() : filename;
}

function within(parent: string, child: string) {
    const relative = path.relative(parent, child);
    return (
        relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
    );
}

// Check both the requested spelling and the actual filesystem target, including
// the nearest existing ancestor of an output that has not been created yet.
export async function assertWithinRoots(roots: readonly string[], filenames: readonly string[]) {
    const allowed = await Promise.all(
        roots.map(async (root) => ({ lexical: path.resolve(root), real: await canonical(root) })),
    );
    for (const filename of filenames) {
        const resolved = path.resolve(filename);
        const actual = await canonical(filename).catch(() => undefined);
        if (
            !actual ||
            !allowed.some(
                ({ lexical, real }) => (within(lexical, resolved) || within(real, resolved)) && within(real, actual),
            )
        ) {
            throw new Error(t('Path is outside the permitted CAD/CAM folders: {0}', filename));
        }
    }
}

// Reserving a batch directory also reserves reports written inside it by the same command.
export function outerDestinations(outputs: Destination[]) {
    return outputs.filter(
        (output) =>
            !outputs.some(
                (parent) =>
                    parent.kind === 'directory' &&
                    path.relative(parent.path, output.path) !== '' &&
                    within(parent.path, output.path),
            ),
    );
}

export async function requireNew(destination: Destination) {
    if (await exists(destination.path)) {
        throw new Error(t('The output already exists. Choose a new path: {0}', destination.path));
    }
}

export async function reserve(
    destinations: Destination[],
    batchSources: string[],
    overwritable: readonly string[] = [],
) {
    const forced = new Set(overwritable.map(key));
    const keys = await Promise.all(
        destinations.map(async (destination) => {
            if (!forced.has(key(destination.path))) {
                await requireNew(destination);
            }
            return {
                path: key(await canonical(destination.path)),
                kind: destination.kind,
            };
        }),
    );
    const folders = await Promise.all(batchSources.map(async (source) => key(await canonical(source))));
    const reserved = new Set(active);
    for (const output of keys) {
        if (
            folders.some(
                (folder) => within(folder, output.path) || (output.kind === 'directory' && within(output.path, folder)),
            )
        ) {
            throw new Error(t('The batch destination must be outside the input tree: {0}', output.path));
        }
        for (const other of reserved) {
            if (within(other, output.path) || within(output.path, other)) {
                throw new Error(t('Output paths overlap: {0} and {1}', output.path, other));
            }
        }
        reserved.add(output.path);
    }
    for (const output of keys) {
        active.add(output.path);
    }
    return () => {
        for (const output of keys) {
            active.delete(output.path);
        }
    };
}

const outputFlags = ['--output', '--output-dir', '--report', '--html'];

export async function cliDestinations(app: App, args: string[], cwd: string) {
    const outputs: Destination[] = [];
    const sourceFolders: string[] = [];
    const cliArgs = args.includes('--') ? args.slice(0, args.indexOf('--')) : args;
    if (cliArgs.length === 0 || cliArgs.includes('--help') || cliArgs.includes('-h')) {
        return { outputs, sourceFolders };
    }
    const batch = args[0] === 'batch' || (app === 'egp' && args[0] === 'batch-export');
    const shortOutput = nativeCommandForArgv(app, args)?.command.arguments.some((argument) =>
        argument.flags?.includes('-o'),
    );
    const outputIndices = new Set<number>();
    let explicitBatchOutput = false;
    for (let index = 0; index < cliArgs.length; index++) {
        const arg = cliArgs[index];
        const [name, attached] =
            arg === '-o' || arg.startsWith('-o=') || (shortOutput && arg.startsWith('-o'))
                ? ['-o', arg.length > 2 ? arg.slice(2).replace(/^=/, '') : undefined]
                : [arg.split('=', 1)[0], arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : undefined];
        if (name !== '-o' && !outputFlags.includes(name)) {
            if (name.startsWith('--') && outputFlags.some((flag) => flag.startsWith(name))) {
                throw new Error(t('Use the full CLI option instead of {0}.', name));
            }
            continue;
        }
        outputIndices.add(index);
        const value = attached ?? cliArgs[++index];
        outputIndices.add(index);
        if (!value || (attached === undefined && value.startsWith('-'))) {
            throw new Error(t('Missing output path for {0}.', name));
        }
        const main = ['-o', '--output', '--output-dir'].includes(name);
        explicitBatchOutput ||= main;
        const destination = path.resolve(cwd, value);
        const kind = (main && batch) || (name === '--html' && batch) ? 'directory' : 'file';
        const jsonReport = name === '--report' || (main && app === 'egp' && ['trace', 'analyze'].includes(args[0]));
        outputs.push({ path: destination, kind, jsonReport });
        if (main && app === 'minicad' && kind === 'file' && path.extname(destination).toLowerCase() === '.dxf') {
            outputs.push({
                path: destination.slice(0, -4) + '.cam.json',
                kind: 'file',
                sidecar: true,
            });
        }
    }
    if (app === 'egp' && args[0] === 'batch' && !explicitBatchOutput) {
        outputs.push({ path: path.join(cwd, 'batch-report'), kind: 'directory' });
    }
    if (app === 'egp' && args[0] === 'batch-export' && !explicitBatchOutput) {
        throw new Error(t('Specify a new batch result directory with -o or --output-dir.'));
    }
    // EGP batch analysis checks whether report extensions overlap the active input scan.
    if (batch && !(app === 'egp' && args[0] === 'batch')) {
        for (const [index, value] of args.entries()) {
            if (index === 0 || outputIndices.has(index) || value.startsWith('-')) {
                continue;
            }
            const filename = path.resolve(cwd, value);
            if ((await stat(filename).catch(() => undefined))?.isDirectory()) {
                sourceFolders.push(filename);
            }
        }
    }
    if (app === 'minicad' && args[0] === 'cam' && args[1] === 'library') {
        const libraryArgs = args.slice(2);
        const databaseFlag = libraryArgs[0]?.startsWith('--database=');
        const offset = databaseFlag ? 1 : libraryArgs[0] === '--database' ? 2 : 0;
        const action = libraryArgs[offset];
        if (action === 'export') {
            const options = libraryArgs.slice(offset + 1);
            const separator = options.indexOf('--');
            const file = separator === -1 ? options.find((arg) => !arg.startsWith('-')) : options[separator + 1];
            if (!file) {
                throw new Error(t('Specify the tool library export file.'));
            }
            outputs.push({ path: path.resolve(cwd, file), kind: 'file' });
        }
    }
    return { outputs, sourceFolders };
}
