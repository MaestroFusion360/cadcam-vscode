import { record } from '../core/model';
import { fingerprint, type LibrarySnapshot } from './library';
import { parseSelection, rankTools } from './selectTool';
import type { CuttingDataStore } from './cuttingDatabase';
import { describeRules } from './rules';
import { planOperations } from './planning';

export const queries = [
    'machining_rules',
    'select_tool',
    'list_materials',
    'get_cutting_profiles',
    'list_library_tools',
    'plan_operations',
] as const;
function page<T>(items: T[], input: Record<string, unknown>) {
    const offset = input.offset ?? 0,
        limit = input.limit ?? 20;
    if (
        typeof offset !== 'number' ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        typeof limit !== 'number' ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 100
    )
        throw Error('Invalid offset or limit.');
    return {
        total: items.length,
        offset,
        next: offset + limit < items.length ? offset + limit : undefined,
        items: items.slice(offset, offset + limit),
    };
}
export async function queryTechnology(
    mode: string,
    input: unknown,
    store: CuttingDataStore,
    list: () => Promise<LibrarySnapshot>,
) {
    if (!record(input)) throw Error('Expected request object.');
    if (mode === 'machining_rules') return describeRules(store.catalog(), input);
    if (mode === 'plan_operations') return planOperations(store.catalog(), input);
    if (mode === 'list_materials')
        return page(
            store.state().materials.filter((m) => !input.kind || input.kind === m.kind),
            input,
        );
    if (mode === 'get_cutting_profiles') {
        if (typeof input.material !== 'string' || typeof input.toolMaterial !== 'string')
            throw Error('Supply material and toolMaterial from list_materials.');
        return page(
            store
                .lookup(input.material, input.toolMaterial)
                .filter((p) => !input.strategy || p.strategy === input.strategy),
            input,
        );
    }
    if (mode === 'list_library_tools') {
        const { tools } = await list();
        return page(
            tools
                .filter((e) => (!input.kind || e.kind === input.kind) && (!input.key || input.key === e.key))
                .map((e) => ({
                    kind: e.kind,
                    key: e.key,
                    fingerprint: fingerprint(e),
                    tool: input.details === true ? e.tool : brief(e.tool),
                })),
            input,
        );
    }
    if (mode !== 'select_tool') throw Error('Unknown technology query.');
    const q = parseSelection({ ...input, limit: input.limit ?? 3 });
    const snapshot = await list();
    const { rules, profiles } = store.selection(q.material, q.toolMaterial);
    const result = rankTools(rules, snapshot, profiles, q);
    if (input.details === true) return result;
    const compact = (s: Extract<typeof result, { candidates: unknown }>) => ({
        strategy: s.strategy,
        nativeKind: s.nativeKind,
        status: s.status,
        total: s.total,
        missingFacts: s.missingFacts,
        rejected: s.rejected,
        candidates: s.candidates.map((c) => ({
            key: c.key,
            kind: c.kind,
            fingerprint: c.projectTool.fingerprint,
            tool: brief(c.tool),
            status: c.status,
            missing: c.missing,
            parameters: c.parameters,
            z: c.z,
            fz: c.fz,
            fzSource: c.fzSource,
            limits: c.limits,
            actualVc: c.actualVc,
        })),
    });
    const strategies = 'strategies' in result ? result.strategies.map(compact) : [compact(result)];
    const best = strategies.find((s) => s.status === 'candidate');
    return {
        machine: q.machine,
        feature: q.feature,
        status: result.status,
        strategies,
        recommended: best ? { strategy: best.strategy, key: best.candidates[0].key } : undefined,
        guidance: result.guidance,
    };
}
function brief(tool: Record<string, unknown>) {
    const { name, type, diameter, flute_length, z, fz, insert } = tool;
    return {
        name,
        type,
        diameter,
        flute_length,
        z,
        fz,
        ...(record(insert)
            ? { shape: insert.shape, application: insert.application, orientation: insert.orientation }
            : {}),
    };
}
