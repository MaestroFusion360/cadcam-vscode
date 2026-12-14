// @ts-check
// Port of the line/arc face construction in MiniCAD app/core/geometry/regions.py.
import { L } from '../i18n.js';
import { Geometry as G } from './geometry.js';
import { Snapping } from '../snapping/snapping.js';

function splitBoundaries(segments) {
    const parameters = segments.map(() => new Set([0, 1]));
    const boxes = segments.map((segment) =>
        new G.Contour([
            [...segment.start, segment.bulge],
            [...segment.end, 0],
        ]).bounds(),
    );
    const spatial = new Snapping.SpatialIndex(boxes.keys(), (index) => boxes[index]);
    segments.forEach((first, i) => {
        const [x0, y0, x1, y1] = boxes[i];
        const eps = G.JOIN_TOL;
        for (const j of spatial.query([x0 - eps, y0 - eps, x1 + eps, y1 + eps])) {
            if (j >= i) continue;
            const second = segments[j];
            const points = [
                ...G.segment_intersections(first, second),
                first.start,
                first.end,
                second.start,
                second.end,
            ];
            for (const index of [i, j]) {
                for (const point of points) {
                    const segment = segments[index];
                    const t = G.segment_parameter(segment, point);
                    if (t >= -1e-9 && t <= 1 + 1e-9 && G.dist(G.segment_point(segment, t), point) <= eps)
                        parameters[index].add(Math.max(0, Math.min(1, t)));
                }
            }
        }
    });
    const nodes = new G.Nodes(G.JOIN_TOL);
    const seen = new Set();
    const edges = [];
    segments.forEach((segment, index) => {
        const values = [...parameters[index]].sort((a, b) => a - b);
        for (let i = 1; i < values.length; i += 1) {
            if (values[i] - values[i - 1] <= 1e-6) continue;
            const part = G.segment_slice(segment, values[i - 1], values[i]);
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

function boundedFaces(segments) {
    let edges = splitBoundaries(segments);
    for (;;) {
        const degrees = new Map();
        for (const { start, end } of edges) {
            degrees.set(start, (degrees.get(start) ?? 0) + 1);
            degrees.set(end, (degrees.get(end) ?? 0) + 1);
        }
        const kept = edges.filter(({ start, end }) => degrees.get(start) > 1 && degrees.get(end) > 1);
        if (kept.length === edges.length) break;
        edges = kept;
    }

    const directed = [];
    const around = new Map();
    for (const { start, end, part } of edges) {
        for (const [source, segment] of [
            [start, part],
            [end, part.flipped()],
        ]) {
            const siblings = around.get(source) ?? [];
            around.set(source, siblings);
            const [dx, dy] = G.sub(segment.end, segment.start);
            const angle = G.mod(Math.atan2(dy, dx) - 2 * Math.atan(segment.bulge), G.TAU);
            siblings.push({ angle, index: directed.length });
            directed.push(segment);
        }
    }
    const previous = [];
    for (const siblings of around.values()) {
        siblings.sort((a, b) => a.angle - b.angle);
        siblings.forEach(({ index }, position) => {
            previous[index] = siblings[(position - 1 + siblings.length) % siblings.length].index;
        });
    }
    const visited = new Set();
    const faces = [];
    for (const initial of directed.keys()) {
        if (visited.has(initial)) continue;
        let current = initial;
        const vertices = [];
        while (!visited.has(current)) {
            visited.add(current);
            const segment = directed[current];
            vertices.push([...segment.start, segment.bulge]);
            current = previous[current ^ 1];
        }
        if (current !== initial || vertices.length < 2) continue;
        const face = new G.Contour(vertices, true);
        if (face.signed_area() > 1e-9) faces.push(face);
    }
    return faces;
}

/** @param {readonly number[]} point */
function containsPoint(contour, point) {
    const [x, y] = point;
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
export function hatchRegion(segments, point) {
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
            containsPoint(outer, face.vertices[0]) &&
            !face.vertices.some((a) => outer.vertices.some((b) => G.dist(a.slice(0, 2), b.slice(0, 2)) <= G.JOIN_TOL)),
    );
    const holes = children.filter(
        (face) => !children.some((other) => other !== face && containsPoint(other, face.vertices[0])),
    );
    return [outer, ...holes];
}
