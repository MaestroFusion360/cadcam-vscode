// @ts-check
import { required } from '../document/required.js';

/** @typedef {import('../../types.js').Point2} Point2 */

// SPDX-License-Identifier: GPL-3.0-only
// JavaScript port of MiniCAD app/core/geometry/{primitives,planar,contour_model,editing,rectangle,contours,offset}.py
import { L, template } from '../i18n.js';

/** @typedef {readonly number[]} Coordinates */

export const Geometry = (() => {
    // Model coordinates are millimetres. Arc sweeps are signed radians, DXF angles degrees.
    const TOL = 1e-6,
        JOIN_TOL = 1e-4,
        TAU = 2 * Math.PI;
    const E = 1e-12,
        abs = Math.abs,
        hypot = Math.hypot,
        sin = Math.sin,
        cos = Math.cos,
        atan2 = Math.atan2,
        sqrt = Math.sqrt;
    /**
     * @param {number} a
     * @param {number} b
     */
    const mod = (a, b) => {
        const r = a % b;
        return r < 0 ? r + b : r === 0 ? 0 : r;
    };
    /** @param {number} a */
    const radians = (a) => (a * Math.PI) / 180;
    /** @param {number} a */
    const degrees = (a) => (a * 180) / Math.PI;
    /** @type {(a: Coordinates, b: Coordinates) => Point2} */
    const add = (a, b) => [required(a[0]) + required(b[0]), required(a[1]) + required(b[1])];
    /** @type {(a: Coordinates, b: Coordinates) => Point2} */
    const sub = (a, b) => [required(a[0]) - required(b[0]), required(a[1]) - required(b[1])];
    /** @type {(a: Coordinates, t: number) => Point2} */
    const mul = (a, t) => [required(a[0]) * t, required(a[1]) * t];
    /** @type {(a: Coordinates, b: Coordinates) => number} */
    const dot = (a, b) => required(a[0]) * required(b[0]) + required(a[1]) * required(b[1]);
    /** @type {(a: Coordinates, b: Coordinates) => number} */
    const cross = (a, b) => required(a[0]) * required(b[1]) - required(a[1]) * required(b[0]);
    /** @type {(a: Coordinates, b: Coordinates) => number} */
    const dist = (a, b) => hypot(required(a[0]) - required(b[0]), required(a[1]) - required(b[1]));
    /** @type {(a: Coordinates, b: Coordinates, tolerance?: number) => boolean} */
    const near = (a, b, tolerance = 1e-5) => dist(a, b) <= tolerance;
    /**
     * @param {string} s
     * @returns {never}
     */
    const fail = (s) => {
        throw new RangeError(L(s));
    };
    /**
     * @param {number} t
     */
    const clamp = (t) => Math.max(0, Math.min(1, t));
    /** @template T @param {T[]} arr @param {(item: T) => number} key */
    const minBy = (arr, key) => arr.reduce((a, b) => (key(b) < key(a) ? b : a));
    /**
     * @param {Coordinates} p
     * @param {Coordinates} c
     */
    const angle = (p, c) => atan2(required(p[1]) - required(c[1]), required(p[0]) - required(c[0]));
    /**
     * @param {Coordinates} a
     */
    function unit(a) {
        const n = hypot(...a);
        if (n <= TOL) fail('Zero line length');
        return mul(a, 1 / n);
    }
    /**
     * @param {Coordinates} p
     * @param {Coordinates} a
     * @param {Coordinates} b
     */
    function on_segment(p, a, b, tol = TOL) {
        const d = sub(b, a),
            l = hypot(...d);
        if (l <= tol) return dist(p, a) <= tol;
        const along = dot(sub(p, a), d) / l;
        return -tol <= along && along <= l + tol && abs(cross(sub(p, a), d)) / l < tol;
    }
    /**
     * @param {Coordinates} a
     * @param {Coordinates} b
     * @param {Coordinates} c
     * @param {Coordinates} d
     */
    function line_intersection(a, b, c, d, { finite = false } = {}) {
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
    /**
     * @param {Coordinates} center
     * @param {number} radius
     * @param {Coordinates} a
     * @param {Coordinates} b
     */
    function circle_line_intersections(center, radius, a, b) {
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
    /**
     * @param {Coordinates} c0
     * @param {number} r0
     * @param {Coordinates} c1
     * @param {number} r1
     */
    function circle_circle_intersections(c0, r0, c1, r1) {
        const d = dist(c0, c1);
        if (d <= TOL || d > r0 + r1 + TOL || d < abs(r0 - r1) - TOL) return [];
        const a = (r0 * r0 - r1 * r1 + d * d) / (2 * d),
            h = sqrt(Math.max(0, r0 * r0 - a * a)),
            v = unit(sub(c1, c0)),
            base = add(c0, mul(v, a)),
            off = [-v[1] * h, v[0] * h];
        return h <= TOL ? [add(base, off)] : [add(base, off), sub(base, off)];
    }
    /**
     * @param {Coordinates} a
     * @param {Coordinates} b
     * @param {Coordinates} c
     * @returns {[Point2, number]}
     */
    function circle_three_points(a, b, c) {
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
    /**
     * @param {Coordinates} a
     * @param {Coordinates} b
     * @param {Coordinates} c
     * @returns {[Point2, number, number, number]}
     */
    function circular_arc_three_points(a, b, c) {
        const [center, r] = circle_three_points(a, b, c),
            [start, end] = cross(sub(b, a), sub(c, a)) > 0 ? [a, c] : [c, a];
        return [center, r, mod(degrees(angle(start, center)), 360), mod(degrees(angle(end, center)), 360)];
    }
    /**
     * @param {Coordinates} a
     * @param {Coordinates} b
     * @param {number} r
     * @returns {[Point2, number, number, number]}
     */
    function circular_arc_two_points(a, b, r, ccw = true) {
        const d = dist(a, b);
        if (d === 0 || r <= 0 || d > 2 * r) fail('Radius is too small for the two arc points');
        const h = sqrt(Math.max(0, r * r - (d * d) / 4)),
            s = ccw ? 1 : -1,
            /** @type {Point2} */
            c = [
                (required(a[0]) + required(b[0])) / 2 - (s * (required(b[1]) - required(a[1])) * h) / d,
                (required(a[1]) + required(b[1])) / 2 + (s * (required(b[0]) - required(a[0])) * h) / d,
            ],
            [start, end] = ccw ? [a, b] : [b, a];
        return [c, r, mod(degrees(angle(start, c)), 360), mod(degrees(angle(end, c)), 360)];
    }
    class ContourError extends RangeError {
        /**
         * @param {string} message
         */
        constructor(message) {
            super(L(message));
        }
    }
    class Segment {
        /**
         * @param {Coordinates} start
         * @param {Coordinates} end
         */
        constructor(start, end, bulge = 0) {
            this.start = Object.freeze(/** @type {Point2} */ ([start[0], start[1]]));
            this.end = Object.freeze(/** @type {Point2} */ ([end[0], end[1]]));
            this.bulge = bulge;
            Object.freeze(this);
        }
        flipped() {
            return new Segment(this.end, this.start, -this.bulge);
        }
    }
    class Arc {
        /**
         * @param {Coordinates} center
         * @param {number} radius
         * @param {number} start_angle
         * @param {number} sweep
         */
        constructor(center, radius, start_angle, sweep) {
            this.center = Object.freeze(/** @type {Point2} */ ([center[0], center[1]]));
            this.radius = radius;
            this.start_angle = start_angle;
            this.sweep = sweep;
            Object.freeze(this);
        }
    }
    /**
     * @param {Coordinates} start
     * @param {Coordinates} end
     * @param {number} bulge
     */
    function arc_from_bulge(start, end, bulge) {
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
    class Contour {
        /**
         * @param {readonly Coordinates[]} vertices
         */
        constructor(vertices, closed = false) {
            if (vertices.length < 2) throw new ContourError('A contour must contain at least two vertices');
            for (const v of vertices)
                if (v.length !== 3 || !v.every(Number.isFinite)) throw new ContourError('Invalid contour vertex');
            this.vertices = Object.freeze(
                vertices.map((v) => Object.freeze(/** @type {import("../../types.js").Vertex} */ ([v[0], v[1], v[2]]))),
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
        /** @param {string} o */
        oriented(o) {
            if (!['keep', 'ccw', 'cw'].includes(o)) throw new ContourError(template('Unknown orientation: {0}', o));
            if (o === 'keep' || !this.closed) return this;
            if (this.orientation === 'degenerate') throw new ContourError('Zero-area contour: direction is undefined');
            return this.orientation === o ? this : this.reversed();
        }
        /** @returns {import("../../types.js").Bounds2} */
        bounds() {
            let xmin = Infinity,
                ymin = Infinity,
                xmax = -Infinity,
                ymax = -Infinity;
            /** @param {Coordinates} point */
            const p = ([x, y]) => {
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
    /**
     * @param {Coordinates} c
     * @param {number} r
     */
    function circle_contour(c, r) {
        if (r <= TOL) throw new ContourError('Circle radius must be positive');
        return new Contour(
            [
                [required(c[0]) + r, required(c[1]), 1],
                [required(c[0]) - r, required(c[1]), 1],
            ],
            true,
        );
    }
    /**
     * @param {Contour} contour
     * @returns {[Coordinates, number] | null}
     */
    function circle_geometry(contour, tol = TOL) {
        if (!contour.closed) return null;
        const arcs = [];
        for (const s of contour.segments()) {
            if (abs(s.bulge) <= E) return null;
            arcs.push(arc_from_bulge(s.start, s.end, s.bulge));
        }
        const a = required(arcs[0]);
        if (
            !arcs.every(
                (b) => b.sweep * a.sweep > 0 && dist(b.center, a.center) <= tol && abs(b.radius - a.radius) <= tol,
            )
        )
            return null;
        if (abs(abs(arcs.reduce((s, b) => s + b.sweep, 0)) - TAU) > Math.max(0.001, tol / a.radius)) return null;
        return [a.center, a.radius];
    }
    /**
     * @param {Point2[]} points
     */
    const unique = (points) => {
        /** @type {Point2[]} */
        const r = [];
        for (const p of points) if (!r.some((q) => near(p, q))) r.push(p);
        return r;
    };
    /**
     * @param {Segment} s
     * @param {number} t
     * @returns {Point2}
     */
    function segment_point(s, t) {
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
    /**
     * @param {Segment} s
     */
    function segment_tangent(s, end = false) {
        if (abs(s.bulge) > E) {
            const a = arc_from_bulge(s.start, s.end, s.bulge),
                v = a.start_angle + (end ? a.sweep : 0),
                sign = Math.sign(a.sweep);
            return /** @type {Point2} */ ([-sin(v) * sign, cos(v) * sign]);
        }
        const d = sub(s.end, s.start);
        return mul(d, 1 / hypot(...d));
    }
    /**
     * @param {Segment} s
     * @param {Coordinates} p
     */
    function segment_parameter(s, p) {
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
    /**
     * @param {Segment} first
     * @param {Segment} second
     * @returns {[Arc | null, Arc | null, Point2[]]}
     */
    function segment_support_intersections(first, second) {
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
    /**
     * @param {Segment} first
     * @param {Segment} second
     */
    function segment_intersections(first, second, { extend_lines = false } = {}) {
        const [a, b, points] = segment_support_intersections(first, second);
        /**
         * @param {Segment} s
         * @param {Arc | null} arc
         * @param {Point2} p
         */
        const contains = (s, arc, p) =>
            arc
                ? near(p, segment_point(s, segment_parameter(s, p)), TOL)
                : extend_lines || on_segment(p, s.start, s.end);
        return unique(points.filter((p) => contains(first, a, p) && contains(second, b, p)));
    }
    /**
     * @param {Segment} s
     */
    function segment_length(s) {
        if (abs(s.bulge) <= E) return dist(s.start, s.end);
        const a = arc_from_bulge(s.start, s.end, s.bulge);
        return a.radius * abs(a.sweep);
    }
    /**
     * @param {Segment} first
     * @param {Segment} second
     */
    function segment_distance(first, second) {
        if (segment_intersections(first, second).length) return 0;
        /** @param {Segment} s @param {Coordinates} p */
        const nearest = (s, p) => segment_point(s, clamp(segment_parameter(s, p)));
        let d = Math.min(
            .../** @type {const} */ ([
                [first, second],
                [second, first],
            ]).flatMap(([s, o]) => [s.start, s.end].map((p) => dist(p, nearest(o, p)))),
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
    /**
     * @param {Segment} s
     */
    const parameter_tolerance = (s) => {
        const l = segment_length(s);
        if (l <= TOL) fail('Zero-length segment');
        return TOL / l;
    };
    /**
     * @param {Segment} s
     * @param {number} lo
     * @param {number} hi
     */
    function segment_slice(s, lo, hi) {
        if (hi - lo <= parameter_tolerance(s)) fail('Trim would create a zero-length segment');
        return new Segment(
            lo === 0 ? s.start : segment_point(s, lo),
            hi === 1 ? s.end : segment_point(s, hi),
            abs(s.bulge) > E ? Math.tan(Math.atan(s.bulge) * (hi - lo)) : 0,
        );
    }
    /**
     * @param {Segment[]} run
     */
    const fromSegments = (run, closed = false) => {
        const last = run.at(-1);
        if (!last) fail('A contour must contain at least two vertices');
        return new Contour([...run.map((s) => [...s.start, s.bulge]), ...(!closed ? [[...last.end, 0]] : [])], closed);
    };
    /**
     * @param {Contour} c
     * @param {number} index
     * @param {Coordinates} p
     */
    function break_contour(c, index, p) {
        const ss = [...c.segments()],
            s = required(ss[index]),
            t = clamp(segment_parameter(s, p));
        let before, after;
        if (near(segment_point(s, t), s.start, TOL)) {
            before = ss.slice(0, index);
            after = ss.slice(index);
        } else if (near(segment_point(s, t), s.end, TOL)) {
            before = ss.slice(0, index + 1);
            after = ss.slice(index + 1);
        } else {
            before = [...ss.slice(0, index), segment_slice(s, 0, t)];
            after = [segment_slice(s, t, 1), ...ss.slice(index + 1)];
        }
        if (!c.closed && (!before.length || !after.length))
            fail('Pick an interior point; this element already ends here');
        return (c.closed ? [[...after, ...before]] : [before, after]).map((r) => fromSegments(r));
    }
    /**
     * @param {Segment} s
     * @param {Segment[]} cutters
     * @param {Coordinates} p
     */
    function remove_segment_interval(s, cutters, p) {
        const tol = parameter_tolerance(s),
            points = unique(cutters.flatMap((c) => segment_intersections(s, c))),
            ts = points
                .map((p) => segment_parameter(s, p))
                .filter((t) => tol < t && t < 1 - tol)
                .sort((a, b) => a - b);
        if (!ts.length) {
            if (points.some((p) => near(p, s.start, TOL)) && points.some((p) => near(p, s.end, TOL))) return [];
            fail('No intersections inside the segment');
        }
        const click = segment_parameter(s, p);
        if (ts.some((t) => abs(click - t) <= tol)) fail('Click between intersections, not on an intersection');
        const lo = Math.max(0, ...ts.filter((t) => t <= click)),
            hi = Math.min(1, ...ts.filter((t) => t >= click)),
            result = [];
        if (lo > tol) result.push(segment_slice(s, 0, lo));
        if (hi < 1 - tol) result.push(segment_slice(s, hi, 1));
        return result;
    }
    /**
     * @param {Segment} first
     * @param {Segment} second
     * @param {Coordinates} keep
     */
    function trim_segment_to_segment(first, second, keep) {
        const points = segment_intersections(first, second, { extend_lines: true });
        if (!points.length) fail('Selected segments do not intersect');
        const click = segment_parameter(first, keep),
            t = minBy(
                points.map((p) => segment_parameter(first, p)),
                (v) => abs(v - click),
            );
        if (abs(t - click) <= parameter_tolerance(first)) fail('Click the kept side away from the intersection');
        return click < t ? segment_slice(first, 0, t) : segment_slice(first, t, 1);
    }
    /**
     * @param {Contour} c
     * @param {ReadonlyMap<number, Segment[]>} replacements
     */
    function replace_contour_segments(c, replacements) {
        /** @type {Segment[][]} */
        const runs = [];
        let i = 0;
        for (const s of c.segments()) {
            for (const part of replacements.get(i++) ?? [s]) {
                const run = runs.at(-1);
                const last = run?.at(-1);
                if (run && last && near(last.end, part.start, TOL)) run.push(part);
                else runs.push([part]);
            }
        }
        const lastRun = runs.at(-1);
        const lastPart = lastRun?.at(-1);
        if (
            c.closed &&
            lastRun &&
            lastPart &&
            runs.length > 1 &&
            near(lastPart.end, required(required(runs[0])[0]).start, TOL)
        ) {
            runs.pop();
            runs[0] = [...lastRun, ...required(runs[0])];
        }
        return runs.map((r) =>
            fromSegments(r, c.closed && near(required(r[0]).start, required(r[r.length - 1]).end, TOL)),
        );
    }
    /**
     * @param {Contour} first
     * @param {Contour} second
     */
    function join_open_corner(first, second) {
        /** @type {[number, Contour][]} */
        const candidates = [];
        for (const a of [first, first.reversed()])
            for (const b of [second, second.reversed()]) {
                const l = [...a.segments()],
                    r = [...b.segments()],
                    s1 = l.at(-1),
                    s2 = r[0];
                if (!s1 || !s2) continue;
                if (abs(s1.bulge) > E || abs(s2.bulge) > E) continue;
                if (abs(s1.end[0] - s2.start[0]) > JOIN_TOL && abs(s1.end[1] - s2.start[1]) > JOIN_TOL) continue;
                const c = line_intersection(s1.start, s1.end, s2.start, s2.end);
                if (!c) {
                    const v1 = sub(s1.end, s1.start),
                        v2 = sub(s2.end, s2.start),
                        g = sub(s2.start, s1.end);
                    if (abs(cross(v1, g)) <= JOIN_TOL * hypot(...v1) && dot(v1, v2) > 0 && dot(v1, g) > 0)
                        candidates.push([hypot(...g), fromSegments([...l, new Segment(s1.end, s2.start), ...r])]);
                    continue;
                }
                if (!near(c, s1.end, JOIN_TOL) && !near(c, s2.start, JOIN_TOL)) continue;
                if (segment_parameter(s1, c) < 1 - TOL || segment_parameter(s2, c) > TOL) continue;
                candidates.push([
                    dist(s1.end, c) + dist(s2.start, c),
                    fromSegments([...l.slice(0, -1), new Segment(s1.start, c), new Segment(c, s2.end), ...r.slice(1)]),
                ]);
            }
        if (!candidates.length) fail('Select one connected chain, or align open straight ends on X or Y before Join');
        return minBy(candidates, (c) => c[0])[1];
    }
    class CornerSizeError extends RangeError {
        /**
         * @param {number} setback
         * @param {number} remaining
         * @param {number} limit
         */
        constructor(setback, remaining, limit) {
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
    class Corner {
        /**
         * @param {[Coordinates, Coordinates]} first
         * @param {[Coordinates, Coordinates]} second
         * @param {Coordinates} connector_start
         * @param {Coordinates} connector_end
         * @param {[Coordinates, number, number, number] | null} arc
         */
        constructor(first, second, connector_start, connector_end, arc = null) {
            this.first = first;
            this.second = second;
            this.connector_start = connector_start;
            this.connector_end = connector_end;
            this.arc = arc;
        }
    }
    /**
     * @param {Corner} c
     */
    function corner_connector(c) {
        let b = 0;
        if (c.arc) {
            const a = sub(c.connector_start, c.arc[0]),
                v = sub(c.connector_end, c.arc[0]);
            b = Math.tan(atan2(cross(a, v), dot(a, v)) / 4);
        }
        return new Segment(c.connector_start, c.connector_end, b);
    }
    /**
     * @param {Segment} s1 @param {Segment} s2
     * @param {Coordinates} keep_a @param {Coordinates} keep_b @param {number} amount
     * @param {{ fillet?: boolean, infinite_first?: boolean, infinite_second?: boolean }} options
     */
    function corner_between_lines(
        s1,
        s2,
        keep_a,
        keep_b,
        amount,
        { fillet = false, infinite_first = false, infinite_second = false } = {},
    ) {
        if (abs(s1.bulge) > E || abs(s2.bulge) > E)
            return corner_with_arcs(s1, s2, keep_a, keep_b, amount, { fillet, infinite_first, infinite_second });
        const p = line_intersection(s1.start, s1.end, s2.start, s2.end);
        if (!p) fail('Lines are parallel');
        if (!(Number.isFinite(amount) && amount > TOL)) fail('Fillet radius / chamfer length must be positive');
        if ((infinite_first || infinite_second) && !fillet) fail('Infinite supports are only available for fillets');
        /** @param {Segment} s @param {Coordinates} pick @param {boolean} inf */
        const kept = (s, pick, inf) =>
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
        /** @type {[Coordinates, number, number, number] | null} */
        let arc = null;
        if (fillet) {
            const c = add(p, mul(unit(add(u, v)), amount / sin(theta / 2))),
                a1 = mod(degrees(angle(t1, c)), 360),
                a2 = mod(degrees(angle(t2, c)), 360);
            arc = cross(sub(t1, c), sub(t2, c)) > 0 ? [c, amount, a1, a2] : [c, amount, a2, a1];
        }
        return new Corner([k1, t1], [k2, t2], t1, t2, arc);
    }
    /**
     * @param {Segment} s
     * @param {number} d
     */
    function offset_support(s, d) {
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
    /**
     * @param {Segment} s
     * @param {Coordinates} p
     */
    function support_point(s, p) {
        if (abs(s.bulge) <= E) return segment_point(s, segment_parameter(s, p));
        const a = arc_from_bulge(s.start, s.end, s.bulge),
            d = sub(p, a.center),
            l = hypot(...d);
        return l <= TOL ? null : add(a.center, mul(d, a.radius / l));
    }
    /**
     * @param {Segment} s
     * @param {Coordinates} p
     */
    function valid_parameter(s, p) {
        const t = segment_parameter(s, p);
        if (abs(s.bulge) <= E) return t >= -1e-7 && t <= 1 + 1e-7 ? t : null;
        return near(segment_point(s, t), p, 1e-7) ? t : null;
    }
    /**
     * @param {number} v
     * @param {number} a
     * @param {number} b
     */
    function between(v, a, b) {
        return Math.min(a, b) - 1e-7 <= v && v <= Math.max(a, b) + 1e-7;
    }
    /**
     * @param {Segment} first @param {Segment} second
     * @param {Coordinates} ka @param {Coordinates} kb @param {number} amount
     * @param {{ fillet: boolean, infinite_first: boolean, infinite_second: boolean }} options
     */
    function corner_with_arcs(first, second, ka, kb, amount, { fillet, infinite_first, infinite_second }) {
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
            /** @type {[Segment, number, number][]} */
            const supports = [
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
        /** @type {[number, number, number, Point2, Point2, Point2][]} */
        const candidates = [];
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
    class Nodes {
        /**
         * @param {number} tol
         */
        constructor(tol) {
            this.tol = tol;
            /** @type {Coordinates[]} */
            this.points = [];
            /** @type {Map<string, number[]>} */
            this.cells = new Map();
        }
        /** @param {Coordinates} p */
        node(p) {
            const cx = Math.floor(required(p[0]) / this.tol),
                cy = Math.floor(required(p[1]) / this.tol);
            for (let dx = -1; dx <= 1; dx++)
                for (let dy = -1; dy <= 1; dy++)
                    for (const i of this.cells.get(`${cx + dx},${cy + dy}`) ?? [])
                        if (dist(required(this.points[i]), p) <= this.tol) return i;
            const i = this.points.length;
            this.points.push(p);
            const k = `${cx},${cy}`;
            const cell = this.cells.get(k);
            if (cell) cell.push(i);
            else this.cells.set(k, [i]);
            return i;
        }
    }
    /**
     * @param {Contour[]} contours
     * @param {Iterable<number>} seeds
     */
    function connected_indices(contours, seeds) {
        const nodes = new Nodes(JOIN_TOL),
            incident = new Map(),
            endpoints = new Map();
        contours.forEach((c, i) => {
            if (c.closed) return;
            const pair = [
                nodes.node(required(c.vertices[0]).slice(0, 2)),
                nodes.node(required(c.vertices[c.vertices.length - 1]).slice(0, 2)),
            ];
            endpoints.set(i, pair);
            for (const n of pair) {
                if (!incident.has(n)) incident.set(n, []);
                incident.get(n).push(i);
            }
        });
        const found = new Set(seeds),
            pending = [...seeds];
        while (pending.length) {
            for (const node of endpoints.get(pending.pop()) ?? []) {
                const around = incident.get(node);
                if (around.length > 2)
                    throw new ContourError('Connected path has a junction; choose explicit curves or use Curve');
                for (const i of around)
                    if (!found.has(i)) {
                        found.add(i);
                        pending.push(i);
                    }
            }
        }
        return [...found].sort((a, b) => a - b);
    }
    /**
     * @param {Segment[]} segments
     */
    function build_chains(segments, tol = JOIN_TOL) {
        return build_contour_chains(
            segments.map((s) => fromSegments([s])),
            tol,
        );
    }
    /**
     * @param {Contour[]} contours
     */
    function build_contour_chains(contours, tol = JOIN_TOL) {
        if (!(tol > 0 && Number.isFinite(tol))) throw new ContourError('Join tolerance must be positive');
        const nodes = new Nodes(tol);
        const complete = contours.filter((c) => c.closed);
        /** @type {[number, number, Contour][]} */
        const edges = [];
        let dropped = 0;
        for (const c of contours) {
            if (c.closed) continue;
            const a = nodes.node(required(c.vertices[0]).slice(0, 2)),
                b = nodes.node(required(c.vertices[c.vertices.length - 1]).slice(0, 2));
            if (a === b) {
                if (c.segment_count > 1) complete.push(new Contour(c.vertices.slice(0, -1), true));
                else dropped++;
                continue;
            }
            edges.push([a, b, c]);
        }
        /** @type {number[][]} */
        const incident = nodes.points.map(() => []);
        edges.forEach(([a, b], i) => {
            required(incident[a]).push(i);
            required(incident[b]).push(i);
        });
        const visited = edges.map(() => false);
        /**
         * @param {number} first_node
         * @param {number} edge
         */
        function walk(first_node, edge) {
            let node = first_node,
                path = [],
                closed = false;
            while (true) {
                const [a, b, c] = required(edges[edge]);
                visited[edge] = true;
                path.push(...(a === node ? c : c.reversed()).segments());
                node = a === node ? b : a;
                if (node === first_node) {
                    closed = true;
                    break;
                }
                if (required(incident[node]).length !== 2) break;
                const next = required(incident[node]).find((e) => e !== edge);
                if (next === undefined || visited[next]) break;
                edge = next;
            }
            complete.push(fromSegments(path, closed));
        }
        incident.forEach((around, n) => {
            if (around.length !== 2) for (const e of around) if (!visited[e]) walk(n, e);
        });
        edges.forEach(([a], i) => {
            if (!visited[i]) walk(a, i);
        });
        return {
            contours: complete,
            junctions: nodes.points.filter((_, i) => required(incident[i]).length >= 3),
            dropped,
        };
    }
    /**
     * @param {Contour} c
     * @param {number} d
     * @param {string} side
     */
    function signed_distance(c, d, side) {
        if (!['left', 'right', 'inside', 'outside'].includes(side))
            throw new ContourError(template('Unknown offset side: {0}', side));
        if (!(Number.isFinite(d) && d > 0)) throw new ContourError('Offset distance must be positive');
        if (side === 'left') return d;
        if (side === 'right') return -d;
        if (!c.closed) throw new ContourError('Open contour: use Left or Right');
        if (!['ccw', 'cw'].includes(c.orientation))
            throw new ContourError('Could not determine contour direction (zero area)');
        const inward = c.orientation === 'ccw' ? d : -d;
        return side === 'inside' ? inward : -inward;
    }
    /**
     * @param {Segment} a
     * @param {Segment} b
     * @param {Coordinates} p
     */
    function support_intersection(a, b, p) {
        const [, , ps] = segment_support_intersections(a, b);
        return ps.length ? minBy(ps, (q) => dist(q, p)) : null;
    }
    /**
     * @param {Segment} s
     * @param {Coordinates} a
     * @param {Coordinates} b
     */
    function trim_support(s, a, b) {
        if (abs(s.bulge) <= E || dist(a, b) <= TOL) return new Segment(a, b);
        const arc = arc_from_bulge(s.start, s.end, s.bulge),
            d = Math.sign(s.bulge),
            sweep = d * mod(d * (angle(b, arc.center) - angle(a, arc.center)), TAU);
        return new Segment(a, b, Math.tan(sweep / 4));
    }
    /**
     * @param {Segment[]} ss
     * @param {boolean} closed
     */
    function offset_result(ss, closed, keep = false) {
        if (!keep) ss = ss.filter((s) => dist(s.start, s.end) > TOL);
        if (!ss.length) throw new ContourError('Offset collapsed to zero-length geometry');
        return fromSegments(ss, closed);
    }
    /**
     * @param {Contour} c
     * @param {number} signed
     */
    function raw_cut_offset(c, signed, corner = 'cut') {
        /** @type {Segment[]} */
        const ss = [];
        /** @type {Coordinates[]} */
        const refs = [];
        /** @type {Segment[]} */
        const source = [];
        for (const s of c.segments()) {
            if (dist(s.start, s.end) <= TOL) continue;
            if (abs(s.bulge) <= E) {
                const [dx, dy] = sub(s.end, s.start),
                    l = hypot(dx, dy);
                if (l <= TOL) continue;
                const shift = [(-dy * signed) / l, (dx * signed) / l];
                ss.push(new Segment(add(s.start, shift), add(s.end, shift)));
            } else {
                const a = arc_from_bulge(s.start, s.end, s.bulge),
                    r = a.radius - Math.sign(a.sweep) * signed,
                    k = r / a.radius;
                ss.push(
                    new Segment(
                        add(a.center, mul(sub(s.start, a.center), k)),
                        add(a.center, mul(sub(s.end, a.center), k)),
                        abs(r) > TOL ? s.bulge : 0,
                    ),
                );
            }
            refs.push(s.end);
            source.push(s);
        }
        if (!ss.length) throw new ContourError('Contour is degenerate after removing duplicate vertices');
        /** @type {Map<number, Segment>} */
        const connectors = new Map();
        for (let i = 0; i < (c.closed ? ss.length : ss.length - 1); i++) {
            const j = (i + 1) % ss.length,
                a = required(ss[i]),
                b = required(ss[j]);
            if (dist(a.end, b.start) <= TOL) continue;
            if (corner === 'round') {
                const incoming = segment_tangent(required(source[i]), true);
                const outgoing = segment_tangent(required(source[j]));
                const turn = Math.atan2(cross(incoming, outgoing), dot(incoming, outgoing));
                if (turn * signed < -TOL) {
                    connectors.set(i, new Segment(a.end, b.start, Math.tan(turn / 4)));
                    continue;
                }
            }
            const p = support_intersection(a, b, required(refs[i]));
            if (!p) connectors.set(i, new Segment(a.end, b.start));
            else {
                ss[i] = trim_support(a, a.start, p);
                ss[j] = trim_support(b, p, b.end);
            }
        }
        return offset_result(
            ss.flatMap((s, i) => {
                const next = connectors.get(i);
                return next ? [s, next] : [s];
            }),
            c.closed,
            true,
        );
    }
    /** @param {Segment} s @param {boolean} end */
    const tangent = (s, end) => {
        if (abs(s.bulge) <= E && dist(s.start, s.end) <= TOL) return [0, 0];
        return segment_tangent(s, end);
    };
    /** @param {Segment} a @param {Segment} b */
    const tangent_gap = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(tangent(a, true), tangent(b, false)))));
    /**
     * @param {Contour} c
     */
    function trim_offset_loops(c) {
        const ss = [...c.segments()];
        let i = 0;
        while (i + 2 < ss.length) {
            const a = required(ss[i]),
                m = required(ss[i + 1]),
                b = required(ss[i + 2]);
            if (
                abs(m.bulge) <= E &&
                dist(a.end, m.start) <= TOL &&
                dist(m.end, b.start) <= TOL &&
                tangent_gap(a, m) > 1e-3 &&
                tangent_gap(m, b) > 1e-3
            ) {
                const p = support_intersection(a, b, segment_point(m, 0.5));
                if (p && dist(p, a.end) > TOL) {
                    ss[i] = trim_support(a, a.start, p);
                    ss[i + 2] = trim_support(b, p, b.end);
                    ss.splice(i + 1, 1);
                    continue;
                }
            }
            i++;
        }
        return offset_result(ss, c.closed, true);
    }
    /**
     * @param {Contour} result
     * @param {Contour} source
     * @param {number} distance
     * @param {number} eps
     */
    function cut_round_joins(result, source, distance, eps) {
        const ss = [...result.segments()];
        let i = 0;
        while (i < ss.length) {
            const s = required(ss[i]);
            if (abs(s.bulge) <= E || ss.length < 3 || (!result.closed && (i === 0 || i === ss.length - 1))) {
                i++;
                continue;
            }
            const a = arc_from_bulge(s.start, s.end, s.bulge),
                ps = source.vertices.map((v) => v.slice(0, 2));
            if (
                abs(a.radius - distance) > eps ||
                !ps.some((v) => dist(a.center, v) <= eps) ||
                [s.start, s.end].some((e) => ps.some((v) => dist(e, v) <= eps))
            ) {
                i++;
                continue;
            }
            const before = (i - 1 + ss.length) % ss.length,
                after = (i + 1) % ss.length,
                f = required(ss[before]),
                b = required(ss[after]),
                p = support_intersection(f, b, a.center);
            if (!p) {
                ss[i++] = new Segment(s.start, s.end);
                continue;
            }
            ss[before] = trim_support(f, f.start, p);
            ss[after] = trim_support(b, p, b.end);
            ss.splice(i, 1);
        }
        return offset_result(ss, result.closed);
    }
    /**
     * @param {Coordinates} origin
     * @param {number} width
     * @param {number} height
     * @returns {Point2[]}
     */
    function rectangle_vertices(origin, width, height, angle = 0) {
        if (![...origin, width, height, angle].every(Number.isFinite)) fail('Rectangle parameters must be finite');
        if (abs(width) <= TOL || abs(height) <= TOL) fail('Rectangle must have nonzero width and height');
        const a = radians(angle),
            u = cos(a),
            v = sin(a),
            [x, y] = origin;
        if (x === undefined || y === undefined) fail('Invalid document');
        /** @type {Point2[]} */
        const corners = [
            [0, 0],
            [width, 0],
            [width, height],
            [0, height],
        ];
        return corners.map(([i, j]) => [x + i * u - j * v, y + i * v + j * u]);
    }
    /**
     * @param {readonly Coordinates[]} vertices
     */
    function rectangle_frame(vertices) {
        if (vertices.length !== 4 || vertices.some((v) => abs(v[2] ?? 0) > E)) return null;
        const ps = vertices.map((v) => v.slice(0, 2));
        if (!ps.flat().every(Number.isFinite)) return null;
        const [a, b, c, d] = /** @type {[number[],number[],number[],number[]]} */ (ps),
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
        return /** @type {const} */ ([a, w, cross(u, v) / w, degrees(atan2(u[1], u[0]))]);
    }
    /**
     * @param {NonNullable<ReturnType<typeof rectangle_frame>>} frame
     * @param {number} index
     * @param {Coordinates} p
     */
    function resize_rectangle_corner(frame, index, p) {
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

    return {
        TOL,
        mod,
        radians,
        add,
        dot,
        dist,
        unit,
        on_segment,
        line_intersection,
        circle_line_intersections,
        circle_circle_intersections,
        circle_three_points,
        circular_arc_three_points,
        circular_arc_two_points,
        ContourError,
        Segment,
        Arc,
        arc_from_bulge,
        Contour,
        circle_contour,
        circle_geometry,
        unique,
        segment_point,
        segment_tangent,
        segment_parameter,
        segment_support_intersections,
        segment_intersections,
        segment_length,
        segment_distance,
        segment_slice,
        break_contour,
        remove_segment_interval,
        trim_segment_to_segment,
        replace_contour_segments,
        join_open_corner,
        CornerSizeError,
        Corner,
        corner_connector,
        corner_between_lines,
        Nodes,
        connected_indices,
        build_chains,
        build_contour_chains,
        signed_distance,
        raw_cut_offset,
        trim_offset_loops,
        cut_round_joins,
        rectangle_vertices,
        rectangle_frame,
        resize_rectangle_corner,
        JOIN_TOL,
        TAU,
        degrees,
        sub,
        mul,
        cross,
        near,
    };
})();
