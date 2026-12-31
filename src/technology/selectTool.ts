import { CuttingDataStore, CuttingProfile } from './cuttingDatabase';
import { record } from '../core/model';
import { LibrarySnapshot, LibraryTool, positive, fingerprint } from './library';
import { applicableStrategy, featureFor, isToolKind, Rules, ToolKind } from './rules';
import { Facts, parseFacts, evaluateFeature, evaluateChecks, Decision } from './conditions';

import { cuttingParameters } from './cuttingParameters';
import { geometryCheck } from './toolGeometry';
export { cuttingParameters, geometryCheck };

export type Query = Facts & {
    machine: ToolKind;
    feature: string;
    strategy?: string;
    material?: string;
    toolMaterial?: string;
    flutes?: number;
    limit: number;
    toolKey?: string;
};
type SingleQuery = Query & { strategy: string };
export function parseSelection(value: unknown): Query {
    if (
        !record(value) ||
        !isToolKind(value.machine) ||
        typeof value.feature !== 'string' ||
        !value.feature.trim() ||
        (value.strategy !== undefined && (typeof value.strategy !== 'string' || !value.strategy.trim()))
    )
        throw Error('Supply machine, feature and optionally a strategy ID from cadcam_machining_rules.');
    const result: Query = {
        ...parseFacts(value),
        machine: value.machine,
        feature: value.feature,
        strategy: value.strategy as string | undefined,
        limit: 20,
    };
    for (const key of ['material', 'toolMaterial', 'toolKey'] as const) {
        if (value[key] !== undefined) {
            if (typeof value[key] !== 'string' || !value[key].trim()) throw Error('Expected non-empty ' + key);
            result[key] = value[key].trim();
        }
    }
    if (value.flutes !== undefined) {
        if (!positive(value.flutes) || !Number.isSafeInteger(value.flutes)) throw Error('Invalid tooth count');
        result.flutes = value.flutes;
    }
    if (value.limit !== undefined) {
        if (!positive(value.limit) || !Number.isInteger(value.limit) || value.limit > 100)
            throw Error('Limit must be 1..100.');
        result.limit = value.limit;
    }
    return result;
}

const guidance =
    'Candidates are screened, not a complete setup or collision check. Copy full library geometry to a new project with cadcam_use_library_tool. Use its returned project tool number (not the library T) and matching parameters. Workpiece material/tool material/strategy profiles are exact matches; do not invent missing fields. Confirm tolerances, workholding, actual engagement, entry, native validation and EGP verification before execution.';

