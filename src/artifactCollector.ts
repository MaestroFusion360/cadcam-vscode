import { readdir, stat } from 'node:fs/promises';
import * as path from 'node:path';
import type { Destination } from './destinations';

export const pathKey = (filename: string) => {
    const absolute = path.resolve(filename);
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute;
};

export function uniquePaths(files: readonly string[]) {
    return [...new Map(files.map((file) => [pathKey(file), file])).values()];
}

export async function resultStat(filename: string) {
    return stat(filename).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    });
}

async function revision(filename: string) {
    const info = await stat(filename, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
    });
    return info?.isFile() ? [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':') : undefined;
}

async function contents(output: Destination) {
    const info = await resultStat(output.path);
    if (info?.isFile()) return [output.path];
    if (!info?.isDirectory()) return [];
    const entries = await readdir(output.path, { withFileTypes: true, recursive: true });
    return entries
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
        .sort();
}

// Snapshot all files, including descendants, before starting the CLI. A directory
// itself is an artifact only when at least one of its files was produced.
export class ArtifactCollector {
    private readonly previous = new Map<string, string>();

    async snapshot(outputs: readonly Destination[]) {
        for (const output of outputs) {
            for (const file of await contents(output)) {
                const value = await revision(file);
                if (value !== undefined) this.previous.set(pathKey(file), value);
            }
        }
    }

    async collect(output: Destination) {
        const changed: string[] = [];
        for (const file of await contents(output)) {
            const value = await revision(file);
            if (value !== undefined && value !== this.previous.get(pathKey(file))) changed.push(file);
        }
        return output.kind === 'directory' && changed.length ? [output.path, ...changed] : changed;
    }
}
