// Point priority and capture rules follow MiniCAD's canvas_picking.py and dxf/adapters/snapping.py.
import type { Point2 } from '../../types.js';
type SnapEntity = import('../types.js').Shape & { layer: string };
type Coordinates = readonly number[];
import { Geometry as G } from '../geometry/geometry.js';
import { Snapping as S } from './snapping.js';
import { SnapCurve, SnapEllipse } from './snap-curve.js';

export const snapButtons = [
    ['Grid', 'snap_grid', 'Snap to grid (F9)'],
    ['Points', 'points', 'Snap to points'],
    ['Centers', 'snap_center', 'Snap to centers'],
    ['Midpoints', 'snap_middle', 'Snap to midpoints'],
    ['Ends', 'snap_endpoints', 'Snap to endpoints'],
    ['Intersections', 'snap_intersection', 'Snap to intersections'],
    ['Nearest', 'snap_entity', 'Snap to the nearest point on an entity'],
    ['Quadrants', 'snap_quadrant', 'Snap to quadrants'],
    ['Tangents', 'snap_tangent', 'Snap to tangent points'],
    ['Perpendicular', 'snap_perpendicular', 'Snap to perpendicular points'],
    ['All', 'select_all', 'Enable all snap types'],
    ['None', 'deselect_all', 'Disable all snap types'],
];

const priority = ['Points', 'Centers', 'Midpoints', 'Ends', 'Quadrants'];
/** @param {Coordinates} point @param {number} r */
const queryBox = ([x, y]: Coordinates, r: number) => [x - r, y - r, x + r, y + r];

type SnapPoint = { kind: string; point: Coordinates };
type SnapShape = InstanceType<typeof S.Line> | InstanceType<typeof S.Circle> | SnapCurve;

/**
 * @param {SnapEntity[]} entities
 * @param {(points: Point2[]) => (t: number) => Point2} splineEvaluator
 */
export function createSnapIndex(entities: SnapEntity[], splineEvaluator: (points: Point2[]) => (t: number) => Point2) {
    /** @type {SnapPoint[]} */
    const points: SnapPoint[] = [];
    /** @type {SnapShape[]} */
    const shapes: SnapShape[] = [];
    /** @param {string} kind @param {Coordinates} point */
    const mark = (kind: string, point: Coordinates) => points.push({ kind, point });
    for (const entity of entities) {
        const { kind } = entity;
        if (kind === 'xline') {
            shapes.push(new S.InfiniteLine(entity.p, G.add(entity.p, entity.direction)));
        } else if (kind === 'point') {
            mark('Points', entity.p);
        } else if (kind === 'ellipse') {
            const [dx, dy] = entity.major;
            /** @type {Point2} */
            const minor: Point2 = [-dy * entity.ratio, dx * entity.ratio];
            if (Math.hypot(...minor) > G.TOL) shapes.push(new SnapEllipse(entity.center, entity.major, minor));
            mark('Centers', entity.center);
            for (const axis of [entity.major, minor]) {
                mark('Midpoints', G.add(entity.center, axis));
                mark('Midpoints', G.sub(entity.center, axis));
            }
        } else if (kind === 'spline') {
            if (entity.points.length < 4) continue;
            for (const point of entity.points) mark('Points', point);
            const evaluate = splineEvaluator(entity.points);
            const xs = entity.points.map(([x]) => x);
            const ys = entity.points.map(([, y]) => y);
            shapes.push(
                new SnapCurve(
                    evaluate,
                    [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)],
                    Math.max(80, (entity.points.length - 1) * 16),
                ),
            );
            mark('Ends', evaluate(0));
            mark('Ends', evaluate(1));
            mark('Midpoints', evaluate(0.5));
        } else if (entity.vertices) {
            const contour = new G.Contour(entity.vertices, entity.closed);
            if (kind === 'circle') {
                const circle = G.circle_geometry(contour);
                if (!circle) continue;
                const [center, radius] = circle;
                shapes.push(new S.Circle(center, radius));
                mark('Centers', center);
                mark('Midpoints', center);
                for (const delta of [
                    [radius, 0],
                    [0, radius],
                    [-radius, 0],
                    [0, -radius],
                ]) {
                    const point = G.add(center, delta);
                    mark('Midpoints', point);
                    mark('Quadrants', point);
                }
                continue;
            }
            for (const segment of contour.segments()) {
                if (G.dist(segment.start, segment.end) <= G.TOL) continue;
                mark('Ends', segment.start);
                mark('Ends', segment.end);
                mark('Midpoints', G.segment_point(segment, 0.5));
                if (Math.abs(segment.bulge) <= 1e-12) {
                    shapes.push(new S.Line(segment.start, segment.end));
                } else {
                    const { center, radius, start_angle, sweep } = G.arc_from_bulge(
                        segment.start,
                        segment.end,
                        segment.bulge,
                    );
                    mark('Centers', center);
                    const start = G.degrees(start_angle + Math.min(0, sweep));
                    const end = G.degrees(start_angle + Math.max(0, sweep));
                    const arc = new S.CircularArc(center, radius, start, end);
                    shapes.push(arc);
                    for (const [dx, dy] of [
                        [radius, 0],
                        [0, radius],
                        [-radius, 0],
                        [0, -radius],
                    ]) {
                        const point = G.add(center, [dx, dy]);
                        if (onCircularArc(arc, point)) mark('Quadrants', point);
                    }
                }
            }
        }
    }
    return {
        points: new S.SpatialIndex(points, ({ point }) => queryBox(point, 0)),
        shapes: new S.SpatialIndex(shapes, S.shape_bounds),
    };
}

