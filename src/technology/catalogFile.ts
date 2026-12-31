import { copyFileSync, existsSync, mkdirSync, constants, linkSync, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { t } from '../core/localization';
import { readRules } from './rules';

export const bundledCatalog = resolve(__dirname, '../../technology/catalog.sqlite3');
const tables = [
    'tech_strategy',
    'tech_feature',
    'tech_materials',
    'tech_term',
    'tech_parameter',
    'tech_check',
    'tech_route',
    'tech_guidance',
    'tech_rates',
    'tech_meta',
];

export function openCatalog(file: string, readOnly = false) {
    const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite') | undefined;
    if (!sqlite) throw Error('Node SQLite unavailable');
    return new sqlite.DatabaseSync(file, { readOnly });
}

export function initializeCatalog(file: string) {
    if (existsSync(file)) return;
    mkdirSync(dirname(file), { recursive: true });
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
        copyFileSync(bundledCatalog, temp, constants.COPYFILE_EXCL);
        try {
            // Publish the completed copy atomically; another process may have won the race.
            linkSync(temp, file);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
    } finally {
        if (existsSync(temp)) unlinkSync(temp);
    }
}

export function requireCatalogSchema(db: DatabaseSync, file: string) {
    const hasVersion = db
        .prepare('PRAGMA table_info(tech_meta)')
        .all()
        .some((column) => column.name === 'version');
    if (!hasVersion || db.prepare('SELECT version FROM tech_meta').get()?.version !== 3)
        throw Error(
            t(
                'Unsupported technology schema: {0}. Rename the file manually and reopen the editor or select a current catalog.',
                file,
            ),
        );
}

export function checkCatalog(file: string) {
    const db = openCatalog(file, true);
    try {
        requireCatalogSchema(db, file);
        for (const table of tables) db.prepare('SELECT * FROM ' + table + ' LIMIT 1').get();
        readRules(db);
        if (
            db.prepare('PRAGMA foreign_key_check').get() ||
            db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok'
        )
            throw Error('Invalid technology database');
    } finally {
        db.close();
    }
}
