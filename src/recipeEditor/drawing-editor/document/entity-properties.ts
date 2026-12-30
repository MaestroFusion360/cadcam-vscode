import { axisType } from '../geometry/centerlines.js';
import type { DrawingEntity, EntityGeometry } from '../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { L } from '../i18n.js';

type ShapeFieldKind = 'length' | 'angle';
type ShapeField = { key: string; label: string; kind: ShapeFieldKind };
type ShapeProperties = {
    title: string;
    fields: ShapeField[];
    read: (entity: DrawingEntity) => Record<string, number>;
    apply: (target: DrawingEntity, changes: Record<string, number>) => void;
};

/** @param {string} key @param {string} label @returns {ShapeField} */
const angle = (key: string, label: string): ShapeField => ({ key, label, kind: 'angle' });
/** @param {string} key @param {string} label @returns {ShapeField} */
const length = (key: string, label: string): ShapeField => ({ key, label, kind: 'length' });

/**
 * @param {number | undefined} value
 * @param {string} [message]
 * @returns {number}
 */
function finite(value: number | undefined, message: string = 'Enter a value.'): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw Error(L(message));
    return value;
}

/**
 * Semantic editors for native primitives. Rectangle detection is geometric,
 * so rectangles created as LWPOLYLINE entities remain editable after a DXF
 * round trip and after rotation or mirroring.
 * @param {DrawingEntity} entity
 * @param {EntityGeometry} entities
 * @returns {ShapeProperties | null}
 */
