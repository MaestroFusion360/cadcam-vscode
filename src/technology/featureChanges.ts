import type { DatabaseSync } from 'node:sqlite';
import { record, strings } from '../core/model';
import { readRules, type Machine } from './rules';
import { positive } from './library';

function insertStrategies(db: DatabaseSync, machine: string, feature: string, order: string[], preferredCount: number) {
    const insert = db.prepare('INSERT INTO tech_route VALUES(?,?,?,?)');
    order.forEach((value, index) =>
        insert.run(machine, feature, index < preferredCount ? 'preferred' : 'alternatives', value),
    );
    return insert;
}

export function changeRoute(db: DatabaseSync, input: Record<string, unknown>) {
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
    insertStrategies(db, machine, feature, order, preferredCount);
    readRules(db);
}

export function changeRule(db: DatabaseSync, input: Record<string, unknown>) {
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
    const insertRoute = insertStrategies(db, targetMachine, featureId, order, preferredCount);
    for (const note of notes ?? []) if (note.trim()) insertRoute.run(targetMachine, featureId, 'notes', note);
    readRules(db);
}

export function removeFeature(db: DatabaseSync, input: Record<string, unknown>) {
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
