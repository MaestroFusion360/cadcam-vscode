// SPDX-License-Identifier: GPL-3.0-only
import { required } from '../document/required.js';
import { L, template } from '../i18n.js';
import { angle, clamp, fail, type Coordinates } from './common.js';
import { type Point2 } from '../../types.js';
import {
    TOL,
    E,
    mod,
    add,
    sub,
    mul,
    dot,
    cross,
    dist,
    near,
    on_segment,
    line_intersection,
    circle_line_intersections,
    circle_circle_intersections,
    TAU,
    abs,
    hypot,
    sin,
    cos,
} from './planar.js';

export class ContourError extends RangeError {
    constructor(message: string) {
        super(L(message));
    }
}
export class Segment {
    start: readonly [x: number, y: number];
    end: readonly [x: number, y: number];
    bulge: number;
    constructor(start: Coordinates, end: Coordinates, bulge = 0) {
        this.start = Object.freeze([start[0], start[1]] as Point2);
        this.end = Object.freeze([end[0], end[1]] as Point2);
        this.bulge = bulge;
        Object.freeze(this);
    }
    flipped() {
        return new Segment(this.end, this.start, -this.bulge);
    }
}
export class Arc {
    center: readonly [x: number, y: number];
    radius: number;
    start_angle: number;
    sweep: number;
    constructor(center: Coordinates, radius: number, start_angle: number, sweep: number) {
        this.center = Object.freeze([center[0], center[1]] as Point2);
        this.radius = radius;
        this.start_angle = start_angle;
        this.sweep = sweep;
        Object.freeze(this);
    }
}
export function arc_from_bulge(start: Coordinates, end: Coordinates, bulge: number) {
    const chord = dist(start, end);
    if (chord <= TOL || abs(bulge) <= E) throw new ContourError('Segment is not an arc');
    const sweep = 4 * Math.atan(bulge),
        radius = (chord / 4) * (abs(bulge) + 1 / abs(bulge)),
        offset = (chord / 4) * (1 / bulge - bulge),
        nx = -(required(end[1]) - required(start[1])) / chord,
        ny = (required(end[0]) - required(start[0])) / chord,
        c = [
            required(start[0]) / 2 + required(end[0]) / 2 + nx * offset,
            required(start[1]) / 2 + required(end[1]) / 2 + ny * offset,
        ];
    return new Arc(c, radius, angle(start, c), sweep);
}
export class Contour {
    vertices: readonly (readonly [x: number, y: number, bulge: number])[];
    closed: boolean;
    constructor(vertices: readonly Coordinates[], closed = false) {
        if (vertices.length < 2) throw new ContourError('A contour must contain at least two vertices');
        for (const v of vertices)
            if (v.length !== 3 || !v.every(Number.isFinite)) throw new ContourError('Invalid contour vertex');
        this.vertices = Object.freeze(
            vertices.map((v) => Object.freeze([v[0], v[1], v[2]] as import('../../types.js').Vertex)),
        );
        this.closed = closed;
        Object.freeze(this);
    }
    get segment_count() {
        return this.closed ? this.vertices.length : this.vertices.length - 1;
    }
    *segments() {
        for (let i = 0; i < this.segment_count; i++) {
            const a = required(this.vertices[i]),
                b = required(this.vertices[(i + 1) % this.vertices.length]);
            yield new Segment(a.slice(0, 2), b.slice(0, 2), a[2]);
        }
    }
    length() {
        let total = 0;
        for (const s of this.segments()) total += segment_length(s);
        return total;
    }
    signed_area() {
        if (!this.closed) return 0;
        const [ox, oy] = required(this.vertices[0]);
        let area = 0;
        for (const s of this.segments()) {
            area += cross([s.start[0] - ox, s.start[1] - oy], [s.end[0] - ox, s.end[1] - oy]) / 2;
            if (abs(s.bulge) > E && dist(s.start, s.end) > TOL) {
                const a = arc_from_bulge(s.start, s.end, s.bulge);
                const x = a.sweep;
                const x2 = x * x;
                const difference = abs(x) < 0.01 ? x * x2 * (1 / 6 - x2 / 120 + (x2 * x2) / 5040) : x - sin(x);
                area += (a.radius * a.radius * difference) / 2;
            }
        }
        return area;
    }
    get orientation() {
        if (!this.closed) return 'open';
        const a = this.signed_area();
        return abs(a) <= TOL ? 'degenerate' : a > 0 ? 'ccw' : 'cw';
    }
    reversed() {
        const v = this.vertices,
            n = v.length,
            vs = [];
        for (let j = 0; j < n; j++) {
            const i = this.closed ? (n - j) % n : n - 1 - j;
            vs.push([
                required(v[i])[0],
                required(v[i])[1],
                this.closed ? -required(v[(i - 1 + n) % n])[2] : i > 0 ? -required(v[i - 1])[2] : 0,
            ]);
        }
        return new Contour(vs, this.closed);
    }
    oriented(o: string) {
        if (!['keep', 'ccw', 'cw'].includes(o)) throw new ContourError(template('Unknown orientation: {0}', o));
        if (o === 'keep' || !this.closed) return this;
        if (this.orientation === 'degenerate') throw new ContourError('Zero-area contour: direction is undefined');
        return this.orientation === o ? this : this.reversed();
    }
    bounds(): import('../../types.js').Bounds2 {
        let xmin = Infinity,
            ymin = Infinity,
            xmax = -Infinity,
            ymax = -Infinity;
        const p = ([x, y]: Coordinates) => {
            if (x === undefined || y === undefined) fail('Invalid document');
            xmin = Math.min(xmin, x);
            xmax = Math.max(xmax, x);
            ymin = Math.min(ymin, y);
            ymax = Math.max(ymax, y);
        };
        this.vertices.forEach(p);
        for (const s of this.segments()) {
            if (abs(s.bulge) <= E) continue;
            const a = arc_from_bulge(s.start, s.end, s.bulge);
            for (let k = 0; k < 4; k++) {
                const axis = (k * Math.PI) / 2,
                    d = mod((axis - a.start_angle) * Math.sign(a.sweep), TAU);
                if (d > 0 && d < abs(a.sweep)) p(add(a.center, [a.radius * cos(axis), a.radius * sin(axis)]));
            }
        }
        return [xmin, ymin, xmax, ymax];
    }
}
export function circle_contour(c: Coordinates, r: number) {
    if (r <= TOL) throw new ContourError('Circle radius must be positive');
    return new Contour(
        [
            [required(c[0]) + r, required(c[1]), 1],
            [required(c[0]) - r, required(c[1]), 1],
        ],
        true,
    );
}
export function circle_geometry(contour: Contour, tol = TOL): [Coordinates, number] | null {
    if (!contour.closed) return null;
    const arcs = [];
    for (const s of contour.segments()) {
        if (abs(s.bulge) <= E) return null;
        arcs.push(arc_from_bulge(s.start, s.end, s.bulge));
    }
    const a = required(arcs[0]);
    if (!arcs.every((b) => b.sweep * a.sweep > 0 && dist(b.center, a.center) <= tol && abs(b.radius - a.radius) <= tol))
        return null;
    if (abs(abs(arcs.reduce((s, b) => s + b.sweep, 0)) - TAU) > Math.max(0.001, tol / a.radius)) return null;
    return [a.center, a.radius];
}
export const unique = (points: Point2[]) => {
    const r: Point2[] = [];
    for (const p of points) if (!r.some((q) => near(p, q))) r.push(p);
    return r;
};
export function segment_point(s: Segment, t: number): Point2 {
    if (t === 0) return [...s.start];
    if (t === 1) return [...s.end];
    if (abs(s.bulge) <= E) return add(s.start, mul(sub(s.end, s.start), t));
    const [dx, dy] = sub(s.end, s.start);
    if (hypot(dx, dy) <= TOL) throw new ContourError('Segment is not an arc');
    const offset = (1 / s.bulge - s.bulge) / 4;
    const vx = -dx / 2 + dy * offset;
    const vy = -dy / 2 - dx * offset;
    const angle = 4 * Math.atan(s.bulge) * t;
    // cos(angle) - 1 loses precision for shallow arcs.
    const cm1 = -2 * sin(angle / 2) ** 2;
    const sa = sin(angle);
    return add(s.start, [cm1 * vx - sa * vy, sa * vx + cm1 * vy]);
}
export function segment_tangent(s: Segment, end = false) {
    if (abs(s.bulge) > E) {
        const a = arc_from_bulge(s.start, s.end, s.bulge),
            v = a.start_angle + (end ? a.sweep : 0),
            sign = Math.sign(a.sweep);
        return [-sin(v) * sign, cos(v) * sign] as Point2;
    }
    const d = sub(s.end, s.start);
    return mul(d, 1 / hypot(...d));
}
export function segment_parameter(s: Segment, p: Coordinates) {
    if (abs(s.bulge) <= E) {
        const d = sub(s.end, s.start),
            l = dot(d, d);
        if (l <= TOL * TOL) fail('Zero-length segment');
        return dot(sub(p, s.start), d) / l;
    }
    const a = arc_from_bulge(s.start, s.end, s.bulge),
        delta = mod((angle(p, a.center) - a.start_angle) * Math.sign(a.sweep), TAU);
    return delta <= abs(a.sweep) ? delta / abs(a.sweep) : dist(p, s.start) <= dist(p, s.end) ? 0 : 1;
}
export function segment_support_intersections(first: Segment, second: Segment): [Arc | null, Arc | null, Point2[]] {
    const a = abs(first.bulge) > E ? arc_from_bulge(first.start, first.end, first.bulge) : null,
        b = abs(second.bulge) > E ? arc_from_bulge(second.start, second.end, second.bulge) : null;
    let points;
    if (a && b) points = circle_circle_intersections(a.center, a.radius, b.center, b.radius);
    else if (a) points = circle_line_intersections(a.center, a.radius, second.start, second.end);
    else if (b) points = circle_line_intersections(b.center, b.radius, first.start, first.end);
    else {
        const p = line_intersection(first.start, first.end, second.start, second.end);
        points = p ? [p] : [];
    }
    return [a, b, points];
}
export function segment_intersections(first: Segment, second: Segment, { extend_lines = false } = {}) {
    const [a, b, points] = segment_support_intersections(first, second);
    const contains = (s: Segment, arc: Arc | null, p: Point2) =>
        arc ? near(p, segment_point(s, segment_parameter(s, p)), TOL) : extend_lines || on_segment(p, s.start, s.end);
    return unique(points.filter((p) => contains(first, a, p) && contains(second, b, p)));
}
export function segment_length(s: Segment) {
    if (abs(s.bulge) <= E) return dist(s.start, s.end);
    const a = arc_from_bulge(s.start, s.end, s.bulge);
    return a.radius * abs(a.sweep);
}
export function segment_distance(first: Segment, second: Segment) {
    if (segment_intersections(first, second).length) return 0;
    const nearest = (s: Segment, p: Coordinates) => segment_point(s, clamp(segment_parameter(s, p)));
    let d = Math.min(
        ...(
            [
                [first, second],
                [second, first],
            ] as const
        ).flatMap(([s, o]) => [s.start, s.end].map((p) => dist(p, nearest(o, p)))),
    );
    const a = abs(first.bulge) > E ? arc_from_bulge(first.start, first.end, first.bulge) : null;
    const b = abs(second.bulge) > E ? arc_from_bulge(second.start, second.end, second.bulge) : null;
    if (a && b) {
        const delta = sub(b.center, a.center),
            l = hypot(...delta);
        if (l > E) {
            const radial = mul(delta, 1 / l);
            for (const sa of [-1, 1]) {
                const p = add(a.center, mul(radial, sa * a.radius));
                if (dist(p, nearest(first, p)) > TOL) continue;
                for (const sb of [-1, 1]) {
                    const q = add(b.center, mul(radial, sb * b.radius));
                    if (dist(q, nearest(second, q)) <= TOL) d = Math.min(d, dist(p, q));
                }
            }
        }
    } else {
        const arc = a ?? b;
        if (!arc) return d;
        const [curve, line] = a ? [first, second] : [second, first];
        const [tx, ty] = segment_tangent(line);
        for (const sign of [-1, 1]) {
            const p = add(arc.center, [-ty * sign * arc.radius, tx * sign * arc.radius]);
            if (dist(p, nearest(curve, p)) <= TOL) d = Math.min(d, dist(p, nearest(line, p)));
        }
    }
    return d;
}
export const parameter_tolerance = (s: Segment) => {
    const l = segment_length(s);
    if (l <= TOL) fail('Zero-length segment');
    return TOL / l;
};
export function segment_slice(s: Segment, lo: number, hi: number) {
    if (hi - lo <= parameter_tolerance(s)) fail('Trim would create a zero-length segment');
    return new Segment(
        lo === 0 ? s.start : segment_point(s, lo),
        hi === 1 ? s.end : segment_point(s, hi),
        abs(s.bulge) > E ? Math.tan(Math.atan(s.bulge) * (hi - lo)) : 0,
    );
}
export const fromSegments = (run: Segment[], closed = false) => {
    const last = run.at(-1);
    if (!last) fail('A contour must contain at least two vertices');
    return new Contour([...run.map((s) => [...s.start, s.bulge]), ...(!closed ? [[...last.end, 0]] : [])], closed);
};
