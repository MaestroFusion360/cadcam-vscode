// MiniCAD app/ui/operations/dimension_input.py and app/core/dimensions.py.
/** @import { CommandInputs, CommandSession, DrawingHit } from '../types.js' */
/** @import { Point2 } from '../../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { L } from '../i18n.js';

/** @typedef {{ center: Point2, radius: number, dim: 'diameter' | 'radius', measured: number }} RadialSource */
/** @typedef {{ dim: 'diameter' | 'radius', a: Point2, b: Point2, p: Point2, measured: number }} RadialGeometry */
/** @typedef {{ dim: 'angular', center: Point2, a: Point2, b: Point2, p: Point2, measured: number }} AngularGeometry */

const { add, sub, mul, dist, mod, TAU } = G;
/** @param {string} mode */
export const angularMode = (mode) => mode === 'Angular dimension' || mode === 'Three-point dimension';
/** @param {string} mode */
export const radialMode = (mode) => mode === 'Diameter dimension' || mode === 'Radius dimension';

/**
 * @param {CommandSession} session
 * @returns {RadialSource | undefined}
 */
export function radialSource(session) {
    const pick = session.picks[0];
    const segment = pick?.segment;
    if (!segment || !segment.bulge) return;
    const { start, end, bulge } = segment;
    const { center, radius } = G.arc_from_bulge(start, end, bulge);
    const diameter =
        session.mode === 'Diameter dimension' || (session.mode === 'Dimension' && pick?.entity.kind === 'circle');
    return {
        center: [center[0], center[1]],
        radius,
        dim: diameter ? 'diameter' : 'radius',
        measured: diameter ? 2 * radius : radius,
    };
}

/**
 * @param {DrawingHit[]} picks
 * @param {Point2} p
 * @returns {[Point2, Point2, Point2]}
 */
function lineSector(picks, p) {
    const [first, second] = picks.map((pick) => pick.segment);
    if (!first || !second) throw Error(L('Pick a straight edge'));
    const center = G.line_intersection(first.start, first.end, second.start, second.end);
    if (!center) throw Error(L('The lines must not be parallel or coincident'));
    /** @param {readonly number[]} v */
    const direction = (v) => mod(Math.atan2(v[1], v[0]), TAU);
    const rays = [first, second]
        .flatMap((line) => {
            const v = sub(line.end, line.start);
            return [v, mul(v, -1)];
        })
        .sort((a, b) => direction(a) - direction(b));
    const pointer = direction(sub(p, center));
    const index = rays.findIndex(
        (ray, i) =>
            mod(pointer - direction(ray), TAU) <= mod(direction(rays[(i + 1) % 4]) - direction(ray), TAU) + 1e-12,
    );
    return [center, add(center, rays[index]), add(center, rays[(index + 1) % 4])];
}

/**
 * @param {CommandSession} session
 * @param {Point2} p
 * @returns {AngularGeometry}
 */
export function angularGeometry(session, p) {
    const [center, a, b] = session.picks.length ? lineSector(session.picks, p) : session.points;
    const u = sub(a, center),
        v = sub(b, center);
    if (dist(center, p) < 1e-9) throw Error(L('Place the dimension away from the center or vertex'));
    if (Math.abs(G.cross(u, v)) <= 1e-9 * dist(center, a) * dist(center, b))
        throw Error(L('Choose two non-collinear rays'));
    const angle = Math.atan2(G.cross(u, v), G.dot(u, v));
    return {
        dim: 'angular',
        center,
        a: angle > 0 ? a : b,
        b: angle > 0 ? b : a,
        p,
        measured: Math.abs(G.degrees(angle)),
    };
}

/**
 * @param {CommandSession} session
 * @param {CommandInputs} inputs
 * @param {Point2} p
 * @returns {import("../types.js").Shape}
 */
export function placedDimension(session, inputs, p) {
    const source = radialSource(session);
    /** @type {RadialGeometry | AngularGeometry} */
    let geometry;
    if (source) {
        const { center, radius, dim, measured } = source;
        if (dist(center, p) < 1e-9) throw Error(L('Place the dimension away from the center or vertex'));
        const rim = add(center, mul(G.unit(sub(p, center)), radius));
        geometry = { dim, a: center, b: rim, p, measured };
    } else geometry = angularGeometry(session, p);
    const { measured, ...shape } = geometry;
    const fields = inputs.dimensionFields(measured, shape.dim);
    if (!(fields.height > 0)) throw Error(L('Use a positive text height'));
    return { ...fields, ...shape, kind: 'dimension' };
}
