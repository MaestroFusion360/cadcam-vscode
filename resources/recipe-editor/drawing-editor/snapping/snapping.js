// @ts-check
import { Geometry } from '../geometry/geometry.js';

export const Snapping = (() => {
    // SPDX-License-Identifier: GPL-3.0-only
    // Port of app/core/geometry/{shapes,spatial}.py and app/core/snapping.py
    const { line_intersection, dist, mod, radians, degrees } = Geometry;
    const { min, max, hypot, abs, sqrt } = Math;
    const EPS = 1e-10;
    class Line {
        constructor(start, end) {
            this.start = [...start];
            this.end = [...end];
        }
        bounds() {
            const [a, b] = this.start,
                [c, d] = this.end;
            return [min(a, c), min(b, d), max(a, c), max(b, d)];
        }
    }
    class InfiniteLine extends Line {
        bounds() {
            return [-Infinity, -Infinity, Infinity, Infinity];
        }
    }
    class Circle {
        constructor(center, radius) {
            this.center = [...center];
            this.radius = radius;
        }
        bounds() {
            const [x, y] = this.center,
                r = this.radius;
            return [x - r, y - r, x + r, y + r];
        }
    }
    class CircularArc extends Circle {
        constructor(center, radius, start_angle, end_angle) {
            super(center, radius);
            this.start_angle = start_angle;
            this.end_angle = end_angle;
        }
        point(a) {
            return [
                this.center[0] + this.radius * Math.cos(radians(a)),
                this.center[1] + this.radius * Math.sin(radians(a)),
            ];
        }
        get start_point() {
            return this.point(this.start_angle);
        }
        get end_point() {
            return this.point(this.end_angle);
        }
        contains(p) {
            const sweep = mod(this.end_angle - this.start_angle, 360);
            if (!sweep) return true;
            const d = mod(degrees(Math.atan2(p[1] - this.center[1], p[0] - this.center[0])) - this.start_angle, 360);
            return d <= sweep + EPS || abs(d - 360) <= EPS;
        }
        bounds() {
            const points = [
                this.start_point,
                this.end_point,
                ...[0, 90, 180, 270].map((a) => this.point(a)).filter((p) => this.contains(p)),
            ];
            return [
                min(...points.map((p) => p[0])),
                min(...points.map((p) => p[1])),
                max(...points.map((p) => p[0])),
                max(...points.map((p) => p[1])),
            ];
        }
    }
    const line_contains = (l, p) =>
        l instanceof InfiniteLine ||
        p.every((v, i) => min(l.start[i], l.end[i]) - EPS <= v && v <= max(l.start[i], l.end[i]) + EPS);
    function shape_intersections(first, second) {
        if (typeof first.intersections === 'function') return first.intersections(second);
        if (typeof second.intersections === 'function') return second.intersections(first);
        if (first instanceof Line && second instanceof Line) {
            const p = line_intersection(first.start, first.end, second.start, second.end);
            return p && line_contains(first, p) && line_contains(second, p) ? [p] : [];
        }
        if (second instanceof Line) [first, second] = [second, first];
        let points;
        if (first instanceof Line) {
            const [a, b] = [first.start, first.end],
                dx = b[0] - a[0],
                dy = b[1] - a[1],
                length = hypot(dx, dy);
            if (!length) return [];
            const ux = dx / length,
                uy = dy / length,
                cx = second.center[0] - a[0],
                cy = second.center[1] - a[1],
                along = cx * ux + cy * uy,
                d = abs(ux * cy - uy * cx);
            if (d > second.radius + EPS) return [];
            const half = sqrt(max(0, second.radius ** 2 - d ** 2)),
                vs = abs(d - second.radius) <= EPS ? [along] : [along - half, along + half];
            points = vs.map((v) => [a[0] + ux * v, a[1] + uy * v]).filter((p) => line_contains(first, p));
        } else {
            const dx = second.center[0] - first.center[0],
                dy = second.center[1] - first.center[1],
                d = hypot(dx, dy),
                r = first.radius,
                s = second.radius;
            if (d <= EPS || d > r + s + EPS || d < abs(r - s) - EPS) return [];
            const along = (r * r - s * s + d * d) / (2 * d),
                h = sqrt(max(0, r * r - along * along)),
                ux = dx / d,
                uy = dy / d,
                b = [first.center[0] + along * ux, first.center[1] + along * uy];
            points =
                h <= EPS
                    ? [b]
                    : [
                          [b[0] - uy * h, b[1] + ux * h],
                          [b[0] + uy * h, b[1] - ux * h],
                      ];
        }
        return points.filter((p) => [first, second].every((s) => !(s instanceof CircularArc) || s.contains(p)));
    }
    const overlaps = (a, b) => !(a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1]);
    /** @template T */
    class SpatialIndex {
        /**
         * @param {Iterable<T>} values
         * @param {(value: T) => readonly number[]} bounds
         */
        constructor(values, bounds) {
            this.root = this.build(Array.from(values, (v, i) => [bounds(v), i, v]));
        }
        build(entries) {
            if (!entries.length) return null;
            const box = [Infinity, Infinity, -Infinity, -Infinity];
            for (const [b] of entries) {
                box[0] = min(box[0], b[0]);
                box[1] = min(box[1], b[1]);
                box[2] = max(box[2], b[2]);
                box[3] = max(box[3], b[3]);
            }
            if (entries.length <= 16) return [box, entries, null, null];
            const axis = box[2] - box[0] >= box[3] - box[1] ? 0 : 1;
            entries.sort((a, b) => a[0][axis] + a[0][axis + 2] - b[0][axis] - b[0][axis + 2]);
            const m = Math.floor(entries.length / 2);
            return [box, [], this.build(entries.slice(0, m)), this.build(entries.slice(m))];
        }
        query(bounds) {
            const found = [];
            function visit(n) {
                if (!n || !overlaps(n[0], bounds)) return;
                for (const [b, i, v] of n[1]) if (overlaps(b, bounds)) found.push([i, v]);
                visit(n[2]);
                visit(n[3]);
            }
            visit(this.root);
            return found.sort((a, b) => a[0] - b[0]).map((e) => e[1]);
        }
        /**
         * @param {readonly number[]} point
         * @param {number} radius
         * @param {(value: T) => readonly number[] | null} point_for
         * @param {(value: T) => boolean} [accepts]
         * @param {{ tie_key?: (value: T) => number }} [options]
         * @returns {T | null}
         */
        nearest(point, radius, point_for, accepts = () => true, { tie_key = () => 0 } = {}) {
            let best = null,
                best_squared = radius * radius,
                best_ordinal = Infinity;
            const lb = (b) =>
                max(b[0] - point[0], 0, point[0] - b[2]) ** 2 + max(b[1] - point[1], 0, point[1] - b[3]) ** 2;
            function visit(n) {
                if (!n || lb(n[0]) > best_squared) return;
                for (const [b, i, v] of n[1]) {
                    if (lb(b) > best_squared || !accepts(v)) continue;
                    const p = point_for(v);
                    if (p == null) continue;
                    const d = (point[0] - p[0]) ** 2 + (point[1] - p[1]) ** 2;
                    if (
                        d < best_squared ||
                        (d === best_squared &&
                            (best === null ||
                                tie_key(v) < tie_key(best) ||
                                (tie_key(v) === tie_key(best) && i < best_ordinal)))
                    ) {
                        best = v;
                        best_squared = d;
                        best_ordinal = i;
                    }
                }
                for (const child of n
                    .slice(2)
                    .filter(Boolean)
                    .sort((a, b) => lb(a[0]) - lb(b[0])))
                    visit(child);
            }
            visit(this.root);
            return best;
        }
    }
    /** @template T */
    class SpatialIndexGroup {
        /**
         * @param {Iterable<SpatialIndex<T>>} indexes
         * @param {{ tie_key?: (value: T) => number }} [options]
         */
        constructor(indexes, { tie_key = () => 0 } = {}) {
            this.indexes = [...indexes];
            this.tie_key = tie_key;
        }
        query(bounds) {
            return this.indexes.flatMap((i) => i.query(bounds));
        }
        nearest(point, radius, point_for, accepts = () => true, { tie_key = this.tie_key } = {}) {
            let best = null,
                best_distance = radius * radius;
            for (const i of this.indexes) {
                const c = i.nearest(point, radius, point_for, accepts, { tie_key });
                if (c === null) continue;
                const t = point_for(c),
                    d = (t[0] - point[0]) ** 2 + (t[1] - point[1]) ** 2;
                if (best === null || d < best_distance || (d === best_distance && tie_key(c) < tie_key(best))) {
                    best = c;
                    best_distance = d;
                }
            }
            return best;
        }
    }
    function shape_bounds(s) {
        const b = s.bounds();
        return [b[0] - 1e-9, b[1] - 1e-9, b[2] + 1e-9, b[3] + 1e-9];
    }
    function* intersection_pairs(shapes) {
        for (let i = 0; i < shapes.length; i++)
            if (shapes[i] instanceof InfiniteLine)
                for (let j = 0; j < shapes.length; j++)
                    if (i !== j && (!(shapes[j] instanceof InfiniteLine) || j > i)) yield [i, j, shapes[i], shapes[j]];
        const indexed = shapes.map((s, i) => [shape_bounds(s), i, s]).filter((e) => !(e[2] instanceof InfiniteLine));
        if (!indexed.length) return;
        const spreads = [0, 1].map((a) => {
                let lo = Infinity,
                    hi = -Infinity;
                for (const [b] of indexed) {
                    const v = b[a] + b[a + 2];
                    lo = min(lo, v);
                    hi = max(hi, v);
                }
                return hi - lo;
            }),
            axis = spreads[1] > spreads[0] ? 1 : 0;
        indexed.sort((a, b) => a[0][axis] - b[0][axis] || a[1] - b[1]);
        let active = [];
        for (const [box, i, s] of indexed) {
            active = active.filter((e) => e[0][axis + 2] >= box[axis]);
            for (const [b, j, t] of active) if (overlaps(box, b)) yield j < i ? [j, i, t, s] : [i, j, s, t];
            active.push([box, i, s]);
        }
    }
    function intersections(shapes) {
        const hits = [];
        for (const [i, j, a, b] of intersection_pairs(shapes)) {
            const r = shape_intersections(a, b);
            if (r.length) hits.push([i, j, r]);
        }
        hits.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const out = [],
            seen = new Set();
        for (const [, , r] of hits)
            for (const p of r) {
                const k = p.join(',');
                if (!seen.has(k)) {
                    seen.add(k);
                    out.push(p);
                }
            }
        return out;
    }
    const SNAP_KINDS = ['Grid', 'Points', 'Centers', 'Midpoints', 'Ends', 'Intersections', 'Nearest'];
    function nearest_shapes_point(shapes, point) {
        const targets = [];
        for (const s of shapes) {
            let t;
            if (typeof s.nearest === 'function') {
                t = s.nearest(point);
                if (t !== null) targets.push(t);
                continue;
            }
            if (s instanceof Line) {
                const dx = s.end[0] - s.start[0],
                    dy = s.end[1] - s.start[1];
                let p = ((point[0] - s.start[0]) * dx + (point[1] - s.start[1]) * dy) / (dx * dx + dy * dy);
                if (!(s instanceof InfiniteLine)) p = max(0, min(1, p));
                t = [s.start[0] + p * dx, s.start[1] + p * dy];
            } else {
                const dx = point[0] - s.center[0],
                    dy = point[1] - s.center[1],
                    d = hypot(dx, dy);
                if (!d) continue;
                t = [s.center[0] + (s.radius * dx) / d, s.center[1] + (s.radius * dy) / d];
                if (s instanceof CircularArc) {
                    const a = degrees(Math.atan2(dy, dx)),
                        sweep = mod(s.end_angle - s.start_angle, 360);
                    if (sweep && mod(a - s.start_angle, 360) > sweep)
                        t = dist(point, s.start_point) <= dist(point, s.end_point) ? s.start_point : s.end_point;
                }
            }
            targets.push(t);
        }
        return targets.length ? targets.reduce((a, b) => (dist(point, b) < dist(point, a) ? b : a)) : null;
    }

    return {
        Line,
        InfiniteLine,
        Circle,
        CircularArc,
        shape_intersections,
        overlaps,
        SpatialIndex,
        SpatialIndexGroup,
        shape_bounds,
        intersection_pairs,
        intersections,
        SNAP_KINDS,
        nearest_shapes_point,
    };
})();
