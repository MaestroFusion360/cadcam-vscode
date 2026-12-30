import { existsSync } from 'node:fs';
import { t } from '../core/localization';
import type { Preset } from '../core/model';
import { loadPresets, parsePresets } from './presets';
import { withDatabase, type RecipeSource } from './recipeDatabase';
export { recipeDatabasePath, type RecipeSource } from './recipeDatabase';
export async function loadUserPresets(source: RecipeSource): Promise<Preset[]> {
    return withDatabase(source, false, (database) => {
        if (!database) {
            return source.presetsPath ? loadPresets(source.presetsPath, true) : [];
        }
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
    });
}

export async function readUserPresetDefinition(source: RecipeSource, id: string): Promise<string | undefined> {
    return withDatabase(source, false, (database) => {
        if (!database) {
            if (!source.presetsPath) return undefined;
            return loadPresets(source.presetsPath, true).then((presets) => {
                const preset = presets.find((item) => item.id === id);
                return preset && JSON.stringify(preset, null, 4) + '\n';
            });
        }
        const row = database.prepare('SELECT definition FROM scenarios WHERE id = ?').get(id);
        return row && String(row.definition);
    });
}

export async function saveUserPresetDefinition(source: RecipeSource, id: string, definition: string, replace = false) {
    const [preset] = parsePresets({ version: 1, presets: [JSON.parse(definition.replace(/^\uFEFF/, ''))] }, true);
    if (preset.id !== id) {
        throw new Error(t('The scenario ID cannot be changed.'));
    }
    return withDatabase(source, true, (database) => {
        if (!database) throw Error(t('SQLite is unavailable in this Node.js runtime.'));
        if (replace) {
            const result = database.prepare('UPDATE scenarios SET definition = ? WHERE id = ?').run(definition, id);
            if (!result.changes) {
                throw new Error(t('Preset not found: {0}', id));
            }
        } else {
            database.prepare('INSERT INTO scenarios (id, definition) VALUES (?, ?)').run(id, definition);
        }
    });
}

export async function saveUserPreset(source: RecipeSource, preset: Preset, replace = false) {
    await saveUserPresetDefinition(source, preset.id, JSON.stringify(preset, null, 4) + '\n', replace);
}

export async function removeUserPresets(source: RecipeSource, id?: string) {
    const create = Boolean(source.presetsPath && existsSync(source.presetsPath));
    return withDatabase(source, create, (database) => {
        if (!database) return false;
        return Boolean(
            id === undefined
                ? database.prepare('DELETE FROM scenarios').run().changes
                : database.prepare('DELETE FROM scenarios WHERE id = ?').run(id).changes,
        );
    });
}
