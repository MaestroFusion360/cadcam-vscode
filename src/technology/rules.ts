import type { DatabaseSync } from 'node:sqlite';
import { record, strings } from '../core/model';
import { Check, evaluateFeature, parseChecks, parseFacts } from './conditions';

export type Machine = 'milling' | 'turning' | 'cutting';
export type ToolKind = Exclude<Machine, 'cutting'>;
export type Strategy = {
    machine: Machine;
    kind: string;
    toolTypes: string[];
    parameters: Record<string, unknown>;
    conditions: string[];
    requires?: string[];
    forbids?: string[];
    size?: 'exactDiameter' | 'smallerDiameter' | 'minorDiameter' | 'width' | 'grooveWidth';
    application?: 'od' | 'id' | 'face';
    reach?: 'depth';
    checks?: Check[];
    rank?: 'largestDiameter' | 'smallestDiameter' | 'largestReach' | 'libraryKey';
};
export type Feature = { id: string; label: string; preferred: string[]; alternatives: string[]; notes: string[] };
export type Rules = {
    version: 1;
    strategies: Record<string, Strategy>;
    features: Record<Machine, Feature[]>;
    guidance: string[];
};
export const machines = ['milling', 'turning', 'cutting'] as const;
export const nativeKinds = [
    'contour',
    'pocket',
    'adaptive',
    'engrave',
    'cutting',
    'drilling',
    'face',
    'bore',
    'threadmill',
    'turn_face',
    'turn_rough',
    'turn_finish',
    'turn_groove',
    'turn_bore',
    'turn_thread',
    'turn_drilling',
    'auto_holes',
] as const;
export const isMachine = (value: unknown): value is Machine => machines.some((machine) => machine === value);
export const isToolKind = (value: unknown): value is ToolKind => value === 'milling' || value === 'turning';

export function parseRules(value: unknown): Rules {
    if (
        !record(value) ||
        value.version !== 1 ||
        !record(value.strategies) ||
        !record(value.features) ||
        !strings(value.guidance)
    )
        throw Error('Invalid machining rules catalog.');
    for (const [id, strategy] of Object.entries(value.strategies)) {
        if (
            !/^[\w.]+$/.test(id) ||
            !record(strategy) ||
            !isMachine(strategy.machine) ||
            !nativeKinds.some((kind) => strategy.kind === kind) ||
            !strings(strategy.toolTypes) ||
            !record(strategy.parameters) ||
            !strings(strategy.conditions) ||
            (strategy.requires !== undefined && !strings(strategy.requires)) ||
            (strategy.forbids !== undefined && !strings(strategy.forbids)) ||
            (strategy.size !== undefined &&
                !['exactDiameter', 'smallerDiameter', 'minorDiameter', 'width', 'grooveWidth'].includes(
                    String(strategy.size),
                )) ||
            (strategy.application !== undefined && !['od', 'id', 'face'].includes(String(strategy.application))) ||
            (strategy.reach !== undefined && strategy.reach !== 'depth')
        )
            throw Error('Invalid strategy: ' + id);
        if (
            strings(strategy.requires) &&
            strings(strategy.forbids) &&
            strategy.requires.some((fact) => (strategy.forbids as string[]).includes(fact))
        )
            throw Error('Contradictory prerequisites: ' + id);
        if (strategy.checks !== undefined) parseChecks(strategy.checks);
        if (
            strategy.rank !== undefined &&
            !['largestDiameter', 'smallestDiameter', 'largestReach', 'libraryKey'].includes(String(strategy.rank))
        )
            throw Error('Invalid strategy rank: ' + id);
        if (
            (strategy.machine === 'turning') !== String(strategy.kind).startsWith('turn_') ||
            (strategy.machine === 'cutting') !== (strategy.kind === 'cutting')
        )
            throw Error('Strategy machine does not match native operation: ' + id);
    }
    const ids = value.strategies;
    for (const machine of machines) {
        const features = value.features[machine];
        if (!Array.isArray(features)) throw Error('Missing feature class: ' + machine);
        const seen = new Set<string>();
        for (const feature of features) {
            if (
                !record(feature) ||
                typeof feature.id !== 'string' ||
                seen.has(feature.id) ||
                typeof feature.label !== 'string' ||
                !strings(feature.preferred) ||
                !strings(feature.alternatives) ||
                !strings(feature.notes) ||
                !feature.preferred.length
            )
                throw Error('Invalid machining feature.');
            seen.add(feature.id);
            for (const id of [...feature.preferred, ...feature.alternatives]) {
                if (!Object.hasOwn(ids, id) || !record(ids[id]) || ids[id].machine !== machine)
                    throw Error('Invalid feature strategy: ' + id);
            }
        }
    }
    return value as unknown as Rules;
}

