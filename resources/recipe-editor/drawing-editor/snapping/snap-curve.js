// @ts-check
/** @import { Point2 } from '../../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { Snapping as S } from './snapping.js';

/** @typedef {readonly number[]} Coordinates */
/** @typedef {InstanceType<typeof S.Line> | InstanceType<typeof S.Circle> | SnapCurve} SnapShape */

// Keep nearest targets on the curve. Use sampled segments for cross-curve intersections.
export class SnapCurve {
    /**
     * @param {(t: number) => Point2} evaluate
     * @param {Coordinates} bounds
     * @param {number} [segments]
     */
    constructor(evaluate, bounds, segments = 96) {
        /** @type {InstanceType<typeof S.SpatialIndex<InstanceType<typeof S.Line>>> | undefined} */
        this.lines = undefined;
        this.evaluate = evaluate;
        this.box = bounds;
        this.points = Array.from({ length: segments + 1 }, (_, index) => evaluate(index / segments));
    }

    bounds() {
        return this.box;
    }

    /** @param {Coordinates} point */
    nearest(point) {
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
        this.lines ??= new S.SpatialIndex(
            this.points.slice(1).map((point, index) => new S.Line(this.points[index], point)),
            S.shape_bounds,
        );
        return this.lines;
    }

    /** @param {SnapShape} other @returns {Coordinates[]} */
    intersections(other) {
        const parts = other instanceof SnapCurve ? other.flattened().query(this.box) : [other];
        return parts.flatMap((part) =>
            this.flattened()
                .query(S.shape_bounds(part))
                .flatMap((line) => S.shape_intersections(line, part)),
        );
    }
}

export class SnapEllipse extends SnapCurve {
    /**
     * @param {Coordinates} center
     * @param {Coordinates} major
     * @param {Coordinates} minor
     */
    constructor(center, major, minor) {
        /** @param {Coordinates} local @returns {Point2} */
        const map = ([x, y]) => G.add(center, G.add(G.mul(major, x), G.mul(minor, y)));
        const [dx, dy] = major.map((v, index) => Math.hypot(v, minor[index]));
        super(
            (t) => map([Math.cos(t * G.TAU), Math.sin(t * G.TAU)]),
            [center[0] - dx, center[1] - dy, center[0] + dx, center[1] + dy],
        );
        this.map = map;
        /** @param {Coordinates} point @returns {Point2} */
        this.local = (point) => {
            const delta = G.sub(point, center);
            return [G.dot(delta, major) / G.dot(major, major), G.dot(delta, minor) / G.dot(minor, minor)];
        };
    }

    /** @param {SnapShape} other */
    intersections(other) {
        if (!(other instanceof S.Line)) return super.intersections(other);
        const Type = other instanceof S.InfiniteLine ? S.InfiniteLine : S.Line;
        return S.shape_intersections(
            new Type(this.local(other.start), this.local(other.end)),
            new S.Circle([0, 0], 1),
        ).map(this.map);
    }
}
