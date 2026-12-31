import type { LibraryTool } from './library';
import type { Strategy } from './rules';
import type { NumericKey } from './conditions';
import type { Query } from './selectTool';
import { record } from '../core/model';
import { positive } from './library';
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
