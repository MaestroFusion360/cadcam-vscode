// Port of MiniCAD app/dxf/annotations/hatch_wood.py. The tile is clipped
// against native line/arc boundaries, including holes, before drawing/export.
import { Geometry as G } from './geometry.js';
import { rotate } from '../../shared/core/math.js';
import { containsPoint } from './hatch-region.js';
import { BoundsIndex } from './spatial-index.js';
import { required } from '../document/required.js';
import { L } from '../i18n.js';
import type { HatchShape } from '../types.js';
import type { Point2 } from '../../types.js';
type WoodArc = { center: Point2; radius: number; start: number; sweep: number };

/** @param {HatchShape} hatch @returns {WoodArc[]} */
export function woodArcs(hatch: HatchShape): WoodArc[] {
    const angle = hatch.angle ?? 0,
        scale = hatch.woodScale ?? hatch.patternScale ?? 1;
    if (!(scale > 0) || !Number.isFinite(angle + scale))
        throw Error(L('Choose a supported pattern, a positive scale and a finite angle'));
    const contours = hatch.loops.map(
        (loop) =>
            new G.Contour(
                loop.vertices.map(([x, y, b]) => [...rotate([x, y], -angle), b]),
                true,
            ),
    );
    const boxes = contours.map((c) => c.bounds());
    const left = Math.min(...boxes.map((b) => b[0])),
        bottom = Math.min(...boxes.map((b) => b[1]));
    const width = Math.max(...boxes.map((b) => b[2])) - left,
        height = Math.max(...boxes.map((b) => b[3])) - bottom;
    const tile = 100 * scale,
        columns = Math.max(1, Math.ceil(width / tile)),
        rows = Math.max(1, Math.ceil(height / tile));
    if (rows * columns * 28 > 10000) throw Error(L('The hatch is too dense; increase the scale'));
    const edges = contours.flatMap((c) => [...c.segments()]);
    /** @param {InstanceType<typeof G.Segment>} s */
    const bounds = (s: InstanceType<typeof G.Segment>) =>
        new G.Contour([
            [...s.start, s.bulge],
            [...s.end, 0],
        ]).bounds();
    const index = new BoundsIndex(edges.map(bounds));
    /** @type {WoodArc[]} */
    const result: WoodArc[] = [];
    for (let row = 0; row < rows; row++)
        for (let col = 0; col < columns; col++) {
            const center = [left + col * tile, bottom + row * tile] as Point2;
            for (let i = 1; i <= 28; i++) {
                const radius = i * 5 * scale,
                    lower = Math.acos(Math.min(1, tile / radius)),
                    upper = Math.PI / 2 - lower;
                const arc = new G.Segment(
                    G.add(center, rotate([radius, 0], lower)),
                    G.add(center, rotate([radius, 0], upper)),
                    Math.tan((upper - lower) / 4),
                );
                const params = new Set([0, 1]);
                for (const id of index.query(bounds(arc)))
                    for (const point of G.segment_intersections(arc, required(edges[id])))
                        params.add(G.segment_parameter(arc, point));
                const sorted = [...params].sort((a, b) => a - b);
                for (let j = 1; j < sorted.length; j++) {
                    const begin = required(sorted[j - 1]),
                        end = required(sorted[j]);
                    if (end - begin <= 1e-9) continue;
                    const middle = G.segment_point(arc, (begin + end) / 2);
                    if (contours.filter((c) => containsPoint(c, middle)).length % 2)
                        result.push({
                            center: rotate(center, angle),
                            radius,
                            start: angle + lower + (upper - lower) * begin,
                            sweep: (upper - lower) * (end - begin),
                        });
                }
            }
        }
    if (!result.length) throw Error(L('No wood rings fit inside the boundary; decrease the scale'));
    return result;
}
