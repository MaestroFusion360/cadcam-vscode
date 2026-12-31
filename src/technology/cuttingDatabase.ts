import { existsSync } from 'node:fs';
import { initializeCatalog, openCatalog, requireCatalogSchema } from './catalogFile';
import type { CuttingState, FeedMode, NumericField } from '../../types/protocol/cutting';
import type { DatabaseSync } from 'node:sqlite';
import { record, strings } from '../core/model';
import { readRules, type Machine, type Strategy } from './rules';
import { positive } from './library';

export const fields = [
    'vc',
    'feed',
    'plungePerRev',
    'maxStepdown',
    'maxStepover',
    'maxHelixStep',
    'maxRadialStep',
    'maxDrillDepthMm',
    'minHelixRadiusMm',
    'minAdaptiveDiameterMm',
] as const satisfies readonly NumericField[];
export type CuttingProfile = Partial<Record<(typeof fields)[number], number>> & {
    material: string;
    toolMaterial: string;
    strategy: string;
    source: string;
    vc: number;
    feed: number;
    feedMode: FeedMode;
};
function mode(s: Strategy): CuttingProfile['feedMode'] {
    if (s.kind === 'turn_thread' || s.parameters.cycle === 'G84') return 'pitch';
    return s.machine === 'turning' || s.kind === 'drilling' ? 'per_rev' : 'per_tooth';
}
function name(v: unknown) {
    if (typeof v !== 'string' || !v.trim() || v.length > 512) throw Error('Invalid name or source');
    return v.trim().normalize('NFC');
}
const key = (v: unknown) => name(v).toUpperCase();
const query = `SELECT p.*, w.name material, c.name toolMaterial FROM tech_rates p
 JOIN tech_materials w ON p.work=w.id JOIN tech_materials c ON p.cutter=c.id`;
export class CuttingDataStore {
    constructor(
        readonly file: string,
        private readonly managed = true,
    ) {}
    exportCopy(destination: string) {
        if (existsSync(destination)) throw Error('Choose a new file.');
        const db = openCatalog(this.file, true);
        try {
            requireCatalogSchema(db, this.file);
            db.prepare('VACUUM INTO ?').run(destination);
        } finally {
            db.close();
        }
    }
    catalog() {
        return this.access(readRules);
    }
    private access<T>(run: (db: DatabaseSync) => T, write = false): T {
        if (!/\.(sqlite3?|db)$/i.test(this.file)) throw Error('Choose a separate .sqlite3 database');
        if (this.managed) initializeCatalog(this.file);
        else if (!existsSync(this.file)) throw Error('Missing technology database: ' + this.file);
        // Verify the schema before opening an existing catalog for writes.
        if (write) this.access(() => undefined);
        const db = openCatalog(this.file, !write);
        try {
            db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=500');
            db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
            requireCatalogSchema(db, this.file);
            const result = run(db);
            db.exec('COMMIT');
            return result;
        } finally {
            // Closing the connection rolls back failed transactions.
            db.close();
        }
    }
    /** Keep approval, feed mode and strategy checks on the same SQLite snapshot. */
    selection(material?: string, toolMaterial?: string) {
        return this.access((db) => {
            const rules = readRules(db);
            const profiles = material && toolMaterial ? readProfiles(db, rules, material, toolMaterial) : [];
            return { rules, profiles };
        });
    }
    lookup(material?: string, toolMaterial?: string): CuttingProfile[] {
        if (!material || !toolMaterial) return [];
        return this.selection(material, toolMaterial).profiles;
    }
    state(): CuttingState {
        return this.access((db) => {
            const catalog = readRules(db);
            return {
                file: this.file,
                fields,
                revision: Number(db.prepare('SELECT revision FROM tech_meta').get()?.revision),
                materials: db
                    .prepare('SELECT id,name,kind FROM tech_materials ORDER BY name')
                    .all()
                    .map((row) => ({
                        id: Number(row.id),
                        name: name(row.name),
                        kind: row.kind === 'work' ? ('work' as const) : ('cutter' as const),
                    })),
                rates: db
                    .prepare(query + " ORDER BY p.strategy LIKE 'turn.%',w.name,c.name,p.strategy")
                    .all()
                    .map((row) => {
                        const limits = Object.fromEntries(
                            fields.map((f) => [f, row[f] === null ? null : Number(row[f])]),
                        ) as Record<NumericField, number | null>;
                        return {
                            ...limits,
                            id: Number(row.id),
                            work: Number(row.work),
                            cutter: Number(row.cutter),
                            material: name(row.material),
                            toolMaterial: name(row.toolMaterial),
                            source: name(row.source),
                            strategy: name(row.strategy),
                            approved: Number(row.approved),
                            vc: Number(row.vc),
                            feed: Number(row.feed),
                        };
                    }),
                features: Object.entries(catalog.features).flatMap(([machine, group]) =>
                    group.map((f) => ({ ...f, machine })),
                ),
                strategies: Object.entries(catalog.strategies).map(([id, s]) => ({
                    id,
                    mode: mode(s),
                    machine: s.machine,
                })),
            };
        });
    }
    change(input: unknown) {
        if (!record(input)) throw Error('Invalid request');
        const { action, id } = input;
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0) throw Error('Invalid ID');
        this.access((db) => {
            if (input.revision !== db.prepare('SELECT revision FROM tech_meta').get()?.revision)
                throw Error('Database changed. Reload before editing.');
            db.exec('UPDATE tech_meta SET revision=revision+1');
            switch (action) {
                case 'route':
                    return changeRoute(db, input);
                case 'rule':
                    return changeRule(db, input);
                case 'removeFeature':
                    return removeFeature(db, input);
                case 'removeRate':
                    return removeRate(db, id);
                case 'removeMaterial':
                    return removeMaterial(db, id);
                case 'material':
                    return changeMaterial(db, input, id);
                case 'rate':
                    return changeRate(db, input, id);
                default:
                    throw Error('Unknown action');
            }
        }, true);
    }
}

