import { required } from '../document/required.js';
// Port of the line/arc face construction in MiniCAD app/core/geometry/regions.py.
import { L } from '../i18n.js';
import { Geometry as G } from './geometry.js';
import { Snapping } from '../snapping/snapping.js';

type Segment = InstanceType<typeof G.Segment>;
type Contour = InstanceType<typeof G.Contour>;
type Bounds2 = import('../../types.js').Bounds2;
type Edge = { start: number; end: number; part: Segment };

/** @param {Segment[]} segments */
function splitBoundaries(segments: Segment[]) {
    /** @type {Set<number>[]} */
    const parameters: Set<number>[] = segments.map(() => new Set([0, 1]));
    /** @type {Bounds2[]} */
    const boxes: Bounds2[] = segments.map((segment) => {
        const [minX, minY, maxX, maxY] = new G.Contour([
            [...segment.start, segment.bulge],
            [...segment.end, 0],
        ]).bounds();
        return [minX, minY, maxX, maxY];
    });
    const spatial = new Snapping.SpatialIndex(boxes.keys(), (index) => required(boxes[index]));
    segments.forEach((first, i) => {
        const [x0, y0, x1, y1] = required(boxes[i]);
        const eps = G.JOIN_TOL;
        for (const j of spatial.query([x0 - eps, y0 - eps, x1 + eps, y1 + eps])) {
            if (j >= i) continue;
            const second = required(segments[j]);
            const points = [
                ...G.segment_intersections(first, second),
                first.start,
                first.end,
                second.start,
                second.end,
            ];
            for (const index of [i, j]) {
                for (const point of points) {
                    const segment = required(segments[index]);
                    const t = G.segment_parameter(segment, point);
                    if (t >= -1e-9 && t <= 1 + 1e-9 && G.dist(G.segment_point(segment, t), point) <= eps)
                        required(parameters[index]).add(Math.max(0, Math.min(1, t)));
                }
            }
        }
    });
    const nodes = new G.Nodes(G.JOIN_TOL);
    /** @type {Set<string>} */
    const seen: Set<string> = new Set();
    /** @type {Edge[]} */
    const edges: Edge[] = [];
    segments.forEach((segment, index) => {
        const values = [...required(parameters[index])].sort((a, b) => a - b);
        for (let i = 1; i < values.length; i += 1) {
            if (required(values[i]) - required(values[i - 1]) <= 1e-6) continue;
            const part = G.segment_slice(segment, required(values[i - 1]), required(values[i]));
            const start = nodes.node(part.start);
            const end = nodes.node(part.end);
            if (start === end) continue;
            const bulge = start < end ? part.bulge : -part.bulge;
            const key = `${Math.min(start, end)},${Math.max(start, end)},${bulge.toFixed(10)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            edges.push({ start, end, part });
        }
    });
    return edges;
}

/** @param {Segment[]} segments */
function boundedFaces(segments: Segment[]) {
    let edges = splitBoundaries(segments);
    for (;;) {
        /** @type {Map<number, number>} */
        const degrees: Map<number, number> = new Map();
        for (const { start, end } of edges) {
            degrees.set(start, (degrees.get(start) ?? 0) + 1);
            degrees.set(end, (degrees.get(end) ?? 0) + 1);
        }
        const kept = edges.filter(({ start, end }) => (degrees.get(start) ?? 0) > 1 && (degrees.get(end) ?? 0) > 1);
        if (kept.length === edges.length) break;
        edges = kept;
    }

    /** @type {Segment[]} */
    const directed: Segment[] = [];
    /** @type {Map<number, { angle: number, index: number }[]>} */
    const around: Map<number, { angle: number; index: number }[]> = new Map();
    for (const { start, end, part } of edges) {
        /** @type {[number, Segment][]} */
        const directions: [number, Segment][] = [
            [start, part],
            [end, part.flipped()],
        ];
        for (const [source, segment] of directions) {
            const siblings = around.get(source) ?? [];
            around.set(source, siblings);
            const [dx, dy] = G.sub(segment.end, segment.start);
            const angle = G.mod(Math.atan2(dy, dx) - 2 * Math.atan(segment.bulge), G.TAU);
            siblings.push({ angle, index: directed.length });
            directed.push(segment);
        }
    }
    /**
     * @type {number[]}
     */
    const previous: number[] = [];
    for (const siblings of around.values()) {
        siblings.sort((a, b) => a.angle - b.angle);
        siblings.forEach(({ index }, position) => {
            previous[index] = required(siblings[(position - 1 + siblings.length) % siblings.length]).index;
        });
    }
    /** @type {Set<number>} */
    const visited: Set<number> = new Set();
    /** @type {Contour[]} */
    const faces: Contour[] = [];
    for (const initial of directed.keys()) {
        if (visited.has(initial)) continue;
        let current = initial;
        const vertices = [];
        while (!visited.has(current)) {
            visited.add(current);
            const segment = required(directed[current]);
            vertices.push([...segment.start, segment.bulge]);
            current = required(previous[current ^ 1]);
        }
        if (current !== initial || vertices.length < 2) continue;
        const face = new G.Contour(vertices, true);
        if (face.signed_area() > 1e-9) faces.push(face);
    }
    return faces;
}

/**
 * @param {Contour} contour
 * @param {readonly number[]} point
 */
export function containsPoint(contour: Contour, point: readonly number[]) {
    const x = required(point[0]),
        y = required(point[1]);
    let winding = 0;
    for (const segment of contour.segments()) {
        if (Math.abs(segment.bulge) <= 1e-12) {
            const [ax, ay] = segment.start;
            const [bx, by] = segment.end;
            if (ay > y !== by > y && ax + ((bx - ax) * (y - ay)) / (by - ay) > x) winding += Math.sign(by - ay);
            continue;
        }
        const arc = G.arc_from_bulge(segment.start, segment.end, segment.bulge);
        const [cx, cy] = arc.center;
        const square = arc.radius ** 2 - (y - cy) ** 2;
        if (square <= 0) continue;
        const radiusX = Math.sqrt(square);
        for (const crossing of [cx - radiusX, cx + radiusX]) {
            if (crossing <= x) continue;
            const t = G.segment_parameter(segment, [crossing, y]);
            const direction = Math.sign((crossing - cx) * arc.sweep);
            if (t < -1e-9 || t > 1 + 1e-9 || (t < 1e-9 && direction < 0) || (t > 1 - 1e-9 && direction > 0)) continue;
            winding += direction;
        }
    }
    return winding !== 0;
}

/**
 * @param {InstanceType<typeof G.Segment>[]} segments
 * @param {readonly number[]} point
 */
export function hatchRegion(segments: InstanceType<typeof G.Segment>[], point: readonly number[]) {
    const faces = boundedFaces(segments);
    const containing = faces
        .filter((face) => containsPoint(face, point))
        .sort((a, b) => a.signed_area() - b.signed_area());
    const outer = containing[0];
    if (!outer) throw Error(L('Select a closed contour first'));
    const children = faces.filter(
        (face) =>
            face !== outer &&
            !containsPoint(face, point) &&
            containsPoint(outer, required(face.vertices[0])) &&
            !face.vertices.some((a) => outer.vertices.some((b) => G.dist(a.slice(0, 2), b.slice(0, 2)) <= G.JOIN_TOL)),
    );
    const holes = children.filter(
        (face) => !children.some((other) => other !== face && containsPoint(other, required(face.vertices[0]))),
    );
    return [outer, ...holes];
}
