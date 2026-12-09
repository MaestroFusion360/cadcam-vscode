import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { t } from './localization';
import type { Preset, Settings } from './model';
import { loadPresets, parsePresets } from './presets';

export type RecipeSource = Pick<Settings, 'workspaceFolder' | 'presetsPath'>;

export function recipeDatabasePath(source: RecipeSource) {
    return path.join(source.workspaceFolder, '.cadcam', 'scenarios.sqlite3');
}

async function openDatabase(source: RecipeSource, create: boolean) {
    const filename = recipeDatabasePath(source);
    if (!create && !existsSync(filename)) {
        return undefined;
    }
    const sqlite = process.getBuiltinModule?.('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (!sqlite) {
        throw new Error(t('SQLite is unavailable in this VS Code extension host.'));
    }
    if (create) {
        await mkdir(path.dirname(filename), { recursive: true });
    }
    const database = new sqlite.DatabaseSync(filename);
    try {
        database.exec(`
            PRAGMA busy_timeout = 2000;
            CREATE TABLE IF NOT EXISTS scenarios (id TEXT PRIMARY KEY, definition TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS imported_files (path TEXT PRIMARY KEY);
        `);
        if (source.presetsPath && existsSync(source.presetsPath)) {
            try {
                await importPresets(database, source.presetsPath);
            } catch (error) {
                if (create) throw error;
                console.warn(`CAD/CAM: scenario migration failed for ${source.presetsPath}`, error);
            }
        }
        return database;
    } catch (error) {
        database.close();
        throw error;
    }
}

async function importPresets(database: DatabaseSync, filename: string) {
    const imported = database.prepare('SELECT 1 FROM imported_files WHERE path = ?');
    if (imported.get(filename)) {
        return;
    }
    const presets = await loadPresets(filename);
    database.exec('BEGIN IMMEDIATE');
    try {
        if (!imported.get(filename)) {
            const insert = database.prepare('INSERT OR IGNORE INTO scenarios (id, definition) VALUES (?, ?)');
            for (const preset of presets) {
                insert.run(preset.id, JSON.stringify(preset, null, 4) + '\n');
            }
            database.prepare('INSERT INTO imported_files (path) VALUES (?)').run(filename);
        }
        database.exec('COMMIT');
    } catch (error) {
        database.exec('ROLLBACK');
        throw error;
    }
}

export async function loadUserPresets(source: RecipeSource): Promise<Preset[]> {
    const database = await openDatabase(source, false);
    if (!database) {
        return source.presetsPath ? loadPresets(source.presetsPath, true) : [];
    }
    try {
        const rows = database.prepare('SELECT id, definition FROM scenarios ORDER BY rowid').all();
        const presets: Preset[] = [];
        for (const row of rows) {
            try {
                const [preset] = parsePresets(
                    { version: 1, presets: [JSON.parse(String(row.definition).replace(/^\uFEFF/, ''))] },
                    true,
                );
                if (preset.id !== row.id) throw new Error('Scenario ID mismatch');
                presets.push(preset);
            } catch (error) {
                console.warn(`CAD/CAM: invalid stored scenario ${row.id}`, error);
            }
        }
        return presets;
    } finally {
        database.close();
    }
}

export async function readUserPresetDefinition(source: RecipeSource, id: string): Promise<string | undefined> {
    const database = await openDatabase(source, false);
    if (!database) {
        const preset = (await loadUserPresets(source)).find((item) => item.id === id);
        return preset && JSON.stringify(preset, null, 4) + '\n';
    }
    try {
        const row = database.prepare('SELECT definition FROM scenarios WHERE id = ?').get(id);
        return row && String(row.definition);
    } finally {
        database.close();
    }
}

export async function saveUserPresetDefinition(source: RecipeSource, id: string, definition: string, replace = false) {
    const [preset] = parsePresets({ version: 1, presets: [JSON.parse(definition.replace(/^\uFEFF/, ''))] }, true);
    if (preset.id !== id) {
        throw new Error(t('The scenario ID cannot be changed.'));
    }
    const database = (await openDatabase(source, true))!;
    try {
        if (replace) {
            const result = database.prepare('UPDATE scenarios SET definition = ? WHERE id = ?').run(definition, id);
            if (!result.changes) {
                throw new Error(t('Preset not found: {0}', id));
            }
        } else {
            database.prepare('INSERT INTO scenarios (id, definition) VALUES (?, ?)').run(id, definition);
        }
    } finally {
        database.close();
    }
}

export async function saveUserPreset(source: RecipeSource, preset: Preset, replace = false) {
    await saveUserPresetDefinition(source, preset.id, JSON.stringify(preset, null, 4) + '\n', replace);
}

export async function removeUserPresets(source: RecipeSource, id?: string) {
    const create = Boolean(source.presetsPath && existsSync(source.presetsPath));
    const database = await openDatabase(source, create);
    if (!database) return false;
    try {
        return Boolean(
            id === undefined
                ? database.prepare('DELETE FROM scenarios').run().changes
                : database.prepare('DELETE FROM scenarios WHERE id = ?').run(id).changes,
        );
    } finally {
        database.close();
    }
}