function readProfiles(
    db: DatabaseSync,
    rules: ReturnType<typeof readRules>,
    material: string,
    toolMaterial: string,
): CuttingProfile[] {
    return db
        .prepare(
            query + " WHERE w.normalized=? AND c.normalized=? AND p.approved=1 AND w.kind='work' AND c.kind='cutter'",
        )
        .all(key(material), key(toolMaterial))
        .flatMap((row) => {
            const strategy = rules.strategies[String(row.strategy)];
            if (!strategy || !Object.hasOwn(rules.strategies, String(row.strategy))) return [];
            const profile: CuttingProfile = {
                material: String(row.material),
                toolMaterial: String(row.toolMaterial),
                source: name(row.source),
                strategy: String(row.strategy),
                feedMode: mode(strategy),
                vc: Number(row.vc),
                feed: Number(row.feed),
            };
            for (const f of fields)
                if (row[f] !== null || f === 'feed' || f === 'vc') {
                    const value = row[f];
                    if (!positive(value)) throw Error('Invalid ' + f);
                    profile[f] = value;
                }
            return [profile];
        });
}

function changeRoute(db: DatabaseSync, input: Record<string, unknown>) {
    const { machine, feature, order, preferredCount } = input;
    const current = Object.entries(readRules(db).features)
        .find(([m]) => m === machine)?.[1]
        .find((f) => f.id === feature);
    if (
        !current ||
        typeof machine !== 'string' ||
        typeof feature !== 'string' ||
        !strings(order) ||
        !positive(preferredCount) ||
        !Number.isInteger(preferredCount) ||
        preferredCount > order.length
    )
        throw Error('Invalid operation order');
    const original = [...current.preferred, ...current.alternatives];
    const sorted = [...order].sort();
    if (original.length !== order.length || original.sort().some((v, i) => v !== sorted[i]))
        throw Error('Invalid strategy list');
    db.prepare("DELETE FROM tech_route WHERE machine=? AND feature=? AND category IN ('preferred','alternatives')").run(
        machine,
        feature,
    );
    const insert = db.prepare('INSERT INTO tech_route VALUES(?,?,?,?)');
    order.forEach((v, i) => insert.run(machine, feature, i < preferredCount ? 'preferred' : 'alternatives', v));
    readRules(db);
}

