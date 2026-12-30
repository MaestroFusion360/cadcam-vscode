import { Geometry as G } from './geometry.js';
import { L } from '../i18n.js';

type Segment = InstanceType<typeof G.Segment>;
/** Extend one endpoint on the source's exact analytic support.
 * @param {Segment} source @param {Segment} boundary @param {readonly number[]} pick
 */
export function extendSegment(source: Segment, boundary: Segment, pick: readonly number[], boundaryInfinite = false) {
    const reverse = G.dist(pick, source.start) < G.dist(pick, source.end);
    const s = reverse ? source.flipped() : source;
    const [arc, boundArc, candidates] = G.segment_support_intersections(s, boundary);
    /** @type {{ segment: Segment, length: number }[]} */
    const possible: { segment: Segment; length: number }[] = [];
    for (const point of candidates) {
        const onBoundary = boundArc
            ? G.dist(point, G.segment_point(boundary, G.segment_parameter(boundary, point))) <= G.TOL
            : boundaryInfinite || G.on_segment(point, boundary.start, boundary.end);
        if (!onBoundary || G.dist(point, s.end) <= G.TOL) continue;
        if (!arc) {
            if (G.segment_parameter(s, point) <= 1) continue;
            possible.push({ segment: new G.Segment(s.start, point), length: G.dist(point, s.end) });
        } else {
            const delta = G.sub(point, arc.center);
            const direction = Math.sign(arc.sweep);
            const sweep = G.mod(direction * (Math.atan2(delta[1], delta[0]) - arc.start_angle), G.TAU);
            if ((sweep - Math.abs(arc.sweep)) * arc.radius <= G.TOL || G.dist(s.start, point) <= G.TOL) continue;
            possible.push({
                segment: new G.Segment(s.start, point, Math.tan((direction * sweep) / 4)),
                length: (sweep - Math.abs(arc.sweep)) * arc.radius,
            });
        }
    }
    possible.sort((a, b) => a.length - b.length);
    const selected = possible[0]?.segment;
    if (!selected) throw Error(L('No intersection in the extension direction'));
    return reverse ? selected.flipped() : selected;
}
