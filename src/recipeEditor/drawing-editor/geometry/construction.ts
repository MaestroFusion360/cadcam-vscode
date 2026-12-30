import { required } from '../document/required.js';
import { template } from '../i18n.js';
import { fail } from './common.js';
import { Geometry } from './geometry.js';

import type { Point2 } from '../../types.js';

export const Construction = (() => {
    // SPDX-License-Identifier: GPL-3.0-only
    // Port of app/core/operations/construction.py
    const {
        TOL,
        TAU,
        radians,
        degrees,
        near,
        dist,
        circle_three_points,
        circular_arc_three_points,
        circular_arc_two_points,
        rectangle_vertices,
        mod,
    } = Geometry;
    const lines = ['Line', 'Horizontal', 'Vertical'],
        multi = [
            'Circle 2 points',
            'Circle 3 points',
            'Arc 3 points',
            'Arc 2 points + R',
            'Polyline',
            'Ellipse',
            'Spline',
        ],
        origins = [...lines, 'Rectangle', 'Rectangle from center', 'Regular polygon', 'Circle', 'Arc angles'],
        sizes = [...lines, 'Rectangle', 'Rectangle from center', 'Regular polygon', 'Circle'];
    const cos = Math.cos,
        sin = Math.sin,
        hypot = Math.hypot,
        atan2 = Math.atan2;
    class ConstructionParameters {
        value: number;
        start_angle: number;
        sweep: number;
        side: number;
        count: number;
        constructor({ value = 0, start_angle = 0, sweep = 0, side = 1, count = 6 } = {}) {
            this.value = value;
            this.start_angle = start_angle;
            this.sweep = sweep;
            this.side = side;
            this.count = count;
            Object.freeze(this);
        }
    }
    /** @param {string} action @param {Point2} start @returns {[string, Point2[]] | null} */
    function numeric_construction_points(
        action: string,
        start: Point2,
        { length = 0, value = 0, width = 0, height = 0, direction = 0, diameter = false } = {},
    ): [string, Point2[]] | null {
        const [x, y] = start;
        if (lines.includes(action)) {
            const a = radians(action === 'Line' ? value : direction);
            return ['Line', [start, [x + length * cos(a), y + length * sin(a)]]];
        }
        if (['Rectangle', 'Rectangle from center'].includes(action)) {
            const d = action === 'Rectangle from center' ? 2 : 1;
            return [action, [start, [x + width / d, y + height / d]]];
        }
        if (action === 'Regular polygon') {
            const a = radians(value);
            return [action, [start, [x + length * cos(a), y + length * sin(a)]]];
        }
        if (action === 'Circle') return [action, [start, [x + value / (diameter ? 2 : 1), y]]];
        if (action === 'Arc angles') return [action, [start]];
        return null;
    }
    /** @param {string} mode @param {Point2} point @param {Point2} start @param {ReadonlySet<string>} fixed @returns {[Point2, boolean]} */
    function resolve_numeric_point(
        mode: string,
        point: Point2,
        start: Point2,
        fixed: ReadonlySet<string>,
        { has_origin = false, length = 0, value = 0, width = 0, height = 0, direction = 0, diameter = false } = {},
    ): [Point2, boolean] {
        /** @param {string} k */
        const has = (k: string) => fixed.has(k),
            [x, y] = start;
        if (!has_origin || multi.includes(mode)) return [[has('x') ? x : point[0], has('y') ? y : point[1]], false];
        const replace = origins.includes(mode) && (has('x') || has('y')),
            dx = point[0] - x,
            dy = point[1] - y;
        if (lines.includes(mode)) {
            if (mode === 'Line' && !has('length') && !has('value')) return [point, replace];
            let a, l;
            if (mode !== 'Line') {
                const c = mode === 'Horizontal' ? dx : dy;
                a = has('direction') ? direction : mode === 'Horizontal' ? (c >= 0 ? 0 : 180) : c >= 0 ? 90 : 270;
                l = has('length') ? length : Math.abs(c);
            } else {
                a = has('value') ? value : degrees(atan2(dy, dx));
                const r = radians(a);
                l = has('length') ? length : has('value') ? Math.max(0, dx * cos(r) + dy * sin(r)) : hypot(dx, dy);
            }
            const r = radians(a);
            return [[x + l * cos(r), y + l * sin(r)], replace];
        }
        if (['Rectangle', 'Rectangle from center'].includes(mode)) {
            const d = mode === 'Rectangle from center' ? 2 : 1;
            return [[x + (has('width') ? width / d : dx), y + (has('height') ? height / d : dy)], replace];
        }
        if (mode === 'Regular polygon') {
            const a = has('value') ? radians(value) : atan2(dy, dx),
                r = has('length') ? length : hypot(dx, dy);
            return [[x + r * cos(a), y + r * sin(a)], replace];
        }
        if (mode === 'Circle' && has('value')) {
            const r = value / (diameter ? 2 : 1),
                a = atan2(dy, dx);
            return [[x + r * cos(a), y + r * sin(a)], replace];
        }
        return [point, replace];
    }
    /**
     * @param {string} mode
     * @param {number[]} start
     * @param {number[]} point
     */
    function numeric_construction_size(mode: string, start: number[], point: number[], { diameter = false } = {}) {
        if (!sizes.includes(mode)) return {};
        const dx = required(point[0]) - required(start[0]),
            dy = required(point[1]) - required(start[1]);
        if (['Rectangle', 'Rectangle from center'].includes(mode)) {
            const m = mode === 'Rectangle from center' ? 2 : 1;
            return { width: dx * m, height: dy * m };
        }
        if (mode === 'Circle') return { value: hypot(dx, dy) * (diameter ? 2 : 1) };
        if (['Horizontal', 'Vertical'].includes(mode)) {
            const c = mode === 'Horizontal' ? dx : dy;
            return { length: Math.abs(c), direction: c >= 0 ? 0 : 1 };
        }
        return { length: hypot(dx, dy), value: degrees(atan2(dy, dx)) };
    }
    /**
     * @param {string} mode
     * @param {import("../../types.js").Point2} point
     * @param {number} length
     * @param {{ direction?: Readonly<Point2> | null, center?: Readonly<Point2> | null, radius?: number | null }} options
     * @returns {[Point2, Point2]}
     */
    function reference_line_points(
        mode: string,
        point: import('../../types.js').Point2,
        length: number,
        {
            direction = null,
            center = null,
            radius = null,
        }: { direction?: Readonly<Point2> | null; center?: Readonly<Point2> | null; radius?: number | null } = {},
    ): [Point2, Point2] {
        if (
            !['Tangent line', 'Parallel line', 'Perpendicular line'].includes(mode) ||
            ![...point, length].every(Number.isFinite) ||
            length <= TOL
        )
            fail('Use a positive finite line length');
        if (mode === 'Tangent line') {
            if (!center) fail('Pick a tangency point away from the circle center');
            const dx = point[0] - center[0],
                dy = point[1] - center[1],
                d = hypot(dx, dy);
            if (d <= TOL || radius === null || !Number.isFinite(radius) || radius <= TOL)
                fail('Pick a tangency point away from the circle center');
            point = [center[0] + (radius * dx) / d, center[1] + (radius * dy) / d];
            direction = [-dy, dx];
        }
        if (!direction) fail('Select a nonzero straight line');
        if (mode === 'Perpendicular line') direction = [-direction[1], direction[0]];
        const s = hypot(...direction);
        if (!Number.isFinite(s) || s <= TOL) fail('Select a nonzero straight line');
        return [point, [point[0] + (direction[0] * length) / s, point[1] + (direction[1] * length) / s]];
    }
    /**
     * @param {string} mode
     * @param {import("../../types.js").Point2[]} points
     * @returns {import("../types.js").EntitySpec}
     */
    function geometry_spec(
        mode: string,
        points: import('../../types.js').Point2[],
        parameters = new ConstructionParameters(),
        closed = false,
    ): import('../types.js').EntitySpec {
        if (!points.length || !points.flat().every(Number.isFinite)) fail('Coordinates must be finite');
        let a = required(points[0]),
            b = required(points[points.length - 1]);
        if (mode === 'Arc angles') {
            const { value: r, start_angle: start, sweep } = parameters;
            if (r <= TOL || Math.abs(sweep) <= TOL || Math.abs(sweep) >= 360)
                fail('Use a positive radius and a nonzero sweep smaller than 360 degrees');
            const [begin, end] = sweep > 0 ? [start, start + sweep] : [start + sweep, start];
            return ['ARC', [a, r, mod(begin, 360), mod(end, 360)]];
        }
        if (mode === 'Ellipse') {
            if (points.length !== 3) fail('Three points are required');
            const [c, f, s] = points as [Point2, Point2, Point2],
                dx = f[0] - c[0],
                dy = f[1] - c[1],
                r = hypot(dx, dy);
            if (r <= TOL) fail('Ellipse axes must have nonzero length');
            const perp = [-dy / r, dx / r],
                other = Math.abs((s[0] - c[0]) * required(perp[0]) + (s[1] - c[1]) * required(perp[1]));
            if (other <= TOL) fail('Ellipse axes must have nonzero length');
            /** @type {[import("../../types.js").Point2, number]} */
            const [major, ratio]: [Point2, number] =
                r >= other
                    ? [[dx, dy], other / r]
                    : [[required(perp[0]) * other, required(perp[1]) * other], r / other];
            return ['ELLIPSE', [c, major, ratio]];
        }
        if (mode === 'Spline') {
            if (points.length < 4) fail('A cubic spline requires at least four control points');
            if (points.slice(1).every((p) => near(a, p))) fail('Spline control points must not all coincide');
            return ['SPLINE', [points]];
        }
        if (points.length < 2 || (near(a, b) && mode !== 'Polyline')) fail('At least two distinct points are required');
        if (lines.includes(mode)) {
            if (mode === 'Horizontal') b = [b[0], a[1]];
            else if (mode === 'Vertical') b = [a[0], b[1]];
            if (near(a, b)) fail('Line must have nonzero length');
            return ['LINE', [a, b]];
        }
        if (mode === 'Polyline') {
            const clean = [a];
            for (const p of points.slice(1)) if (!near(required(clean[clean.length - 1]), p)) clean.push(p);
            if (clean.length < 2) fail('At least two distinct vertices are required');
            return ['LWPOLYLINE', [clean, closed]];
        }
        if (mode === 'Regular polygon') {
            const n = parameters.count;
            if (!Number.isInteger(n) || n < 3 || n > 1000) fail('Use between 3 and 1000 sides');
            const r = dist(a, b),
                angle = atan2(b[1] - a[1], b[0] - a[0]);
            return [
                'LWPOLYLINE',
                [
                    Array.from(
                        { length: n },
                        (_, i) =>
                            [
                                a[0] + r * cos(angle + (i * TAU) / n),
                                a[1] + r * sin(angle + (i * TAU) / n),
                            ] as import('../../types.js').Point2,
                    ),
                    true,
                ],
            ];
        }
        if (mode === 'Rectangle from center') {
            a = [2 * a[0] - b[0], 2 * a[1] - b[1]];
            mode = 'Rectangle';
        }
        if (mode === 'Rectangle') {
            if (Math.abs(a[0] - b[0]) <= TOL || Math.abs(a[1] - b[1]) <= TOL)
                fail('Rectangle must have nonzero width and height');
            return ['LWPOLYLINE', [rectangle_vertices(a, b[0] - a[0], b[1] - a[1]), true]];
        }
        if (mode === 'Circle') return ['CIRCLE', [a, dist(a, b)]];
        if (mode === 'Circle 2 points') return ['CIRCLE', [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], dist(a, b) / 2]];
        if (mode === 'Circle 3 points' || mode === 'Arc 3 points') {
            if (points.length !== 3) fail('Three points are required');
            return mode === 'Circle 3 points'
                ? ['CIRCLE', circle_three_points(required(points[0]), required(points[1]), required(points[2]))]
                : ['ARC', circular_arc_three_points(required(points[0]), required(points[1]), required(points[2]))];
        }
        if (mode === 'Arc 2 points + R') {
            if (parameters.value <= TOL) fail('Radius must be positive');
            return ['ARC', circular_arc_two_points(a, b, parameters.value, parameters.side === 1)];
        }
        fail(template('Unknown tool: {0}', mode));
    }

    /**
     * Keep the snapped position along the reference. A snap onto the reference
     * itself must not switch the side of an explicitly dimensioned parallel.
     * @param {InstanceType<typeof Geometry.Segment>} reference
     * @param {Point2} point
     * @param {Point2} raw
     * @param {{offset?: number, both: boolean}} options
     * @returns {Point2[]}
     */
    function parallel_origins(
        reference: InstanceType<typeof Geometry.Segment>,
        point: Point2,
        raw: Point2,
        { offset, both }: { offset?: number; both: boolean },
    ): Point2[] {
        if (offset === undefined && !both) return [point];
        const { unit, sub, add, mul, dot } = Geometry;
        const [dx, dy] = unit(sub(reference.end, reference.start));
        /** @type {Point2} */
        const normal: Point2 = [-dy, dx];
        const signed = dot(sub(point, reference.start), normal);
        const distance = offset ?? Math.abs(signed);
        if (distance <= TOL) fail('Offset distance must be positive');
        const foot = sub(point, mul(normal, signed));
        const delta = mul(normal, distance);
        if (both) return [add(foot, delta), sub(foot, delta)];
        return [dot(sub(raw, reference.start), normal) < 0 ? sub(foot, delta) : add(foot, delta)];
    }

    return {
        ConstructionParameters,
        parallel_origins,
        numeric_construction_points,
        resolve_numeric_point,
        numeric_construction_size,
        reference_line_points,
        geometry_spec,
    };
})();