function changeRule(db: DatabaseSync, input: Record<string, unknown>) {
    const rules = readRules(db);
    const { machine, feature, label, order, preferredCount, notes, original } = input;
    if (typeof machine !== 'string' || !Object.hasOwn(rules.features, machine)) throw Error('Invalid machine');
    const targetMachine = machine as Machine;
    if (typeof feature !== 'string' || !feature.trim() || feature.length > 128) throw Error('Invalid feature ID');
    const featureId = feature.trim();
    if (typeof label !== 'string' || !label.trim() || label.length > 512) throw Error('Invalid feature label');
    if (!strings(order) || !order.length || new Set(order).size !== order.length) throw Error('Invalid operation list');
    if (!positive(preferredCount) || !Number.isInteger(preferredCount) || preferredCount > order.length)
        throw Error('Invalid operation order');
    for (const strategy of order)
        if (rules.strategies[strategy]?.machine !== targetMachine) throw Error('Invalid feature strategy: ' + strategy);
    if (notes !== undefined && !strings(notes)) throw Error('Invalid notes');
    let old: { machine: Machine; feature: string } | undefined;
    if (original !== undefined) {
        if (
            !record(original) ||
            typeof original.machine !== 'string' ||
            typeof original.feature !== 'string' ||
            !Object.hasOwn(rules.features, original.machine)
        )
            throw Error('Invalid original feature');
        const originalMachine = original.machine as Machine;
        if (!rules.features[originalMachine].some((f) => f.id === original.feature)) throw Error('Unknown feature');
        old = { machine: originalMachine, feature: original.feature };
    }
    const same = old && old.machine === targetMachine && old.feature === featureId;
    if (rules.features[targetMachine].some((f) => f.id === featureId) && !same) throw Error('Feature already exists');
    const insertRoute = db.prepare('INSERT INTO tech_route VALUES(?,?,?,?)');
    if (old && !same) {
        db.prepare('DELETE FROM tech_route WHERE machine=? AND feature=?').run(old.machine, old.feature);
        db.prepare('DELETE FROM tech_feature WHERE machine=? AND id=?').run(old.machine, old.feature);
    }
    if (old && same) {
        db.prepare(
            notes === undefined
                ? "DELETE FROM tech_route WHERE machine=? AND feature=? AND category IN ('preferred','alternatives')"
                : "DELETE FROM tech_route WHERE machine=? AND feature=? AND category IN ('preferred','alternatives','notes')",
        ).run(targetMachine, featureId);
        db.prepare('UPDATE tech_feature SET label=? WHERE machine=? AND id=?').run(
            label.trim(),
            targetMachine,
            featureId,
        );
    } else {
        db.prepare('INSERT INTO tech_feature(machine,id,label) VALUES(?,?,?)').run(
            targetMachine,
            featureId,
            label.trim(),
        );
    }
    order.forEach((value, index) =>
        insertRoute.run(targetMachine, featureId, index < preferredCount ? 'preferred' : 'alternatives', value),
    );
    for (const note of notes ?? []) if (note.trim()) insertRoute.run(targetMachine, featureId, 'notes', note);
    readRules(db);
}

function removeFeature(db: DatabaseSync, input: Record<string, unknown>) {
    const { machine, feature } = input;
    const rules = readRules(db);
    if (
        typeof machine !== 'string' ||
        !Object.hasOwn(rules.features, machine) ||
        typeof feature !== 'string' ||
        !rules.features[machine as Machine].some((f) => f.id === feature)
    )
        throw Error('Unknown feature');
    db.prepare('DELETE FROM tech_route WHERE machine=? AND feature=?').run(machine, feature);
    db.prepare('DELETE FROM tech_feature WHERE machine=? AND id=?').run(machine, feature);
    readRules(db);
}

function changeMaterial(db: DatabaseSync, input: Record<string, unknown>, id: number) {
    const { kind } = input;
    if (kind !== 'work' && kind !== 'cutter') throw Error('Unknown action');
    const n = name(input.name);
    if (id) {
        requireRow(
            db.prepare('UPDATE tech_materials SET name=?,normalized=? WHERE id=? AND kind=?').run(n, key(n), id, kind)
                .changes,
        );
    } else db.prepare('INSERT INTO tech_materials(kind,name,normalized) VALUES (?,?,?)').run(kind, n, key(n));
}

function changeRate(db: DatabaseSync, input: Record<string, unknown>, id: number) {
    const { work, cutter, strategy } = input;
    const has = db.prepare('SELECT 1 FROM tech_materials WHERE id=? AND kind=?');
    if (
        !positive(work) ||
        !positive(cutter) ||
        !has.get(work, 'work') ||
        !has.get(cutter, 'cutter') ||
        typeof strategy !== 'string' ||
        !Object.hasOwn(readRules(db).strategies, strategy)
    )
        throw Error('Invalid material or strategy');
    const values = fields.map((f) => {
        const v = input[f];
        if (v === null && f !== 'vc' && f !== 'feed') return null;
        if (!positive(v)) throw Error('Invalid ' + f);
        return v;
    });
    const cols = ['work', 'cutter', 'strategy', 'source', 'approved', ...fields];
    const params = [work, cutter, strategy, name(input.source), input.approved === true ? 1 : 0, ...values];
    if (id)
        requireRow(
            db
                .prepare('UPDATE tech_rates SET ' + cols.map((c) => c + '=?').join(',') + ' WHERE id=?')
                .run(...params, id).changes,
        );
    else
        db.prepare('INSERT INTO tech_rates(' + cols.join(',') + ') VALUES(' + cols.map(() => '?').join(',') + ')').run(
            ...params,
        );
}

function removeRate(db: DatabaseSync, id: number) {
    requireRow(db.prepare('DELETE FROM tech_rates WHERE id=?').run(id).changes);
}

function removeMaterial(db: DatabaseSync, id: number) {
    requireRow(db.prepare('DELETE FROM tech_materials WHERE id=?').run(id).changes);
}

function requireRow(changes: number | bigint) {
    if (!changes) throw Error('Record no longer exists or has a different type.');
}
