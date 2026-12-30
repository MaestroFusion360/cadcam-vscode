import type { DatabaseSync } from 'node:sqlite';
import { loadPresets } from './presets';
export async function importPresets(database: DatabaseSync, filename: string) {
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