const strategyFields = [
    'machine',
    'kind',
    'toolTypes',
    'parameters',
    'conditions',
    'requires',
    'forbids',
    'size',
    'application',
    'reach',
    'checks',
    'rank',
];
const featureFields = ['id', 'label', 'preferred', 'alternatives', 'notes'];

function checkFields(value: Record<string, unknown>, fields: readonly string[], label: string) {
    for (const key of Object.keys(value)) {
        if (!fields.includes(key)) throw Error('Unknown field in ' + label + ': ' + key);
    }
}

// Merge a versioned overlay by stable IDs; arrays replace, except global guidance which is additive.
// Always validate the combined catalog, including references between newly added records.
export function mergeRules(base: Rules, overlay: unknown): Rules {
    if (!record(overlay) || overlay.version !== 1) throw Error('Invalid machining rules overlay (version 1 required).');
    checkFields(overlay, ['version', 'strategies', 'features', 'guidance'], 'machining rules overlay');
    const strategies = new Map<string, unknown>(Object.entries(base.strategies));
    if (overlay.strategies !== undefined) {
        if (!record(overlay.strategies)) throw Error('Invalid strategy overrides.');
        for (const [id, patch] of Object.entries(overlay.strategies)) {
            if (!/^[\w.]+$/.test(id) || !record(patch)) throw Error('Invalid strategy override: ' + id);
            checkFields(patch, strategyFields, 'strategy ' + id);
            const original = strategies.get(id);
            if (
                record(original) &&
                ((patch.machine !== undefined && patch.machine !== original.machine) ||
                    (patch.kind !== undefined && patch.kind !== original.kind))
            )
                throw Error('Use a new strategy ID when changing machine or native operation: ' + id);
            strategies.set(id, { ...(record(original) ? original : {}), ...patch });
        }
    }
    const features = { ...base.features };
    if (overlay.features !== undefined) {
        if (!record(overlay.features)) throw Error('Invalid feature overrides.');
        checkFields(overlay.features, machines, 'feature classes');
        for (const machine of machines) {
            const patches = overlay.features[machine];
            if (patches === undefined) continue;
            if (!Array.isArray(patches)) throw Error('Invalid feature overrides: ' + machine);
            const merged = new Map<string, unknown>(base.features[machine].map((feature) => [feature.id, feature]));
            const seen = new Set<string>();
            for (const patch of patches) {
                if (!record(patch) || typeof patch.id !== 'string' || !/^[\w.]+$/.test(patch.id) || seen.has(patch.id))
                    throw Error('Missing, invalid or duplicate feature override ID: ' + machine);
                checkFields(patch, featureFields, 'feature ' + patch.id);
                seen.add(patch.id);
                const original = merged.get(patch.id);
                merged.set(patch.id, { ...(record(original) ? original : {}), ...patch });
            }
            // parseRules below validates every merged feature.
            features[machine] = [...merged.values()] as Feature[];
        }
    }
    if (overlay.guidance !== undefined && !strings(overlay.guidance)) throw Error('Invalid guidance additions.');
    return parseRules({
        version: 1,
        strategies: Object.fromEntries(strategies),
        features,
        guidance: [...new Set([...base.guidance, ...(strings(overlay.guidance) ? overlay.guidance : [])])],
    });
}