export function shapeProperties(entity: DrawingEntity, entities: EntityGeometry): ShapeProperties | null {
    if (entity.kind === 'circle' && entity.vertices) {
        let circle;
        try {
            circle = G.circle_geometry(entities.contour(entity));
        } catch {
            return null;
        }
        if (!circle) return null;
        const [center, radius] = circle;
        const centerX = finite(center[0], 'Invalid document');
        const centerY = finite(center[1], 'Invalid document');
        return {
            title: 'Circle properties',
            fields: [length('x', 'X'), length('y', 'Y'), length('radius', 'Radius')],
            read: () => ({ x: centerX, y: centerY, radius }),
            apply: (target, changes) => {
                if (target.kind !== 'circle') throw Error(L('Invalid document'));
                const x = finite(changes.x ?? centerX);
                const y = finite(changes.y ?? centerY);
                const r = finite(changes.radius ?? radius);
                if (!(r > G.TOL)) throw Error(L('Circle radius must be positive'));
                Object.assign(target, entities.makeCircle([x, y], r));
            },
        };
    }
    if (entity.kind === 'arc' && entity.vertices) {
        let arc;
        try {
            const [part] = [...entities.contour(entity).segments()];
            if (!part || Math.abs(part.bulge) <= 1e-12) return null;
            arc = G.arc_from_bulge(part.start, part.end, part.bulge);
        } catch {
            return null;
        }
        const center = arc.center;
        const radius = arc.radius;
        const startAngle = G.degrees(arc.start_angle);
        const sweep = G.degrees(arc.sweep);
        return {
            title: 'Arc properties',
            fields: [
                length('x', 'X'),
                length('y', 'Y'),
                length('radius', 'Radius'),
                angle('start', 'Start angle'),
                angle('sweep', 'Sweep'),
            ],
            read: () => ({ x: center[0], y: center[1], radius, start: startAngle, sweep }),
            apply: (target, changes) => {
                if (target.kind !== 'arc') throw Error(L('Invalid document'));
                const x = finite(changes.x ?? center[0]);
                const y = finite(changes.y ?? center[1]);
                const r = finite(changes.radius ?? radius);
                const start = finite(changes.start ?? startAngle);
                const turn = finite(changes.sweep ?? sweep);
                if (!(r > G.TOL)) throw Error(L('Use a positive radius and a nonzero sweep smaller than 360 degrees'));
                if (!turn || Math.abs(turn) >= 360)
                    throw Error(L('Use a positive radius and a nonzero sweep smaller than 360 degrees'));
                if (
                    changes.radius === undefined &&
                    changes.start === undefined &&
                    changes.sweep === undefined &&
                    target.vertices
                ) {
                    const dx = x - center[0];
                    const dy = y - center[1];
                    target.vertices = target.vertices.map((vertex) => [
                        vertex[0] + dx,
                        vertex[1] + dy,
                        vertex[2],
                    ]) as typeof target.vertices;
                    return;
                }
                Object.assign(target, entities.makeArc([x, y], r, G.radians(start), G.radians(turn)));
            },
        };
    }
    if (entity.kind === 'line' && entity.vertices && entity.vertices.length === 2) {
        const [first, second] = entity.vertices;
        if (!first || !second) return null;
        const startX = finite(first[0], 'Invalid document');
        const startY = finite(first[1], 'Invalid document');
        const endX = finite(second[0], 'Invalid document');
        const endY = finite(second[1], 'Invalid document');
        const dx = endX - startX;
        const dy = endY - startY;
        const lengthValue = Math.hypot(dx, dy);
        const angleValue = G.degrees(Math.atan2(dy, dx));
        return {
            title: 'Line properties',
            fields: [length('x', 'X'), length('y', 'Y'), length('length', 'Length'), angle('angle', 'Angle')],
            read: () => ({ x: startX, y: startY, length: lengthValue, angle: angleValue }),
            apply: (target, changes) => {
                if (target.kind !== 'line') throw Error(L('Invalid document'));
                const x = finite(changes.x ?? startX);
                const y = finite(changes.y ?? startY);
                const lineLength = finite(changes.length ?? lengthValue);
                const turn = finite(changes.angle ?? angleValue);
                if (!(lineLength > G.TOL)) throw Error(L('Use a positive finite line length'));
                if (changes.length === undefined && changes.angle === undefined) {
                    const moveX = x - startX;
                    const moveY = y - startY;
                    target.vertices = target.vertices.map((vertex) => [
                        vertex[0] + moveX,
                        vertex[1] + moveY,
                        vertex[2],
                    ]) as typeof target.vertices;
                    return;
                }
                const radians = G.radians(turn);
                const end = [x + lineLength * Math.cos(radians), y + lineLength * Math.sin(radians)];
                Object.assign(target, entities.segmentEntity(new G.Segment([x, y], end)));
                if (target.centerline) target.centerline = axisType(lineLength);
            },
        };
    }
    if ((entity.kind === 'polyline' || entity.kind === 'rectangle') && entity.closed && entity.vertices.length === 4) {
        const frame = G.rectangle_frame(entity.vertices);
        if (!frame) return null;
        const [corner, width, height, angleValue] = frame;
        const cornerX = finite(corner[0], 'Invalid document');
        const cornerY = finite(corner[1], 'Invalid document');
        return {
            title: 'Rectangle properties',
            fields: [
                length('x', 'X'),
                length('y', 'Y'),
                length('width', 'Width'),
                length('height', 'Height'),
                angle('angle', 'Angle'),
            ],
            read: () => ({ x: cornerX, y: cornerY, width, height, angle: angleValue }),
            apply: (target, changes) => {
                if (target.kind !== 'polyline' && target.kind !== 'rectangle') throw Error(L('Invalid document'));
                const x = finite(changes.x ?? cornerX);
                const y = finite(changes.y ?? cornerY);
                const w = finite(changes.width ?? width);
                const h = finite(changes.height ?? height);
                const turn = finite(changes.angle ?? angleValue);
                if (changes.width === undefined && changes.height === undefined && changes.angle === undefined) {
                    const moveX = x - cornerX;
                    const moveY = y - cornerY;
                    target.vertices = target.vertices.map((vertex) => [
                        vertex[0] + moveX,
                        vertex[1] + moveY,
                        vertex[2],
                    ]) as typeof target.vertices;
                    return;
                }
                const corners = G.rectangle_vertices([x, y], w, h, turn);
                const shape = entities.contourEntity(
                    new G.Contour(
                        corners.map((point) => [point[0], point[1], 0]),
                        true,
                    ),
                    target.kind === 'rectangle' ? 'rectangle' : 'polyline',
                );
                Object.assign(target, shape);
            },
        };
    }
    if (entity.kind === 'ellipse') {
        const center = entity.center;
        const width = Math.hypot(entity.major[0], entity.major[1]);
        const height = width * entity.ratio;
        const angleValue = G.degrees(Math.atan2(entity.major[1], entity.major[0]));
        return {
            title: 'Ellipse properties',
            fields: [
                length('x', 'X'),
                length('y', 'Y'),
                length('width', 'Width'),
                length('height', 'Height'),
                angle('angle', 'Angle'),
            ],
            read: () => ({ x: center[0], y: center[1], width, height, angle: angleValue }),
            apply: (target, changes) => {
                if (target.kind !== 'ellipse') throw Error(L('Invalid document'));
                const x = finite(changes.x ?? center[0]);
                const y = finite(changes.y ?? center[1]);
                let w = finite(changes.width ?? width);
                let h = finite(changes.height ?? height);
                let turn = finite(changes.angle ?? angleValue);
                if (!(w > 0 && h > 0)) throw Error(L('Ellipse axes must have nonzero length'));
                if (changes.width === undefined && changes.height === undefined && changes.angle === undefined) {
                    target.center = [x, y];
                    return;
                }
                const current = G.unit(entity.major);
                const swapped = h > w;
                if (swapped) {
                    [w, h] = [h, w];
                    turn += 90;
                }
                const radians = G.radians(turn);
                target.center = [x, y];
                target.major =
                    changes.angle === undefined && !swapped
                        ? [current[0] * w, current[1] * w]
                        : [w * Math.cos(radians), w * Math.sin(radians)];
                target.ratio = h / w;
            },
        };
    }
    if (entity.kind === 'point') {
        const point = entity.p;
        return {
            title: 'Point properties',
            fields: [length('x', 'X'), length('y', 'Y')],
            read: () => ({ x: point[0], y: point[1] }),
            apply: (target, changes) => {
                if (target.kind !== 'point') throw Error(L('Invalid document'));
                target.p = [finite(changes.x ?? point[0]), finite(changes.y ?? point[1])];
            },
        };
    }
    if (entity.kind === 'xline') {
        const point = entity.p;
        const angleValue = G.degrees(Math.atan2(entity.direction[1], entity.direction[0]));
        return {
            title: 'XLine properties',
            fields: [length('x', 'X'), length('y', 'Y'), angle('angle', 'Angle')],
            read: () => ({ x: point[0], y: point[1], angle: angleValue }),
            apply: (target, changes) => {
                if (target.kind !== 'xline') throw Error(L('Invalid document'));
                target.p = [finite(changes.x ?? point[0]), finite(changes.y ?? point[1])];
                if (changes.angle !== undefined) {
                    const turn = G.radians(finite(changes.angle));
                    target.direction = G.unit([Math.cos(turn), Math.sin(turn)]);
                }
            },
        };
    }
    return null;
}
