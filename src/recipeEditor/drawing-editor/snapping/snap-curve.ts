import type { Point2 } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { Snapping as S } from './snapping.js';

type Coordinates = readonly number[];
type SnapShape = InstanceType<typeof S.Line> | InstanceType<typeof S.Circle> | SnapCurve;

// Keep nearest targets on the curve. Use sampled segments for cross-curve intersections.
export class SnapCurve {
    lines: InstanceType<typeof S.SpatialIndex<InstanceType<typeof S.Line>>> | undefined;
    crossings: WeakMap<SnapShape, Coordinates[]>;
    evaluate: (t: number) => Point2;
    box: Coordinates;
    points: Point2[];
    /**
     * @param {(t: number) => Point2} evaluate
     * @param {Coordinates} bounds
     * @param {number} [segments]
     */
    constructor(evaluate: (t: number) => Point2, bounds: Coordinates, segments: number = 96) {
        /** @type {InstanceType<typeof S.SpatialIndex<InstanceType<typeof S.Line>>> | undefined} */
        this.lines = undefined;
        // A snap index owns immutable curves. Reuse pair intersections across
        // pointer moves until a geometry edit invalidates the index.
        /** @type {WeakMap<SnapShape, Coordinates[]>} */
        this.crossings = new WeakMap();
        this.evaluate = evaluate;
        this.box = bounds;
        this.points = Array.from({ length: segments + 1 }, (_, index) => evaluate(index / segments));
    }

    bounds() {
        return this.box;
    }

    /** @param {Coordinates} point */
    nearest(point: Coordinates) {
        let closest = 0;
        let distance = Infinity;
        this.points.forEach((value, index) => {
            const next = G.dist(point, value);
            if (next < distance) {
                closest = index;
                distance = next;
            }
        });
        const end = this.points.length - 1;
        let start = Math.max(0, closest - 1) / end;
        let stop = Math.min(end, closest + 1) / end;
        for (let i = 0; i < 32; i++) {
            const a = (2 * start + stop) / 3;
            const b = (start + 2 * stop) / 3;
            if (G.dist(point, this.evaluate(a)) <= G.dist(point, this.evaluate(b))) stop = b;
            else start = a;
        }
        const refined = this.evaluate((start + stop) / 2);
        return G.dist(point, refined) < distance ? refined : this.points[closest];
    }

    flattened() {
        if (this.lines) return this.lines;
        /** @type {InstanceType<typeof S.Line>[]} */
        const pieces: InstanceType<typeof S.Line>[] = [];
        // Refine only for intersections. The coarse samples still seed nearest-point search.
        /** @param {number} lo @param {number} hi @param {Point2} a @param {Point2} b @param {number} depth */
        const split = (lo: number, hi: number, a: Point2, b: Point2, depth: number) => {
            const mid = (lo + hi) / 2;
            const p = this.evaluate(mid);
            if (depth < 14 && G.dist(p, G.mul(G.add(a, b), 0.5)) > 1e-5) {
                split(lo, mid, a, p, depth + 1);
                split(mid, hi, p, b, depth + 1);
            } else pieces.push(new S.Line(a, b));
        };
        const count = this.points.length - 1;
        for (let i = 0; i < count; i++) split(i / count, (i + 1) / count, this.points[i], this.points[i + 1], 0);
        this.lines = new S.SpatialIndex(pieces, S.shape_bounds);
        return this.lines;
    }

    /** @param {SnapShape} other @returns {Coordinates[]} */
    intersections(other: SnapShape): Coordinates[] {
        const cached = this.crossings.get(other);
        if (cached) return cached;
        const parts = other instanceof SnapCurve ? other.flattened().query(this.box) : [other];
        const result = parts.flatMap((part) =>
            this.flattened()
                .query(S.shape_bounds(part))
                .flatMap((line) => S.shape_intersections(line, part)),
        );
        this.crossings.set(other, result);
        if (other instanceof SnapCurve) other.crossings.set(this, result);
        return result;
    }
}

export class SnapEllipse extends SnapCurve {
    map: ([x, y]: Coordinates) => Point2;
    local: (point: Coordinates) => Point2;
    /**
     * @param {Coordinates} center
     * @param {Coordinates} major
     * @param {Coordinates} minor
     */
    constructor(center: Coordinates, major: Coordinates, minor: Coordinates) {
        /** @param {Coordinates} local @returns {Point2} */
        const map = ([x, y]: Coordinates): Point2 => G.add(center, G.add(G.mul(major, x), G.mul(minor, y)));
        const [dx, dy] = major.map((v, index) => Math.hypot(v, minor[index]));
        super(
            (t) => map([Math.cos(t * G.TAU), Math.sin(t * G.TAU)]),
            [center[0] - dx, center[1] - dy, center[0] + dx, center[1] + dy],
        );
        this.map = map;
        /** @param {Coordinates} point @returns {Point2} */
        this.local = (point: Coordinates): Point2 => {
            const delta = G.sub(point, center);
            return [G.dot(delta, major) / G.dot(major, major), G.dot(delta, minor) / G.dot(minor, minor)];
        };
    }

    /** @param {SnapShape} other */
    intersections(other: SnapShape) {
        if (!(other instanceof S.Line)) return super.intersections(other);
        const Type = other instanceof S.InfiniteLine ? S.InfiniteLine : S.Line;
        return S.shape_intersections(
            new Type(this.local(other.start), this.local(other.end)),
            new S.Circle([0, 0], 1),
        ).map(this.map);
    }
}