export function readRules(db: DatabaseSync): Rules {
    const rows = (table: string) => db.prepare('SELECT * FROM tech_' + table + ' ORDER BY rowid').all();
    // Group once, preserving SQLite row order within each strategy and route.
    type Row = ReturnType<typeof rows>[number];
    function index(table: string, key: (row: Row) => string) {
        const groups = new Map<string, Row[]>();
        for (const row of rows(table)) {
            const id = key(row);
            const group = groups.get(id);
            if (group) group.push(row);
            else groups.set(id, [row]);
        }
        return (id: string) => groups.get(id) ?? [];
    }
    const byStrategy = (row: Row) => String(row.strategy);
    const terms = index('term', byStrategy);
    const params = index('parameter', byStrategy);
    const checks = index('check', byStrategy);
    const routes = index('route', (row) => JSON.stringify([row.machine, row.feature]));
    const strategies = Object.fromEntries(
        rows('strategy').map((row) => {
            const list = (category: string) =>
                terms(String(row.id))
                    .filter((t) => t.category === category)
                    .map((t) => t.value);
            const { id, ...attributes } = row;
            const conditions = checks(String(id)).map((c) => ({
                id: c.id,
                left: { field: c.lhs },
                op: c.op,
                right: { field: c.rhs },
                reason: c.reason,
                source: c.source,
            }));
            return [
                String(id),
                {
                    ...Object.fromEntries(Object.entries(attributes).filter(([, v]) => v !== null)),
                    parameters: Object.fromEntries(
                        params(String(id)).map((p) => [String(p.name), p.kind === 'bool' ? Boolean(p.value) : p.value]),
                    ),
                    toolTypes: list('toolTypes'),
                    conditions: list('conditions'),
                    ...(list('requires').length ? { requires: list('requires') } : {}),
                    ...(list('forbids').length ? { forbids: list('forbids') } : {}),
                    ...(conditions.length ? { checks: conditions } : {}),
                },
            ];
        }),
    );
    const features = rows('feature');
    return parseRules({
        version: 1,
        strategies,
        guidance: rows('guidance').map((g) => g.value),
        features: Object.fromEntries(
            machines.map((machine) => [
                machine,
                features
                    .filter((f) => f.machine === machine)
                    .map((f) => {
                        const list = (category: string) =>
                            routes(JSON.stringify([machine, f.id]))
                                .filter((r) => r.category === category)
                                .map((r) => r.value);
                        return {
                            id: f.id,
                            label: f.label,
                            preferred: list('preferred'),
                            alternatives: list('alternatives'),
                            notes: list('notes'),
                        };
                    }),
            ]),
        ),
    });
}

export function featureFor(rules: Rules, machine: Machine, feature: string) {
    const found = rules.features[machine].find(({ id }) => id === feature);
    if (!found) throw Error('Unknown feature. Query machining rules for the machine first.');
    return found;
}

export function describeRules(rules: Rules, input: unknown) {
    if (
        !record(input) ||
        (input.machine !== undefined && !isMachine(input.machine)) ||
        (input.feature !== undefined && (typeof input.feature !== 'string' || !isMachine(input.machine)))
    )
        throw Error('Supply machine and optionally a feature ID.');
    if (!input.machine) return { version: rules.version, machines, guidance: rules.guidance };
    const machine = input.machine as Machine;
    if (!input.feature)
        return {
            machine,
            features: rules.features[machine].map(({ id, label }) => ({ id, label })),
            guidance: rules.guidance,
        };
    const feature = featureFor(rules, machine, String(input.feature));
    const facts = parseFacts(input);
    const describe = (id: string) => {
        const strategy = rules.strategies[id];
        return {
            id,
            ...strategy,
            applicability: evaluateFeature(strategy.requires, strategy.checks, facts, strategy.forbids),
        };
    };
    return {
        machine,
        feature: feature.id,
        label: feature.label,
        preferred: feature.preferred.map(describe),
        alternatives: feature.alternatives.map(describe),
        notes: feature.notes,
        guidance: rules.guidance,
    };
}

export function applicableStrategy(rules: Rules, machine: Machine, featureId: string, strategyId: string) {
    const feature = featureFor(rules, machine, featureId);
    if (![...feature.preferred, ...feature.alternatives].includes(strategyId))
        throw Error('Strategy is not allowed for this feature: ' + strategyId);
    return rules.strategies[strategyId];
}