function selectOne(rules: Rules, snapshot: LibrarySnapshot, query: SingleQuery, profile?: CuttingProfile) {
    const strategy = applicableStrategy(rules, query.machine, query.feature, query.strategy);
    const applicability = evaluateFeature(strategy.requires, strategy.checks, query, strategy.forbids);
    const missingFacts = (strategy.requires ?? []).filter(
        (fact) => !query.confirmed.includes(fact) && !query.denied.includes(fact),
    );
    const rejected: Record<string, number> = {};
    const rejectionDetails: { key: string; reasons: string[]; decisions: Decision[] }[] = [];
    const candidates = [];
    const reject = (entry: LibraryTool, reasons: string[], decisions: Decision[] = []) => {
        for (const reason of reasons) rejected[reason] = (rejected[reason] ?? 0) + 1;
        if (rejectionDetails.length < query.limit) rejectionDetails.push({ key: entry.key, reasons, decisions });
    };
    for (const entry of snapshot.tools) {
        if (applicability.status === 'not_applicable') break;
        const check = geometryCheck(entry, strategy, query);
        if (check.rejected.length) {
            reject(entry, check.rejected);
            continue;
        }
        const decisions = [
            ...applicability.decisions.filter((decision) => decision.id.startsWith('fact.')),
            ...evaluateChecks(strategy.checks, { facts: query, tool: entry.tool, profile: profile || undefined }),
        ];
        const failures = decisions.filter((decision) => decision.status === 'rejected');
        if (failures.length) {
            reject(
                entry,
                failures.map((decision) => 'rule:' + decision.id),
                failures,
            );
            continue;
        }
        const missing = [...check.missing, ...decisions.flatMap((decision) => decision.missing ?? [])];
        let calculation: ReturnType<typeof cuttingParameters> | undefined;
        if (!query.material) missing.push('material');
        if (!query.toolMaterial) missing.push('toolMaterial');
        if (!profile) missing.push('cutting_profile');
        else {
            try {
                calculation = cuttingParameters(entry, strategy, profile, query);
                missing.push(...calculation.missing);
            } catch (error) {
                reject(
                    entry,
                    ['cutting_parameters:' + (error instanceof Error ? error.message : String(error))],
                    decisions,
                );
                continue;
            }
        }
        candidates.push({
            key: entry.key,
            kind: entry.kind,
            tool: entry.tool,
            profile: profile || undefined,
            ...(calculation?.fzSource ? { fz: calculation.fz, z: calculation.z, fzSource: calculation.fzSource } : {}),
            status: missing.length ? 'needs_input' : 'candidate',
            missing: [...new Set(missing)],
            decisions,
            ...(missing.length || !calculation?.parameters
                ? {}
                : {
                      parameters: { ...strategy.parameters, ...calculation?.parameters },
                      actualVc: calculation?.actualVc,
                      limited: calculation.limited,
                      limits: calculation.limits,
                  }),
            projectTool: {
                tool: 'cadcam_use_library_tool',
                kind: entry.kind,
                key: entry.key,
                fingerprint: fingerprint(entry),
                source: '<source>',
                output: '<new project copy>',
            },
        });
    }
    const toolType = (entry: Pick<LibraryTool, 'kind' | 'tool'>) =>
        String(entry.kind === 'milling' ? entry.tool.type : record(entry.tool.insert) ? entry.tool.insert.shape : '');
    const bulk = ['pocket', 'adaptive', 'face'].includes(strategy.kind);
    const rank = strategy.rank ?? (bulk ? 'largestDiameter' : 'libraryKey');
    const diameter = (entry: Pick<LibraryTool, 'kind' | 'tool'>) =>
        entry.kind === 'milling'
            ? Number(entry.tool.diameter) || 0
            : record(entry.tool.insert)
              ? Number(entry.tool.insert.drill_diameter) || 0
              : 0;
    const reach = (entry: Pick<LibraryTool, 'kind' | 'tool'>) =>
        entry.kind === 'milling'
            ? Number(entry.tool.flute_length) || 0
            : record(entry.tool.insert)
              ? Number(entry.tool.insert.insert_length) || 0
              : 0;
    candidates.sort(
        (a, b) =>
            a.missing.length - b.missing.length ||
            strategy.toolTypes.indexOf(toolType(a)) - strategy.toolTypes.indexOf(toolType(b)) ||
            (rank === 'largestDiameter'
                ? diameter(b) - diameter(a)
                : rank === 'smallestDiameter'
                  ? diameter(a) - diameter(b)
                  : rank === 'largestReach'
                    ? reach(b) - reach(a)
                    : 0) ||
            (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
    );
    return {
        machine: query.machine,
        feature: query.feature,
        strategy: query.strategy,
        nativeKind: strategy.kind,
        database: snapshot.database,
        conditions: strategy.conditions,
        applicability,
        status:
            applicability.status === 'not_applicable'
                ? 'not_applicable'
                : candidates.some((candidate) => candidate.status === 'candidate')
                  ? 'candidate'
                  : candidates.length || applicability.status === 'needs_input'
                    ? 'needs_input'
                    : 'no_candidate',
        missingFacts,
        ranking: rank,
        total: candidates.length,
        rejected,
        rejectionDetails,
        candidates: candidates.slice(0, query.limit),
        guidance,
    };
}

export async function selectTools(rules: Rules, snapshot: LibrarySnapshot, store: CuttingDataStore, input: unknown) {
    const query = parseSelection(input);
    return rankTools(rules, snapshot, store.lookup(query.material, query.toolMaterial), query);
}

export function rankTools(rules: Rules, snapshot: LibrarySnapshot, profiles: CuttingProfile[], query: Query) {
    const feature = featureFor(rules, query.machine, query.feature);
    const pool = {
        database: snapshot.database,
        tools: snapshot.tools
            .filter((entry) => entry.kind === query.machine && (!query.toolKey || entry.key === query.toolKey))
            .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    };
    const byStrategy = new Map(profiles.map((profile) => [profile.strategy, profile]));
    const screen = (strategy: string) => selectOne(rules, pool, { ...query, strategy }, byStrategy.get(strategy));
    if (query.strategy) return screen(query.strategy);
    const strategies = [...new Set([...feature.preferred, ...feature.alternatives])].map(screen);
    const selected = strategies.find((strategy) => strategy.status === 'candidate');
    return {
        machine: query.machine,
        feature: query.feature,
        database: snapshot.database,
        status: selected
            ? 'candidate'
            : strategies.some((strategy) => strategy.status === 'needs_input')
              ? 'needs_input'
              : 'no_candidate',
        recommended: selected
            ? { strategy: selected.strategy, nativeKind: selected.nativeKind, candidate: selected.candidates[0] }
            : undefined,
        strategies,
        guidance:
            'First fully screened strategy in catalog order, not a machining route. Multiple preferred operations (e.g. rough and finish, stepped holes) may be required together; evaluate each intended operation. ' +
            guidance,
    };
}