/** @param {InstanceType<typeof S.Circle>} shape @param {Coordinates} point */
function onCircularArc(shape: InstanceType<typeof S.Circle>, point: Coordinates) {
    if (!(shape instanceof S.CircularArc)) return true;
    const [dx, dy] = G.sub(point, shape.center);
    const angle = G.degrees(Math.atan2(dy, dx));
    const sweep = G.mod(shape.end_angle - shape.start_angle, 360);
    return G.mod(angle - shape.start_angle, 360) <= sweep + 1e-8 || G.dist(point, shape.start_point) <= G.TOL;
}

/** @param {SnapShape} shape @param {Point2} origin @param {Set<string>} enabled @param {(p: Coordinates, kind: string)=>void} offer */
function directionalSnaps(
    shape: SnapShape,
    origin: Point2,
    enabled: Set<string>,
    offer: (p: Coordinates, kind: string) => void,
) {
    if (shape instanceof S.Line) {
        if (!enabled.has('Perpendicular')) return;
        const d = G.sub(shape.end, shape.start);
        const t = G.dot(G.sub(origin, shape.start), d) / G.dot(d, d);
        if (shape instanceof S.InfiniteLine || (t >= 0 && t <= 1))
            offer(G.add(shape.start, G.mul(d, t)), 'Perpendicular');
        return;
    }
    if (!(shape instanceof S.Circle)) return;
    const vector = G.sub(origin, shape.center);
    const distance = Math.hypot(...vector);
    if (distance <= G.TOL) return;
    const axis = G.mul(vector, 1 / distance);
    /** @param {Coordinates} point @param {string} kind */
    const candidate = (point: Coordinates, kind: string) => {
        if (onCircularArc(shape, point)) offer(point, kind);
    };
    if (enabled.has('Perpendicular')) {
        for (const sign of [-1, 1]) candidate(G.add(shape.center, G.mul(axis, sign * shape.radius)), 'Perpendicular');
    }
    if (enabled.has('Tangents') && distance >= shape.radius) {
        const along = shape.radius ** 2 / distance;
        const sideways = Math.sqrt(Math.max(0, shape.radius ** 2 - along ** 2));
        for (const sign of [-1, 1]) {
            const perpendicular = [-axis[1], axis[0]];
            candidate(
                G.add(shape.center, G.add(G.mul(axis, along), G.mul(perpendicular, sideways * sign))),
                'Tangents',
            );
        }
    }
}

/**
 * @param {number} value
 */
function gridRound(value: number) {
    const lower = Math.floor(value);
    return value - lower === 0.5 ? lower + (Math.abs(lower) % 2) : Math.round(value);
}

/**
 * @param {{points: Pick<ReturnType<typeof createSnapIndex>['points'], 'nearest'>, shapes: Pick<ReturnType<typeof createSnapIndex>['shapes'], 'query'>}} index
 * @param {Coordinates} point
 * @param {number} tolerance
 * @param {Set<string>} enabled
 * @param {Point2[]} construction
 * @param {number} gridStep
 * @returns {SnapPoint | null}
 */
export function snapAt(
    index: {
        points: Pick<ReturnType<typeof createSnapIndex>['points'], 'nearest'>;
        shapes: Pick<ReturnType<typeof createSnapIndex>['shapes'], 'query'>;
    },
    point: Coordinates,
    tolerance: number,
    enabled: Set<string>,
    construction: Point2[],
    gridStep: number,
): SnapPoint | null {
    let best = index.points.nearest(
        point,
        tolerance,
        (entry) => entry.point,
        (entry) => enabled.has(entry.kind),
        { tie_key: (entry) => priority.indexOf(entry.kind) },
    );
    let distance = best ? G.dist(best.point, point) : tolerance;
    /** @param {Coordinates} candidate @param {string} kind */
    const offer = (candidate: Coordinates, kind: string) => {
        const next = G.dist(candidate, point);
        if (next <= distance && (!best || next < distance)) {
            best = { point: candidate, kind };
            distance = next;
        }
    };
    if (enabled.has('Ends')) for (const candidate of construction) offer(candidate, 'Ends');
    let shapes;
    if (enabled.has('Intersections') && distance > 0) {
        const seen = new Set();
        shapes = index.shapes.query(queryBox(point, distance)).filter((shape) => {
            if (shape instanceof SnapCurve) {
                const target = shape.nearest(point);
                return G.dist(target, point) <= distance + 1e-9;
            }
            const key = JSON.stringify(shape);
            if (seen.has(key)) return false;
            seen.add(key);
            const target = S.nearest_shapes_point([shape], point);
            return !target || G.dist(target, point) <= distance + 1e-9;
        });
        for (const candidate of S.intersections(shapes)) offer(candidate, 'Intersections');
    }
    const origin = construction.at(-1);
    if (origin && (enabled.has('Tangents') || enabled.has('Perpendicular'))) {
        for (const shape of index.shapes.query(queryBox(point, distance)))
            directionalSnaps(shape, origin, enabled, offer);
    }
    if (!best && enabled.has('Nearest')) {
        const candidate = S.nearest_shapes_point(shapes ?? index.shapes.query(queryBox(point, tolerance)), point);
        if (candidate) offer(candidate, 'Nearest');
    }
    if (!best && enabled.has('Grid') && Number.isFinite(gridStep) && gridStep > 0)
        best = { point: point.map((value) => gridRound(value / gridStep) * gridStep), kind: 'Grid' };
    return best;
}
