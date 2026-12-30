import { record, strings } from '../core/model';

// Deliberately finite operand vocabulary: no JS evaluation, paths, or arbitrary CLI arguments.
export const numericKeys = [
    'diameterMm',
    'minorDiameterMm',
    'widthMm',
    'depthMm',
    'pitchMm',
    'chamferAngleDeg',
    'cuttingDiameterMm',
    'maxRpm',
    'maxFeedMmMin',
] as const;
export type NumericKey = (typeof numericKeys)[number];
export type Facts = Partial<Record<NumericKey, number>> & { confirmed: string[]; denied: string[] };

const toolFields = [
    'diameter',
    'flute_length',
    'length',
    'shank_diameter',
    'tip_angle',
    'tip_diameter',
    'tool_angle',
] as const;
const profileFields = [
    'maxDrillDepthMm',
    'maxStepdown',
    'maxStepover',
    'maxHelixStep',
    'maxRadialStep',
    'minHelixRadiusMm',
    'minAdaptiveDiameterMm',
] as const;
const fields = [
    ...numericKeys.map((key) => 'feature.' + key),
    ...toolFields.map((key) => 'tool.' + key),
    ...profileFields.map((key) => 'profile.' + key),
    'geometry.helixRoomMm',
];
const operators = ['lt', 'lte', 'eq', 'gte', 'gt'] as const;
type Operand = number | { field: string; factor?: number };
export type Check = {
    id: string;
    left: Operand;
    op: (typeof operators)[number];
    right: Operand;
    reason: string;
    source: string;
};
export type Decision = {
    id: string;
    status: 'passed' | 'rejected' | 'needs_input' | 'deferred';
    reason: string;
    source?: string;
    missing?: string[];
    left?: number;
    right?: number;
};

function positive(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
function operand(value: unknown): value is Operand {
    return (
        (typeof value === 'number' && Number.isFinite(value) && value >= 0) ||
        (record(value) &&
            typeof value.field === 'string' &&
            fields.includes(value.field) &&
            (value.factor === undefined || positive(value.factor)) &&
            Object.keys(value).every((key) => ['field', 'factor'].includes(key)))
    );
}
export function parseChecks(value: unknown): Check[] {
    if (!Array.isArray(value) || value.length > 100) throw Error('Expected up to 100 technology checks.');
    const ids = new Set<string>();
    for (const check of value) {
        if (
            !record(check) ||
            typeof check.id !== 'string' ||
            !/^[\w.]+$/.test(check.id) ||
            ids.has(check.id) ||
            !operand(check.left) ||
            !operand(check.right) ||
            !operators.some((op) => check.op === op) ||
            typeof check.reason !== 'string' ||
            !check.reason.trim() ||
            typeof check.source !== 'string' ||
            !check.source.trim() ||
            Object.keys(check).some((key) => !['id', 'left', 'op', 'right', 'reason', 'source'].includes(key))
        )
            throw Error('Invalid or duplicate technology check: ' + (record(check) ? String(check.id) : ''));
        ids.add(check.id);
    }
    return value as Check[];
}

export function parseFacts(value: Record<string, unknown>): Facts {
    const facts: Facts = { confirmed: [], denied: [] };
    for (const key of numericKeys) {
        if (value[key] !== undefined) {
            if (!positive(value[key])) throw Error('Expected positive ' + key);
            facts[key] = value[key];
        }
    }
    for (const key of ['confirmed', 'denied'] as const) {
        if (value[key] !== undefined) {
            if (!strings(value[key]) || value[key].some((fact) => !fact.trim()))
                throw Error('Invalid ' + key + ' conditions.');
            facts[key] = [...new Set(value[key])];
        }
    }
    if (facts.confirmed.some((fact) => facts.denied.includes(fact)))
        throw Error('A condition cannot be both confirmed and denied.');
    return facts;
}

type CheckContext = { facts: Facts; tool?: Record<string, unknown>; profile?: Record<string, unknown> };
export function evaluateChecks(checks: Check[] = [], context: CheckContext, discovery = false): Decision[] {
    const lookup = (field: string): number | undefined => {
        if (field === 'geometry.helixRoomMm') {
            const diameter = context.facts.diameterMm,
                tool = context.tool?.diameter;
            return positive(diameter) && positive(tool) ? (diameter - tool) / 2 : undefined;
        }
        const [group, key] = field.split('.');
        const value =
            group === 'feature'
                ? context.facts[key as NumericKey]
                : group === 'tool'
                  ? context.tool?.[key]
                  : context.profile?.[key];
        return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
    };
    return checks.map((check) => {
        const { id, reason, source } = check;
        const refs = [check.left, check.right].flatMap((v) => (typeof v === 'number' ? [] : [v.field]));
        if (discovery && refs.some((field) => !field.startsWith('feature.')))
            return { id, reason, source, status: 'deferred' };
        const missing = [...new Set(refs.filter((field) => lookup(field) === undefined))];
        if (missing.length) return { id, reason, source, status: 'needs_input', missing };
        const read = (v: Operand) => (typeof v === 'number' ? v : lookup(v.field)! * (v.factor ?? 1));
        const left = read(check.left),
            right = read(check.right);
        if (!Number.isFinite(left) || !Number.isFinite(right)) throw Error('Non-finite technology check: ' + id);
        // Absolute epsilon is for numerical equality only, not a machining tolerance.
        const difference = left - right;
        const passed =
            check.op === 'lt'
                ? difference < -1e-8
                : check.op === 'lte'
                  ? difference <= 1e-8
                  : check.op === 'eq'
                    ? Math.abs(difference) <= 1e-8
                    : check.op === 'gte'
                      ? difference >= -1e-8
                      : difference > 1e-8;
        return { id, reason, source, status: passed ? 'passed' : 'rejected', left, right };
    });
}

export function evaluateFeature(requires: string[] = [], checks: Check[] = [], facts: Facts, forbids: string[] = []) {
    const decisions: Decision[] = requires.map((fact) => ({
        id: 'fact.' + fact,
        reason: 'Confirmed prerequisite: ' + fact,
        status: facts.denied.includes(fact) ? 'rejected' : facts.confirmed.includes(fact) ? 'passed' : 'needs_input',
        ...(!facts.confirmed.includes(fact) && !facts.denied.includes(fact) ? { missing: ['confirmed:' + fact] } : {}),
    }));
    decisions.push(
        ...forbids.map((fact): Decision => ({
            id: 'fact.not.' + fact,
            reason: 'Must be explicitly false: ' + fact,
            status: facts.confirmed.includes(fact)
                ? 'rejected'
                : facts.denied.includes(fact)
                  ? 'passed'
                  : 'needs_input',
            ...(!facts.confirmed.includes(fact) && !facts.denied.includes(fact) ? { missing: ['denied:' + fact] } : {}),
        })),
    );
    decisions.push(...evaluateChecks(checks, { facts }, true));
    return {
        status: decisions.some((d) => d.status === 'rejected')
            ? 'not_applicable'
            : decisions.some((d) => d.status === 'needs_input')
              ? 'needs_input'
              : 'eligible_for_tool_check',
        decisions,
    };
}
