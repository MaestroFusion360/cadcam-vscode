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

interface OutputArgument {
    destination: Destination;
    index: number;
    prefix?: string;
    insert?: boolean;
    sidecar?: Destination;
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

function dxfSidecar(filename: string) {
    return filename.slice(0, -4) + '.cam.json';
}

export async function cliDestinations(app: App, args: string[], cwd: string) {
    const outputs: Destination[] = [];
    const sourceFolders: string[] = [];
    const outputArguments: OutputArgument[] = [];
    const separator = args.indexOf('--');
    const cliArgs = separator === -1 ? args : args.slice(0, separator);
    if (cliArgs.length === 0 || cliArgs.includes('--help') || cliArgs.includes('-h')) {
        return { outputs, sourceFolders, outputArguments };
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
        const kind = (main && batch) || (name === '--html' && batch) ? 'directory' : 'file';
        const jsonReport =
            name === '--report' || (main && app === 'egp' && ['trace', 'analyze', 'simulate'].includes(args[0]));
        const destination: Destination = { path: path.resolve(cwd, value), kind, jsonReport };
        const output: OutputArgument = {
            destination,
            index,
            prefix: attached === undefined ? undefined : arg.slice(0, -attached.length),
        };
        outputs.push(destination);
        outputArguments.push(output);
        if (main && app === 'minicad' && kind === 'file' && path.extname(destination.path).toLowerCase() === '.dxf') {
            output.sidecar = {
                path: dxfSidecar(destination.path),
                kind: 'file',
                sidecar: true,
            };
            outputs.push(output.sidecar);
        }
    }
    if (app === 'egp' && args[0] === 'batch' && !explicitBatchOutput) {
        const destination: Destination = { path: path.join(cwd, 'batch-report'), kind: 'directory' };
        outputs.push(destination);
        outputArguments.push({ destination, index: cliArgs.length, prefix: '--output-dir=', insert: true });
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
            const start = 3 + offset;
            const options = args.slice(start);
            const match = nativeCommandForArgv(app, args);
            const flags = match?.command.arguments.filter((argument) => argument.flags && !argument.beforeSubcommand);
            const positions: number[] = [];
            let literal = false;
            for (let index = 0; index < options.length; index++) {
                const arg = options[index];
                if (!literal && arg === '--') {
                    literal = true;
                    continue;
                }
                if (!literal && arg.startsWith('-')) {
                    const flag = flags?.find((item) => item.flags?.includes(arg.split('=', 1)[0]));
                    if (!flag || flag.type !== 'boolean' || arg.includes('=')) {
                        throw new Error(t('Cannot check paths for native argument: {0}', arg));
                    }
                } else positions.push(index);
            }
            if (positions.length !== 1) throw new Error(t('Specify the tool library export file.'));
            const [index] = positions;
            const file = options[index];
            if (!file) {
                throw new Error(t('Specify the tool library export file.'));
            }
            const destination: Destination = { path: path.resolve(cwd, file), kind: 'file' };
            outputs.push(destination);
            outputArguments.push({ destination, index: start + index });
        }
    }
    return { outputs, sourceFolders, outputArguments };
}

export async function repeatCliOutputs(
    app: App,
    args: string[],
    cwd: string,
    select: (destination: Destination, suggested: string) => Promise<string | undefined>,
) {
    const { outputArguments } = await cliDestinations(app, args, cwd);
    if (!outputArguments.length) {
        return args;
    }
    const next = args.slice();
    for (const { destination, sidecar, index, prefix = '', insert } of outputArguments) {
        const extension = destination.kind === 'file' ? path.extname(destination.path) : '';
        const stem = destination.path.slice(0, destination.path.length - extension.length);
        let suggested = destination.path;
        for (
            let suffix = 2;
            (await exists(suggested)) || (sidecar && (await exists(dxfSidecar(suggested))));
            suffix++
        ) {
            suggested = `${stem}-${suffix}${extension}`;
        }
        const selected = await select(destination, suggested);
        if (selected === undefined) {
            return undefined;
        }
        const argument = prefix + path.resolve(cwd, selected);
        if (insert) {
            next.splice(index, 0, argument);
        } else {
            next[index] = argument;
        }
    }
    const separator = next.indexOf('--');
    return next.filter((arg, index) => arg !== '--overwrite' || (separator !== -1 && index > separator));
}
