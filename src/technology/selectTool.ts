import { CuttingDataStore, CuttingProfile } from './cuttingDatabase';
import { record } from '../core/model';
import { LibrarySnapshot, LibraryTool, positive, fingerprint } from './library';
import { applicableStrategy, featureFor, isToolKind, Rules, Strategy, ToolKind } from './rules';
import { Facts, NumericKey, parseFacts, evaluateFeature, evaluateChecks, Decision } from './conditions';

type Query = Facts & {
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

const n = (value: unknown) => (positive(value) ? value : undefined);
const EPS = 1e-8;
export function geometryCheck(entry: LibraryTool, strategy: Strategy, query: Query) {
    const tool = entry.tool;
    const insert = record(tool.insert) ? tool.insert : {};
    const missing: string[] = [];
    const rejected: string[] = [];
    if (entry.kind !== strategy.machine) rejected.push('machine');
    const type = entry.kind === 'milling' ? tool.type : insert.shape;
    if (!strategy.toolTypes.includes(String(type))) rejected.push('tool_type');
    if (strategy.application && insert.application !== strategy.application) rejected.push('insert_application');
    if (entry.kind === 'turning') {
        const normal = insert.application === 'id' ? 2 : 3;
        const orientations =
            strategy.kind === 'turn_finish'
                ? [normal, insert.application === 'id' ? 1 : 4]
                : strategy.kind === 'turn_thread'
                  ? [insert.application === 'id' ? 6 : 8]
                  : [normal];
        if (!orientations.includes(Number(insert.orientation))) rejected.push('insert_orientation');
    }
    const diameter = n(entry.kind === 'milling' ? tool.diameter : insert.drill_diameter);
    const require = (key: NumericKey) => {
        if (query[key] === undefined) missing.push(key);
        return query[key];
    };
    // An inner finishing contour still needs a cutter that fits the opening.
    const sizeRule =
        strategy.size ??
        (strategy.kind === 'contour' && strategy.parameters.side === 'inside'
            ? ['round_hole', 'through_hole', 'blind_hole', 'internal_cylinder'].includes(query.feature)
                ? 'smallerDiameter'
                : 'width'
            : undefined);
    if (sizeRule) {
        const key =
            sizeRule === 'width' || sizeRule === 'grooveWidth'
                ? 'widthMm'
                : sizeRule === 'minorDiameter'
                  ? 'minorDiameterMm'
                  : 'diameterMm';
        const requested = require(key);
        const size = sizeRule === 'grooveWidth' ? n(insert.groove_width) : diameter;
        if (requested !== undefined && size !== undefined) {
            if (
                sizeRule === 'exactDiameter'
                    ? Math.abs(size - requested) > EPS
                    : ['smallerDiameter', 'minorDiameter'].includes(sizeRule) ||
                        (sizeRule === 'width' && ['pocket', 'adaptive'].includes(strategy.kind))
                      ? size >= requested - EPS
                      : size > requested + EPS
            )
                rejected.push('tool_size');
        } else if (size === undefined) rejected.push('missing_tool_size');
    }
    if (strategy.reach === 'depth') {
        const depth = require('depthMm');
        let reach = n(entry.kind === 'milling' ? tool.flute_length : insert.insert_length);
        if (strategy.kind === 'threadmill') {
            const major = require('diameterMm'),
                minor = require('minorDiameterMm'),
                pitch = require('pitchMm');
            if (major && minor && pitch && diameter) {
                if (major <= minor || tool.thread_angle !== 60) rejected.push('thread_profile');
                const root = Number(tool.thread_root_diameter);
                const toothHeight = (diameter - root) * Math.tan(Math.PI / 6) + Number(tool.thread_tip_width);
                const clearDiameter = diameter - (major - minor);
                if (toothHeight > pitch + EPS || root > clearDiameter + EPS) rejected.push('thread_tooth_geometry');
                if (Number(tool.shank_diameter) <= clearDiameter + EPS) reach = n(tool.length);
            }
        }
        if (depth !== undefined && (reach === undefined || depth > reach + EPS)) rejected.push('tool_reach');
    }
    if (strategy.parameters.milling_mode === 'chamfer') {
        const angle = require('chamferAngleDeg');
        if (angle && Math.abs(angle - Number(tool.tool_angle)) > EPS) rejected.push('chamfer_angle');
    }
    return { rejected, missing: [...new Set(missing)] };
}

export function cuttingParameters(entry: LibraryTool, strategy: Strategy, profile: CuttingProfile, query: Query) {
    const missing: string[] = [];
    const need = (name: NumericKey) => {
        if (!query[name]) missing.push(name);
        return query[name];
    };
    const tool = entry.tool;
    const insert = record(tool.insert) ? tool.insert : {};
    const effectiveDiameter =
        entry.kind === 'turning'
            ? strategy.kind === 'turn_drilling'
                ? n(insert.drill_diameter)
                : need('cuttingDiameterMm')
            : strategy.parameters.milling_mode === 'chamfer'
              ? need('cuttingDiameterMm')
              : n(tool.diameter);
    if (
        strategy.parameters.milling_mode === 'chamfer' &&
        effectiveDiameter &&
        (effectiveDiameter > Number(tool.diameter) + EPS || effectiveDiameter <= Number(tool.tip_diameter))
    )
        throw Error('Effective chamfer diameter is outside the tool profile.');
    const maxRpm = need('maxRpm'),
        maxFeed = need('maxFeedMmMin');
    const pitch = profile.feedMode === 'pitch' ? need('pitchMm') : undefined;
    if (profile.feedMode === 'per_tooth' && !query.flutes) missing.push('flutes');
    const perRev =
        profile.feedMode === 'pitch'
            ? (pitch ?? 0)
            : profile.feed * (profile.feedMode === 'per_tooth' ? (query.flutes ?? 0) : 1);
    const millingCut = entry.kind === 'milling' && strategy.kind !== 'drilling';
    const plunge = millingCut ? profile.plungePerRev : undefined;
    if (millingCut && !plunge) missing.push('profile.plungePerRev');
    const params: Record<string, number | string> = {};
    const bound = (key: keyof CuttingProfile, native: string, limit?: number) => {
        const v = profile[key];
        if (!positive(v)) {
            missing.push('profile.' + key);
            return;
        }
        params[native] = limit === undefined ? v : Math.min(v, limit);
    };
    if (entry.kind === 'milling') {
        const diameter = Number(tool.diameter);
        if (['contour', 'pocket', 'adaptive', 'face', 'engrave'].includes(strategy.kind))
            bound('maxStepdown', 'stepdown', query.depthMm);
        if (strategy.kind === 'face') bound('maxStepover', 'stepover', diameter);
        if (strategy.kind === 'pocket') bound('maxStepover', 'stepover', diameter / 2);
        if (strategy.kind === 'adaptive') bound('maxStepover', 'optimal_load', diameter / 2);
        if (strategy.kind === 'bore') {
            bound('maxHelixStep', 'helix_step', query.depthMm);
            // Radial passes are explicit and depend on initial stock. Do not select zero automatically.
            if (strategy.parameters.bore_mode === 'internal') bound('maxRadialStep', 'radial_step', diameter);
        }
        if (strategy.parameters.cycle === 'G83') bound('maxStepdown', 'peck_depth', query.depthMm);
        if (strategy.parameters.cycle === 'G84' && query.pitchMm) params.thread_pitch = query.pitchMm;
    } else {
        if (['turn_face', 'turn_rough', 'turn_bore', 'turn_groove'].includes(strategy.kind))
            bound('maxStepdown', 'radial_step');
    }
    if (!effectiveDiameter) missing.push('effective_cutting_diameter');
    if (missing.length || !effectiveDiameter || !maxRpm || !maxFeed)
        return { missing: [...new Set(missing)], parameters: undefined };
    const targetRpm = (profile.vc * 1000) / (Math.PI * effectiveDiameter);
    // Keep specified chip load / pitch; limit rpm rather than silently derating feed.
    const rpm = Math.floor(Math.min(targetRpm, maxRpm, maxFeed / Math.max(perRev, plunge ?? 0)));
    if (!positive(rpm)) throw Error('Machine limits do not permit the selected cutting data.');
    const feed = rpm * perRev;
    if (!positive(feed) || !Number.isFinite(feed)) throw Error('Invalid computed feed.');
    const result =
        entry.kind === 'turning'
            ? {
                  ...params,
                  spindle_mode: 'G97',
                  feed_mode: 'G99',
                  speed: rpm,
                  feed: perRev,
                  spindle_direction: tool.spindle_direction,
              }
            : { ...params, speed: rpm, feed, plunge: rpm * (plunge ?? perRev) };
    return {
        missing: [],
        parameters: result,
        actualVc: (rpm * Math.PI * effectiveDiameter) / 1000,
        limited: rpm < Math.floor(targetRpm),
    };
}

const guidance =
    'Candidates are screened, not a complete setup or collision check. Copy full library geometry to a new project with cadcam_use_library_tool. Use its returned project tool number (not the library T) and matching parameters. Workpiece material/tool material/strategy profiles are exact matches; do not invent missing fields. Confirm tolerances, workholding, actual engagement, entry, native validation and EGP verification before execution.';

function selectOne(rules: Rules, snapshot: LibrarySnapshot, query: SingleQuery, profiles: CuttingProfile[]) {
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
    for (const entry of [...snapshot.tools].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))) {
        if (applicability.status === 'not_applicable') break;
        if (entry.kind !== query.machine || (query.toolKey && entry.key !== query.toolKey)) continue;
        const check = geometryCheck(entry, strategy, query);
        if (check.rejected.length) {
            reject(entry, check.rejected);
            continue;
        }
        const profile = profiles.find((row) => row.strategy === query.strategy);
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
            status: missing.length ? 'needs_input' : 'candidate',
            missing: [...new Set(missing)],
            decisions,
            ...(missing.length
                ? {}
                : {
                      parameters: { ...strategy.parameters, ...calculation?.parameters },
                      actualVc: calculation?.actualVc,
                      limited: calculation?.limited,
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
    const feature = featureFor(rules, query.machine, query.feature);
    if (query.strategy) applicableStrategy(rules, query.machine, query.feature, query.strategy);
    const profiles = store.lookup(query.material, query.toolMaterial);
    if (query.strategy) return selectOne(rules, snapshot, { ...query, strategy: query.strategy }, profiles);
    const strategies = [...new Set([...feature.preferred, ...feature.alternatives])].map((strategy) =>
        selectOne(rules, snapshot, { ...query, strategy }, profiles),
    );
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
