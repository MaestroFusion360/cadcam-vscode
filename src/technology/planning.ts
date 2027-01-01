import { coverage } from './modelInspection';
import { record, strings } from '../core/model';
import { featureFor, isMachine, type Rules } from './rules';
import { describeRules } from './rules';

function phase(machine: string, feature: string) {
    if (machine === 'cutting') return feature === 'outside_profile' ? 2 : 1;
    if (['face', 'planar_face'].includes(feature)) return 0;
    if (machine === 'turning') {
        if (feature.includes('thread') && !feature.includes('relief')) return 5;
        if (feature.includes('axial_hole')) return 2;
        if (feature.includes('groove') || feature === 'thread_relief') return 4;
        return feature.startsWith('external') ? 1 : 3;
    }
    if (feature === 'outside_profile' || feature === 'external_cylinder') return 1;
    if (feature.includes('thread')) return 6;
    if (['countersink', 'counterbore'].includes(feature)) return 5;
    if (['round_hole', 'through_hole', 'blind_hole', 'stepped_hole'].includes(feature)) return 4;
    return 2;
}

// One setup per request. A route is an ordered list of alternatives for a feature,
// not a request to execute every compatible strategy.
export function planOperations(rules: Rules, input: Record<string, unknown>) {
    const { machine, features } = input;
    if (!isMachine(machine) || !Array.isArray(features) || !features.length || features.length > 200)
        throw Error('Supply one machine and 1..200 confirmed features.');
    const ids = new Set<string>();
    const pending = features
        .map((item, index) => {
            if (
                !record(item) ||
                typeof item.id !== 'string' ||
                !item.id.trim() ||
                ids.has(item.id) ||
                typeof item.feature !== 'string'
            )
                throw Error('Each feature needs a unique id and catalog feature.');
            ids.add(item.id);
            const after = item.after ?? [];
            if (!strings(after)) throw Error('after must contain feature IDs.');
            const feature = featureFor(rules, machine, item.feature);
            const route = describeRules(rules, { ...item, machine });
            if (!('preferred' in route) || !route.preferred || !route.alternatives)
                throw Error('Missing feature route');
            const choices = [...route.preferred, ...route.alternatives].map(({ id, kind, applicability }) => ({
                strategy: id,
                kind,
                status: applicability.status,
                missing: [...new Set(applicability.decisions.flatMap((d) => d.missing ?? []))],
            }));
            const rank = phase(machine, item.feature);
            const rough = route.preferred.find((s) => s.kind === 'turn_rough' || s.kind === 'turn_bore');
            const stages =
                machine === 'turning' && rough && route.preferred.some((s) => s.kind === 'turn_finish')
                    ? [rough.kind, 'turn_finish']
                    : undefined;
            return {
                id: item.id,
                feature: item.feature,
                handles: item.handles,
                after,
                index,
                rank,
                choices,
                stages,
                notes: feature.notes,
                splitRequired: item.feature === 'stepped_hole',
            };
        })
        .sort((a, b) => a.rank - b.rank || a.index - b.index);
    const done = new Set<string>();
    const operations = [];
    while (pending.length) {
        const i = pending.findIndex((f) => f.after.every((id) => done.has(id)));
        if (i < 0) throw Error('Missing or cyclic feature dependencies: ' + pending.map((f) => f.id).join(', '));
        const [f] = pending.splice(i, 1);
        done.add(f.id);
        for (const stage of f.stages ?? [undefined]) {
            const choices = f.choices.filter((c) => !stage || c.kind === stage);
            operations.push({
                id: f.id,
                handles: f.handles,
                feature: f.feature,
                stage,
                choices,
                notes: f.notes,
                splitRequired: f.splitRequired,
            });
        }
    }
    return {
        status: 'draft',
        machine,
        coverage: coverage(input.contours, features),
        operations,
        guidance:
            'One setup. Confirm workholding, stock, order and accessibility. Split stepped holes into measured stages. Screen each choice with select_tool. Alternatives are not additional passes. Confirm finish allowance before scheduling finish.',
    };
}
