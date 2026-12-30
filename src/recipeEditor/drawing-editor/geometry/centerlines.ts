import type { Shape, ContourShape, DrawingStore, DrawingEntity } from '../types.js';
import { Geometry as G } from './geometry.js';
import { L } from '../i18n.js';
// One full DASHDOT period, as in MiniCAD. Shorter axes use a continuous stroke.
/** @param {number} length @returns {"DASHDOT" | "CONTINUOUS"} */
export function axisType(length: number): 'DASHDOT' | 'CONTINUOUS' {
    return length >= 19.5 ? 'DASHDOT' : 'CONTINUOUS';
}
/** @param {Shape} shape @returns {ContourShape[]} */
export function axes(shape: Shape): ContourShape[] {
    if (!shape.vertices) return [];
    const points = shape.vertices;
    let x = 0,
        y = 0;
    const xs = points.map((p) => p[0]),
        ys = points.map((p) => p[1]);
    for (const p of points) {
        x += p[0] / points.length;
        y += p[1] / points.length;
    }
    if (shape.kind === 'circle') {
        const circle = G.circle_geometry(new G.Contour(points, true));
        if (!circle) return [];
        const [center, r] = circle;
        if (center[0] === undefined || center[1] === undefined) return [];
        x = center[0];
        y = center[1];
        xs.splice(0, xs.length, x - r, x + r);
        ys.splice(0, ys.length, y - r, y + r);
    }
    /** @param {number} a @param {number} b @param {number} c @param {number} e @returns {ContourShape} */
    const axis = (a: number, b: number, c: number, e: number): ContourShape => ({
        kind: 'line',
        vertices: [
            [a, b, 0],
            [c, e, 0],
        ],
        closed: false,
        centerline: axisType(Math.hypot(c - a, e - b)),
    });
    return [axis(Math.min(...xs) - 2, y, Math.max(...xs) + 2, y), axis(x, Math.min(...ys) - 2, x, Math.max(...ys) + 2)];
}
/** @param {DrawingStore} store @param {DrawingEntity} source */
export function addAxes(store: DrawingStore, source: DrawingEntity) {
    if (!store.editable(source)) throw Error(L('The circle layer is locked or hidden'));
    for (const axis of axes(source)) {
        const [a, b] = axis.vertices;
        const k = a[0] === b[0] ? 0 : 1;
        const tolerance = Math.max(1e-6, G.dist(a, b) * 0.05);
        const duplicate = store.entities().find((line) => {
            if (line.kind !== 'line' || line.layer !== source.layer || (!line.centerline && !line.dashdot))
                return false;
            const [u, v] = line.vertices;
            return (
                Math.abs(u[k] - a[k]) <= 1e-6 &&
                Math.abs(v[k] - a[k]) <= 1e-6 &&
                Math.hypot(u[0] + v[0] - a[0] - b[0], u[1] + v[1] - a[1] - b[1]) <= 2 * tolerance
            );
        });
        if (!duplicate) store.put(axis, source.layer);
        else if (duplicate.kind === 'line') {
            store.touch(duplicate.id);
            duplicate.vertices = axis.vertices;
            duplicate.centerline = axis.centerline;
            delete duplicate.dashdot;
        }
    }
}
