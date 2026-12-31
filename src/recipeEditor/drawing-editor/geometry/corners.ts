// SPDX-License-Identifier: GPL-3.0-only
import { required } from '../document/required.js';
import { template } from '../i18n.js';
import { angle, clamp, fail, minBy, type Coordinates } from './common.js';
import { type Point2 } from '../../types.js';
import {
    TOL,
    E,
    mod,
    degrees,
    add,
    sub,
    mul,
    dot,
    cross,
    dist,
    near,
    unit,
    line_intersection,
    abs,
    hypot,
    sin,
    atan2,
} from './planar.js';
import {
    Segment,
    arc_from_bulge,
    segment_point,
    segment_parameter,
    segment_support_intersections,
    segment_length,
} from './segments.js';

export class CornerSizeError extends RangeError {
    setback: number;
    remaining: number;
    limit: number;
    constructor(setback: number, remaining: number, limit: number) {
        super(
            template(
                'Value too large: setback {0} mm exceeds remaining length {1} mm (max {2} mm)',
                setback.toFixed(4),
                remaining.toFixed(4),
                limit.toFixed(4),
            ),
        );
        this.setback = setback;
        this.remaining = remaining;
        this.limit = limit;
    }
}
export class Corner {
    first: [Coordinates, Coordinates];
    second: [Coordinates, Coordinates];
    connector_start: Coordinates;
    connector_end: Coordinates;
    arc: [Coordinates, number, number, number] | null;
    constructor(
        first: [Coordinates, Coordinates],
        second: [Coordinates, Coordinates],
        connector_start: Coordinates,
        connector_end: Coordinates,
        arc: [Coordinates, number, number, number] | null = null,
    ) {
        this.first = first;
        this.second = second;
        this.connector_start = connector_start;
        this.connector_end = connector_end;
        this.arc = arc;
    }
}
export function corner_connector(c: Corner) {
    let b = 0;
    if (c.arc) {
        const a = sub(c.connector_start, c.arc[0]),
            v = sub(c.connector_end, c.arc[0]);
        b = Math.tan(atan2(cross(a, v), dot(a, v)) / 4);
    }
    return new Segment(c.connector_start, c.connector_end, b);
}
export function corner_between_lines(
    s1: Segment,
    s2: Segment,
    keep_a: Coordinates,
    keep_b: Coordinates,
    amount: number,
    {
        fillet = false,
        infinite_first = false,
        infinite_second = false,
    }: { fillet?: boolean; infinite_first?: boolean; infinite_second?: boolean } = {},
) {
    if (abs(s1.bulge) > E || abs(s2.bulge) > E)
        return corner_with_arcs(s1, s2, keep_a, keep_b, amount, { fillet, infinite_first, infinite_second });
    const p = line_intersection(s1.start, s1.end, s2.start, s2.end);
    if (!p) fail('Lines are parallel');
    if (!(Number.isFinite(amount) && amount > TOL)) fail('Fillet radius / chamfer length must be positive');
    if ((infinite_first || infinite_second) && !fillet) fail('Infinite supports are only available for fillets');
    const kept = (s: Segment, pick: Coordinates, inf: boolean) =>
        inf
            ? segment_point(s, segment_parameter(s, pick))
            : segment_parameter(s, pick) > segment_parameter(s, p)
              ? s.end
              : s.start;
    const k1 = kept(s1, keep_a, infinite_first),
        k2 = kept(s2, keep_b, infinite_second);
    if (dist(k1, p) <= TOL || dist(k2, p) <= TOL)
        fail('Choose sides so that the kept part does not start at the corner vertex');
    const u = unit(sub(k1, p)),
        v = unit(sub(k2, p)),
        theta = atan2(abs(cross(u, v)), dot(u, v));
    if (theta < 1e-5 || abs(theta - Math.PI) < 1e-5) fail('Fillet/chamfer is not possible for parallel directions');
    const d = fillet ? amount / Math.tan(theta / 2) : amount,
        room = Math.min(infinite_first ? Infinity : dist(k1, p), infinite_second ? Infinity : dist(k2, p));
    if (d > room + TOL) throw new CornerSizeError(d, room, fillet ? room * Math.tan(theta / 2) : room);
    const t1 = add(p, mul(u, d)),
        t2 = add(p, mul(v, d));
    let arc: [Coordinates, number, number, number] | null = null;
    if (fillet) {
        const c = add(p, mul(unit(add(u, v)), amount / sin(theta / 2))),
            a1 = mod(degrees(angle(t1, c)), 360),
            a2 = mod(degrees(angle(t2, c)), 360);
        arc = cross(sub(t1, c), sub(t2, c)) > 0 ? [c, amount, a1, a2] : [c, amount, a2, a1];
    }
    return new Corner([k1, t1], [k2, t2], t1, t2, arc);
}
export function offset_support(s: Segment, d: number) {
    if (abs(s.bulge) <= E) {
        const [dx, dy] = sub(s.end, s.start),
            l = hypot(dx, dy);
        if (l <= TOL) return null;
        const shift = [(-dy * d) / l, (dx * d) / l];
        return new Segment(add(s.start, shift), add(s.end, shift));
    }
    const a = arc_from_bulge(s.start, s.end, s.bulge),
        r = a.radius + d;
    if (r <= TOL) return null;
    const scale = r / a.radius;
    return new Segment(
        add(a.center, mul(sub(s.start, a.center), scale)),
        add(a.center, mul(sub(s.end, a.center), scale)),
        s.bulge,
    );
}
export function support_point(s: Segment, p: Coordinates) {
    if (abs(s.bulge) <= E) return segment_point(s, segment_parameter(s, p));
    const a = arc_from_bulge(s.start, s.end, s.bulge),
        d = sub(p, a.center),
        l = hypot(...d);
    return l <= TOL ? null : add(a.center, mul(d, a.radius / l));
}
export function valid_parameter(s: Segment, p: Coordinates) {
    const t = segment_parameter(s, p);
    if (abs(s.bulge) <= E) return t >= -1e-7 && t <= 1 + 1e-7 ? t : null;
    return near(segment_point(s, t), p, 1e-7) ? t : null;
}
export function between(v: number, a: number, b: number) {
    return Math.min(a, b) - 1e-7 <= v && v <= Math.max(a, b) + 1e-7;
}
export function corner_with_arcs(
    first: Segment,
    second: Segment,
    ka: Coordinates,
    kb: Coordinates,
    amount: number,
    { fillet, infinite_first, infinite_second }: { fillet: boolean; infinite_first: boolean; infinite_second: boolean },
) {
    if (infinite_first || infinite_second) fail('Infinite supports are only available for straight-line fillets');
    if (!(Number.isFinite(amount) && amount > TOL)) fail('Fillet radius / chamfer length must be positive');
    const [, , points] = segment_support_intersections(first, second);
    if (!points.length) fail('Fillet/chamfer supports do not intersect');
    const finite = points.filter((p) => valid_parameter(first, p) !== null && valid_parameter(second, p) !== null),
        cp = minBy(finite.length ? finite : points, (p) => dist(p, ka) + dist(p, kb)),
        fc = clamp(segment_parameter(first, cp)),
        sc = clamp(segment_parameter(second, cp)),
        fk = clamp(segment_parameter(first, ka)),
        sk = clamp(segment_parameter(second, kb)),
        fe = fk < fc ? 0 : 1,
        se = sk < sc ? 0 : 1;
    if (!fillet) {
        const tangents = [];
        const supports: [Segment, number, number][] = [
            [first, fc, fe],
            [second, sc, se],
        ];
        for (const [s, c, k] of supports) {
            const l = segment_length(s),
                room = abs(k - c) * l;
            if (amount > room + TOL) throw new CornerSizeError(amount, room, room);
            tangents.push(segment_point(s, c + ((k > c ? 1 : -1) * amount) / l));
        }
        const a = required(tangents[0]),
            b = required(tangents[1]);
        return new Corner([segment_point(first, fe), a], [segment_point(second, se), b], a, b);
    }
    const candidates: [number, number, number, Point2, Point2, Point2][] = [];
    for (const d1 of [amount, -amount]) {
        const f = offset_support(first, d1);
        if (!f) continue;
        for (const d2 of [amount, -amount]) {
            const s = offset_support(second, d2);
            if (!s) continue;
            const [, , centers] = segment_support_intersections(f, s);
            for (const c of centers) {
                const a = support_point(first, c),
                    b = support_point(second, c);
                if (!a || !b) continue;
                const pa = valid_parameter(first, a),
                    pb = valid_parameter(second, b);
                if (pa === null || pb === null || !between(pa, fc, fe) || !between(pb, sc, se) || dist(a, b) <= TOL)
                    continue;
                candidates.push([abs(pa - fk) + abs(pb - sk), dist(a, ka) + dist(b, kb), dist(c, cp), c, a, b]);
            }
        }
    }
    if (!candidates.length) fail('No valid fillet fits the selected line/arc corner');
    candidates.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
    const [, , , c, a, b] = required(candidates[0]);
    let a1 = degrees(angle(a, c)),
        a2 = degrees(angle(b, c));
    if (cross(sub(a, c), sub(b, c)) < 0) [a1, a2] = [a2, a1];
    return new Corner([segment_point(first, fe), a], [segment_point(second, se), b], a, b, [c, amount, a1, a2]);
}
