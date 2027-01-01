import type { LibraryTool } from './library';
import type { Strategy } from './rules';
import type { NumericKey } from './conditions';
import type { Query } from './selectTool';
import { record } from '../core/model';
import { positive } from './library';
import type { CuttingProfile } from './cuttingDatabase';
const n = (value: unknown) => (positive(value) ? value : undefined);
const EPS = 1e-8;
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
    // Machine limits are optional constraints. Without stated limits the
    // approved cutting profile is used as-is instead of blocking on a question.
    const maxRpm = n(query.maxRpm),
        maxFeed = n(query.maxFeedMmMin);
    const pitch = profile.feedMode === 'pitch' ? need('pitchMm') : undefined;
    const perTooth = profile.feedMode === 'per_tooth';
    const z = n(tool.z) ?? (query.toolKey === entry.key ? query.flutes : undefined);
    const toolFz = n(tool.fz);
    const fz = Math.min(profile.feed, toolFz ?? Infinity);
    const toothData = perTooth
        ? { fz, z, fzSource: toolFz !== undefined && toolFz < profile.feed ? ('tool' as const) : ('profile' as const) }
        : {};
    if (perTooth && !z) missing.push('flutes');
    const perRev = profile.feedMode === 'pitch' ? (pitch ?? 0) : perTooth ? fz * (z ?? 0) : profile.feed;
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
    if (missing.length || !effectiveDiameter)
        return { missing: [...new Set(missing)], parameters: undefined, ...toothData };
    const targetRpm = (profile.vc * 1000) / (Math.PI * effectiveDiameter);
    // Keep specified chip load / pitch; limit rpm rather than silently derating feed.
    const feedRpm = (maxFeed ?? Infinity) / Math.max(perRev, plunge ?? 0);
    const rpm = Math.floor(Math.min(targetRpm, maxRpm ?? Infinity, feedRpm));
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
        ...toothData,
        parameters: result,
        actualVc: (rpm * Math.PI * effectiveDiameter) / 1000,
        limited: rpm < Math.floor(targetRpm),
        limits: [
            ...(maxRpm !== undefined && Math.floor(maxRpm) === rpm && rpm < Math.floor(targetRpm) ? ['maxRpm'] : []),
            ...(maxFeed !== undefined && Math.floor(feedRpm) === rpm && rpm < Math.floor(targetRpm)
                ? ['maxFeedMmMin']
                : []),
        ],
    };
}
