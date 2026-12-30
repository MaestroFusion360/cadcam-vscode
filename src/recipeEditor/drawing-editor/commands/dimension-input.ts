// MiniCAD app/ui/operations/dimension_input.py and app/core/dimensions.py.
import type { CommandInputs, CommandSession } from '../types.js';
import type { Point2 } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { lineSector } from '../geometry/dimension-links.js';
import { element } from '../../shared/core/dom.js';
import { L } from '../i18n.js';

type RadialSource = { center: Point2; radius: number; dim: 'diameter' | 'radius'; measured: number };
type RadialGeometry = { dim: 'diameter' | 'radius'; a: Point2; b: Point2; p: Point2; measured: number };
type AngularGeometry = { dim: 'angular'; center: Point2; a: Point2; b: Point2; p: Point2; measured: number };

const { add, sub, mul, dist } = G;
/** @param {string} mode */
export const angularMode = (mode: string) => mode === 'Angular dimension' || mode === 'Three-point dimension';
/** @param {string} mode */
export const radialMode = (mode: string) => mode === 'Diameter dimension' || mode === 'Radius dimension';

/**
 * @param {CommandSession} session
 * @returns {RadialSource | undefined}
 */
export function radialSource(session: CommandSession): RadialSource | undefined {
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
 * @param {CommandSession} session
 * @param {Point2} p
 * @returns {AngularGeometry}
 */
export function angularGeometry(session: CommandSession, p: Point2): AngularGeometry {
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
 * @returns {import("../types.js").DimensionShape}
 */
export function placedDimension(
    session: CommandSession,
    inputs: CommandInputs,
    p: Point2,
): import('../types.js').DimensionShape {
    const source = radialSource(session);
    /** @type {RadialGeometry | AngularGeometry | {a:Point2,b:Point2,p:Point2,dim:"horizontal"|"vertical"|"aligned",measured:number}} */
    let geometry:
        | RadialGeometry
        | AngularGeometry
        | { a: Point2; b: Point2; p: Point2; dim: 'horizontal' | 'vertical' | 'aligned'; measured: number };
    if (source) {
        const { center, radius, dim, measured } = source;
        if (dist(center, p) < 1e-9) throw Error(L('Place the dimension away from the center or vertex'));
        const rim = add(center, mul(G.unit(sub(p, center)), radius));
        geometry = { dim, a: center, b: rim, p, measured };
    } else if (angularMode(session.mode)) geometry = angularGeometry(session, p);
    else {
        const [a, b] = session.points;
        const dim = projection(session.mode, a, b, p);
        const measured =
            dim === 'horizontal' ? Math.abs(a[0] - b[0]) : dim === 'vertical' ? Math.abs(a[1] - b[1]) : dist(a, b);
        if (measured < 1e-9) throw Error(L('Dimension must have a nonzero measured length'));
        geometry = { a, b, p, dim, measured };
    }
    const { measured, ...shape } = geometry;
    const fields = inputs.dimensionFields(measured, shape.dim);
    if (!(fields.height > 0)) throw Error(L('Use a positive text height'));
    const shelfElbow = [p[0], p[1]] as Point2;
    const annotation = fields.annotation?.shelf_direction
        ? { ...fields.annotation, shelf_elbow: shelfElbow }
        : fields.annotation;
    const sources = session.picks.map(({ entity, index }) => ({ id: entity.id, index }));
    return {
        ...fields,
        ...(annotation ? { annotation } : {}),
        ...shape,
        kind: 'dimension',
        ...(sources.length ? { sources } : {}),
    };
}

/** @param {string} mode @param {Point2} a @param {Point2} b @param {Point2} p */
export function projection(mode: string, a: Point2, b: Point2, p: Point2) {
    if (mode === 'Aligned dimension') return 'aligned';
    if (mode === 'Horizontal dimension') return 'horizontal';
    if (mode === 'Vertical dimension') return 'vertical';
    if (element('dimension-projection').value === 'aligned') return 'aligned';
    const dx = Math.abs(a[0] - b[0]),
        dy = Math.abs(a[1] - b[1]);
    if (dx < 1e-9) return 'vertical';
    if (dy < 1e-9) return 'horizontal';
    const [x, y] = sub(p, mul(add(a, b), 0.5));
    return Math.abs(x) * dy > Math.abs(y) * dx ? 'vertical' : 'horizontal';
}
/** @param {CommandSession} session */
export function dimensionReady(session: CommandSession) {
    if (session.mode === 'Angular dimension') return session.picks.length === 2;
    if (session.mode === 'Three-point dimension') return session.points.length === 3;
    return !!radialSource(session) || session.points.length === 2;
}

/** @param {import('../types.js').DimensionShape} entity @param {Point2} p */
export function moveDimension(entity: import('../types.js').DimensionShape, p: Point2) {
    if (entity.dim === 'radius' || entity.dim === 'diameter') {
        if (dist(entity.a, p) < 1e-9) throw Error(L('Place the dimension away from the center or vertex'));
        entity.b = add(entity.a, mul(G.unit(sub(p, entity.a)), dist(entity.a, entity.b)));
    }
    if (entity.dim === 'angular' && dist(entity.center, p) < 1e-9)
        throw Error(L('Place the dimension away from the center or vertex'));
    entity.p = p;
    delete entity.textPosition;
    delete entity.textAngle;
    if (entity.annotation) {
        if (entity.annotation.shelf_direction) entity.annotation.shelf_elbow = [p[0], p[1]];
        else delete entity.annotation.shelf_elbow;
    }
}
