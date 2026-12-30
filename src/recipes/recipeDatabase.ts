import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { importPresets } from './recipeMigration';
import { t } from '../core/localization';
import type { Settings } from '../core/model';

export type RecipeSource = Pick<Settings, 'workspaceFolder' | 'presetsPath'>;

export function recipeDatabasePath(source: RecipeSource) {
    return path.join(source.workspaceFolder, '.cadcam', 'scenarios.sqlite3');
}

async function openDatabase(source: RecipeSource, create: boolean) {
    const filename = recipeDatabasePath(source);
    const existed = existsSync(filename);
    if (!create && !existed) {
        return undefined;
    }
    const sqlite = process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (!sqlite) {
        throw new Error(t('SQLite is unavailable in this Node.js runtime.'));
    }
    if (create) {
        await mkdir(path.dirname(filename), { recursive: true });
    }
    const database = new sqlite.DatabaseSync(filename);
    try {
        database.exec(`
            PRAGMA busy_timeout = 0;
            CREATE TABLE IF NOT EXISTS scenarios (id TEXT PRIMARY KEY, definition TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS imported_files (path TEXT PRIMARY KEY);
        `);
        if (source.presetsPath && existsSync(source.presetsPath)) {
            try {
                await importPresets(database, source.presetsPath);
            } catch (error) {
                if ((!existed && create) || isBusy(error)) throw error;
                console.warn(`CAD/CAM: scenario migration failed for ${source.presetsPath}`, error);
            }
        }
        return database;
    } catch (error) {
        database.close();
        throw error;
    }
}

// SQLITE_BUSY includes extended result codes. Yield to VS Code between attempts.
function isBusy(error: unknown) {
    return (
        error instanceof Error && 'errcode' in error && typeof error.errcode === 'number' && (error.errcode & 255) === 5
    );
}
export async function withDatabase<T>(
    source: RecipeSource,
    create: boolean,
    operation: (db: DatabaseSync | undefined) => T,
): Promise<T> {
    const deadline = Date.now() + 2000;
    for (;;) {
        let db: DatabaseSync | undefined;
        try {
            db = await openDatabase(source, create);
            return await operation(db);
        } catch (error) {
            if (!isBusy(error) || Date.now() >= deadline) throw error;
        } finally {
            db?.close();
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
    }
}
