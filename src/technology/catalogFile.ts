import { copyFileSync, existsSync, mkdirSync, constants, unlinkSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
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

// Copy data only. Project scenarios and any custom SQL objects stay in the original file.
function restoreTables(target: DatabaseSync, source: DatabaseSync) {
    target.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    for (const table of [...tables].reverse()) target.exec('DELETE FROM ' + table);
    for (const table of tables) {
        const columns = target
            .prepare('PRAGMA table_info(' + table + ')')
            .all()
            .map((row) => String(row.name));
        const add = target.prepare('INSERT INTO ' + table + ' VALUES(' + columns.map(() => '?').join(',') + ')');
        for (const row of source.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').iterate())
            add.run(...columns.map((column) => row[column]));
    }
    target.exec('UPDATE tech_meta SET version=3');
    readRules(target);
    if (target.prepare('PRAGMA foreign_key_check').get()) throw Error('Invalid catalog references');
    target.exec('COMMIT');
}

export function initializeCatalog(file: string, legacyFiles: string[] = []) {
    if (existsSync(file)) return;
    mkdirSync(dirname(file), { recursive: true });
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
        copyFileSync(bundledCatalog, temp, constants.COPYFILE_EXCL);
        for (const legacy of legacyFiles) {
            if (!existsSync(legacy)) continue;
            const source = openCatalog(legacy, true);
            try {
                source.exec('BEGIN');
                if (!source.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tech_meta'").get())
                    continue;
                const version = Number(source.prepare('SELECT version FROM tech_meta').get()?.version);
                if (![1, 2, 3].includes(version)) throw Error('Unsupported technology schema in ' + legacy);
                const target = openCatalog(temp);
                try {
                    restoreTables(target, source);
                } finally {
                    target.close();
                }
                break;
            } finally {
                source.close();
            }
        }
        try {
            copyFileSync(temp, file, constants.COPYFILE_EXCL);
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
    } finally {
        if (existsSync(temp)) unlinkSync(temp);
    }
}

export function checkCatalog(file: string) {
    const db = openCatalog(file, true);
    try {
        if (db.prepare('SELECT version FROM tech_meta').get()?.version !== 3)
            throw Error('Unsupported technology schema');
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
