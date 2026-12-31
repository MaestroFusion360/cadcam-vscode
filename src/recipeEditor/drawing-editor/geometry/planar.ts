// SPDX-License-Identifier: GPL-3.0-only
import { required } from '../document/required.js';
import { angle, fail, type Coordinates } from './common.js';
import { type Point2 } from '../../types.js';

// Model coordinates are millimetres. Arc sweeps are signed radians, DXF angles degrees.
export const TOL = 1e-6,
    JOIN_TOL = 1e-4,
    TAU = 2 * Math.PI;
export const E = 1e-12,
    abs = Math.abs,
    hypot = Math.hypot,
    sin = Math.sin,
    cos = Math.cos,
    atan2 = Math.atan2,
    sqrt = Math.sqrt;
export const mod = (a: number, b: number) => {
    const r = a % b;
    return r < 0 ? r + b : r === 0 ? 0 : r;
};
export const radians = (a: number) => (a * Math.PI) / 180;
export const degrees = (a: number) => (a * 180) / Math.PI;
export const add: (a: Coordinates, b: Coordinates) => Point2 = (a, b): Point2 => [
    required(a[0]) + required(b[0]),
    required(a[1]) + required(b[1]),
];
export const sub: (a: Coordinates, b: Coordinates) => Point2 = (a, b): Point2 => [
    required(a[0]) - required(b[0]),
    required(a[1]) - required(b[1]),
];
export const mul: (a: Coordinates, t: number) => Point2 = (a, t): Point2 => [required(a[0]) * t, required(a[1]) * t];
export const dot: (a: Coordinates, b: Coordinates) => number = (a, b): number =>
    required(a[0]) * required(b[0]) + required(a[1]) * required(b[1]);
export const cross: (a: Coordinates, b: Coordinates) => number = (a, b): number =>
    required(a[0]) * required(b[1]) - required(a[1]) * required(b[0]);
export const dist: (a: Coordinates, b: Coordinates) => number = (a, b): number =>
    hypot(required(a[0]) - required(b[0]), required(a[1]) - required(b[1]));
export const near: (a: Coordinates, b: Coordinates, tolerance?: number) => boolean = (
    a,
    b,
    tolerance = 1e-5,
): boolean => dist(a, b) <= tolerance;
export function unit(a: Coordinates) {
    const n = hypot(...a);
    if (n <= TOL) fail('Zero line length');
    return mul(a, 1 / n);
}
export function on_segment(p: Coordinates, a: Coordinates, b: Coordinates, tol = TOL) {
    const d = sub(b, a),
        l = hypot(...d);
    if (l <= tol) return dist(p, a) <= tol;
    const along = dot(sub(p, a), d) / l;
    return -tol <= along && along <= l + tol && abs(cross(sub(p, a), d)) / l < tol;
}
export function line_intersection(
    a: Coordinates,
    b: Coordinates,
    c: Coordinates,
    d: Coordinates,
    { finite = false } = {},
) {
    const v = sub(b, a),
        w = sub(d, c),
        lv = hypot(...v),
        lw = hypot(...w),
        den = cross(v, w);
    if (lv <= TOL || lw <= TOL || abs(den) <= 1e-9 * lv * lw) return null;
    const t = cross(sub(c, a), w) / den,
        u = cross(sub(c, a), v) / den;
    if (finite && !(t * lv >= -TOL && t * lv <= lv + TOL && u * lw >= -TOL && u * lw <= lw + TOL)) return null;
    return add(a, mul(v, t));
}
export function circle_line_intersections(center: Coordinates, radius: number, a: Coordinates, b: Coordinates) {
    const d = sub(b, a),
        l = hypot(...d);
    if (l <= TOL) return [];
    const u = mul(d, 1 / l),
        c = sub(center, a),
        along = dot(c, u),
        distance = abs(cross(u, c));
    if (distance > radius + TOL) return [];
    if (abs(distance - radius) <= TOL) return [add(a, mul(u, along))];
    const half = sqrt(radius * radius - distance * distance);
    return [add(a, mul(u, along - half)), add(a, mul(u, along + half))];
}
export function circle_circle_intersections(c0: Coordinates, r0: number, c1: Coordinates, r1: number) {
    const d = dist(c0, c1);
    if (d <= TOL || d > r0 + r1 + TOL || d < abs(r0 - r1) - TOL) return [];
    const a = ((r0 - r1) * (r0 + r1) + d * d) / (2 * d),
        h = sqrt(Math.max(0, r0 * r0 - a * a)),
        v = unit(sub(c1, c0)),
        base = add(c0, mul(v, a)),
        off = [-v[1] * h, v[0] * h];
    // Nearly concentric circles can have a tiny radial gap but a long common chord.
    if (h <= TOL) return [add(c0, mul(v, a < 0 ? -r0 : r0))];
    return [add(base, off), sub(base, off)];
}
export function circle_three_points(a: Coordinates, b: Coordinates, c: Coordinates): [Point2, number] {
    if (![...a, ...b, ...c].every(Number.isFinite)) fail('The arc points must have finite coordinates');
    const [bx, by] = sub(b, a),
        [cx, cy] = sub(c, a),
        ab = hypot(bx, by),
        ac = hypot(cx, cy),
        cr = bx * cy - by * cx;
    if (!ab || !ac || abs(cr) <= E * ab * ac) fail('The three arc points are collinear');
    const bb = bx * bx + by * by,
        cc = cx * cx + cy * cy,
        x = (cy * bb - by * cc) / (2 * cr),
        y = (bx * cc - cx * bb) / (2 * cr),
        center = add(a, [x, y]),
        r = hypot(x, y);
    if (![...center, r].every(Number.isFinite))
        fail('The three arc points are too close to collinear to define a circle');
    return [center, r];
}
export function circular_arc_three_points(
    a: Coordinates,
    b: Coordinates,
    c: Coordinates,
): [Point2, number, number, number] {
    const [center, r] = circle_three_points(a, b, c),
        [start, end] = cross(sub(b, a), sub(c, a)) > 0 ? [a, c] : [c, a];
    return [center, r, mod(degrees(angle(start, center)), 360), mod(degrees(angle(end, center)), 360)];
}
export function circular_arc_two_points(
    a: Coordinates,
    b: Coordinates,
    r: number,
    ccw = true,
): [Point2, number, number, number] {
    const d = dist(a, b);
    // A few ULPs at the chord/diameter scale cover arithmetic such as
    // 0.1 + 0.2, without accepting a physically undersized radius.
    const tolerance = 8 * Number.EPSILON * Math.max(d, 2 * r);
    if (!Number.isFinite(d) || !Number.isFinite(r) || d === 0 || r <= 0 || d - 2 * r > tolerance)
        fail('Radius is too small for the two arc points');
    const h = abs(d - 2 * r) <= tolerance ? 0 : sqrt(Math.max(0, r * r - (d * d) / 4)),
        s = ccw ? 1 : -1,
        c: Point2 = [
            (required(a[0]) + required(b[0])) / 2 - (s * (required(b[1]) - required(a[1])) * h) / d,
            (required(a[1]) + required(b[1])) / 2 + (s * (required(b[0]) - required(a[0])) * h) / d,
        ],
        [start, end] = ccw ? [a, b] : [b, a];
    return [c, r, mod(degrees(angle(start, c)), 360), mod(degrees(angle(end, c)), 360)];
}
