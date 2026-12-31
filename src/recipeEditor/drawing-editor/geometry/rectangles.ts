// SPDX-License-Identifier: GPL-3.0-only
import { fail, type Coordinates } from './common.js';
import { type Point2 } from '../../types.js';
import { TOL, E, radians, degrees, add, sub, dot, cross, dist, abs, hypot, sin, cos, atan2 } from './planar.js';

export function rectangle_vertices(origin: Coordinates, width: number, height: number, angle = 0): Point2[] {
    if (![...origin, width, height, angle].every(Number.isFinite)) fail('Rectangle parameters must be finite');
    if (abs(width) <= TOL || abs(height) <= TOL) fail('Rectangle must have nonzero width and height');
    const a = radians(angle),
        u = cos(a),
        v = sin(a),
        [x, y] = origin;
    if (x === undefined || y === undefined) fail('Invalid document');
    const corners: Point2[] = [
        [0, 0],
        [width, 0],
        [width, height],
        [0, height],
    ];
    return corners.map(([i, j]) => [x + i * u - j * v, y + i * v + j * u]);
}
export function rectangle_frame(vertices: readonly Coordinates[]) {
    if (vertices.length !== 4 || vertices.some((v) => abs(v[2] ?? 0) > E)) return null;
    const ps = vertices.map((v) => v.slice(0, 2));
    if (!ps.flat().every(Number.isFinite)) return null;
    const [a, b, c, d] = ps as [number[], number[], number[], number[]],
        u = sub(b, a),
        v = sub(d, a),
        w = hypot(...u),
        l = hypot(...v);
    if (
        Math.min(w, l) <= TOL ||
        abs(dot(u, v)) > 1e-8 * w * l ||
        dist(c, add(b, v)) > Math.max(TOL, 1e-8 * Math.max(w, l))
    )
        return null;
    return [a, w, cross(u, v) / w, degrees(atan2(u[1], u[0]))] as const;
}
export function resize_rectangle_corner(
    frame: NonNullable<ReturnType<typeof rectangle_frame>>,
    index: number,
    p: Coordinates,
) {
    const [origin, w, h, a] = frame;
    if (![0, 1, 2, 3].includes(index)) fail('Invalid rectangle corner');
    const ux = cos(radians(a)),
        uy = sin(radians(a)),
        [dx, dy] = sub(p, origin),
        u = dx * ux + dy * uy,
        v = -dx * uy + dy * ux,
        [left, right] = [0, 3].includes(index) ? [u, w] : [0, u],
        [bottom, top] = [0, 1].includes(index) ? [v, h] : [0, v],
        anchor = add(origin, [left * ux - bottom * uy, left * uy + bottom * ux]);
    rectangle_vertices(anchor, right - left, top - bottom, a);
    return [anchor, right - left, top - bottom, a];
}
