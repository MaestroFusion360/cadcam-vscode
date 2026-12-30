import { axisType } from '../geometry/centerlines.js';
import { required } from '../document/required.js';

type Point2 = import('../../types.js').Point2;
type PointMap = import('../../types.js').PointMap;
type Bounds2 = import('../../types.js').Bounds2;

type Shape = import('../types.js').Shape;
type ContourShape = import('../types.js').ContourShape;
type ContourKind = import('../types.js').ContourKind;
type EntitySpec = import('../types.js').EntitySpec;
type DrawingEntity = import('../types.js').DrawingEntity;
type DrawingReference = import('../types.js').DrawingReference;

import { Geometry as G } from '../geometry/geometry.js';
import { dimensionParts } from '../geometry/dimension.js';
import { inscriptionWidth } from '../geometry/text-metrics.js';
import { gostText } from '../geometry/gost.js';
import { primitivePath, symbolDrawing } from '../geometry/symbols.js';
import { displayText, wrapText } from '../geometry/text.js';
import { clone, clamp, rotate, to3d, vectorAngle } from '../../shared/core/math.js';
import { clampedCubicKnots } from '../geometry/spline-knots.js';
import { L, template } from '../i18n.js';
import { leaderDrawing } from './leader-shape.js';

const { add, sub, mul, mod, radians, dist, TAU } = G;

/** @param {Point2[]} points @returns {Extract<Shape,{kind:'spline'}>} */
export function splineEntity(points: Point2[]): Extract<Shape, { kind: 'spline' }> {
    if (points.length < 4) throw Error(L('Invalid document'));
    return { kind: 'spline', points: points as [Point2, Point2, Point2, Point2, ...Point2[]] };
}

// Text metrics belong to the drawing surface, so the surface supplies the
// measurement primitive instead of the entity model reaching for a canvas.
/**
 * @param {{ measureLine: (text: string, height: number) => number }} options
 */
export function createEntityGeometry({ measureLine }: { measureLine: (text: string, height: number) => number }) {
    /**
     * @param {{ vertices?: readonly (readonly number[])[], closed?: boolean }} entity
     */
    function contour(entity: { vertices?: readonly (readonly number[])[]; closed?: boolean }) {
        return new G.Contour(entity.vertices ?? [], entity.closed);
    }

    /**
     * @param {InstanceType<typeof G.Contour>} contourValue
     * @param {ContourKind} [kind]
     * @returns {ContourShape}
     */
    function contourEntity(contourValue: InstanceType<typeof G.Contour>, kind: ContourKind = 'polyline'): ContourShape {
        return {
            kind,
            // G.Contour validates the vertex count in its constructor.
            vertices: contourValue.vertices.map(([x, y, bulge]) => [x, y, bulge]) as ContourShape['vertices'],
            closed: contourValue.closed,
        };
    }

    /**
     * @param {InstanceType<typeof G.Segment>} segment
     * @returns {ContourShape}
     */
    function segmentEntity(segment: InstanceType<typeof G.Segment>): ContourShape {
        return {
            kind: Math.abs(segment.bulge) > 1e-12 ? 'arc' : 'line',
            vertices: [
                [...segment.start, segment.bulge],
                [...segment.end, 0],
            ],
            closed: false,
        };
    }

    /**
     * @param {readonly number[]} center
     * @param {number} radius
     * @param {number} startAngle
     * @param {number} sweep
     * @returns {ContourShape}
     */
    function makeArc(center: readonly number[], radius: number, startAngle: number, sweep: number): ContourShape {
        if (!(radius > 1e-6 && Math.abs(sweep) > 1e-8 && Math.abs(sweep) < TAU - 1e-8)) throw Error(L('Invalid arc'));
        return {
            kind: 'arc',
            vertices: [
                [...add(center, rotate([radius, 0], startAngle)), Math.tan(sweep / 4)],
                [...add(center, rotate([radius, 0], startAngle + sweep)), 0],
            ],
            closed: false,
        };
    }

    /**
     * @param {readonly number[]} center
     * @param {number} radius
     */
    function makeCircle(center: readonly number[], radius: number) {
        return contourEntity(G.circle_contour(center, radius), 'circle');
    }

    /**
     * @param {EntitySpec} spec
     * @returns {Shape}
     */
    function fromSpec([type, args]: EntitySpec): Shape {
        if (type === 'LINE') return segmentEntity(new G.Segment(args[0], args[1]));
        if (type === 'CIRCLE') return makeCircle(...args);
        if (type === 'ARC') return makeArc(args[0], args[1], radians(args[2]), radians(mod(args[3] - args[2], 360)));
        if (type === 'LWPOLYLINE')
            return contourEntity(
                new G.Contour(
                    args[0].map((vertex) => (vertex.length === 2 ? to3d(vertex) : vertex)),
                    args[1],
                ),
            );
        if (type === 'ELLIPSE') return { kind: 'ellipse', center: args[0], major: args[1], ratio: args[2] };
        if (type === 'SPLINE') return splineEntity(args[0]);
        throw Error(template('Unsupported entity {0}', type));
    }

    /**
     * @param {Shape} entity
     */
    const segments = (entity: Shape) => (entity.vertices ? [...contour(entity).segments()] : []);

    /**
     * @param {Shape} entity
     */
    function curvePoints(entity: Shape) {
        if (entity.vertices) {
            const points = [];
            for (const segment of segments(entity)) {
                const count =
                    Math.abs(segment.bulge) > 1e-12
                        ? Math.max(4, Math.ceil(Math.abs(4 * Math.atan(segment.bulge)) * 24))
                        : 1;
                for (let index = 0; index < count; index += 1) points.push(G.segment_point(segment, index / count));
                points.push(segment.end);
            }
            return points;
        }
        if (entity.kind === 'ellipse')
            return Array.from({ length: 129 }, (_, index) =>
                add(
                    entity.center,
                    add(
                        mul(entity.major, Math.cos((index * TAU) / 128)),
                        mul(rotate(entity.major, Math.PI / 2), entity.ratio * Math.sin((index * TAU) / 128)),
                    ),
                ),
            );
        return [];
    }

    // Clamped cubic B-spline, matching the control-point construction in MiniCAD.
    /**
     * @param {Point2[]} points
     * @returns {(t: number) => Point2}
     */
    function splineEvaluator(points: Point2[]): (t: number) => Point2 {
        const n = points.length - 1;
        const k = 3;
        const knots = clampedCubicKnots(points.length);
        return (/** @type {number} */ t: number) => {
            if (t === 1) return required(points[n]);
            let j = k;
            while (j < n && t >= required(knots[j + 1])) j += 1;
            /** @type {Point2[]} */
            const values: Point2[] = Array.from({ length: k + 1 }, (_, r) => {
                const point = required(points[j - k + r]);
                return [point[0], point[1]];
            });
            for (let r = 1; r <= k; r += 1)
                for (let q = k; q >= r; q -= 1) {
                    const weight =
                        (t - required(knots[j - k + q])) /
                        (required(knots[j + 1 + q - r]) - required(knots[j - k + q]));
                    values[q] = add(mul(required(values[q - 1]), 1 - weight), mul(required(values[q]), weight));
                }
            return required(values[k]);
        };
    }

    /**
     * @param {Point2[]} points
     */
    function splinePoints(points: Point2[]) {
        const evaluate = splineEvaluator(points);
        const count = Math.max(80, (points.length - 1) * 16);
        return Array.from({ length: count + 1 }, (_, index) => evaluate(index / count));
    }

    /**
     * @param {{ text?: string, width?: number, height?: number }} entity
     */
    function textLines(entity: { text?: string; width?: number; height?: number }) {
        const height = entity.height || 3;
        return wrapText(
            displayText(entity.text ?? ''),
            entity.width,
            (line) => gostText({ ...entity, text: line, height })?.width ?? measureLine(line, height),
        );
    }

    /**
     * @param {{ p: Point2, text: string, width?: number, height: number, gostFont?: string, align?: string, angle?: number, attachment?: number, top?: boolean, nativeText?:import('../types.js').TextShape['nativeText'], widthFactor?:number }} entity
     */
    function textBox(
        entity: {
            p: Point2;
            text: string;
            width?: number;
            height: number;
            gostFont?: string;
            align?: string;
            angle?: number;
            attachment?: number;
            top?: boolean;
            nativeText?: import('../types.js').TextShape['nativeText'];
            widthFactor?: number;
        },
        dimension = false,
    ) {
        const height = entity.height || 3;
        const lines = textLines(entity);
        const gost = gostText(entity);
        const fitted =
            entity.nativeText &&
            (entity.nativeText.horizontal === 3 || entity.nativeText.horizontal === 5) &&
            entity.nativeText.alignment
                ? dist(entity.nativeText.insertion, entity.nativeText.alignment)
                : undefined;
        const width =
            entity.width ||
            fitted ||
            (dimension ? inscriptionWidth(entity) : gost?.width) ||
            Math.max(height * 0.4, ...lines.map((line) => measureLine(line, height) * (entity.widthFactor ?? 1)));
        const boxHeight =
            entity.attachment !== undefined || entity.nativeText
                ? height + (lines.length - 1) * height * 1.25
                : lines.length * height * 1.25;
        const dx = entity.width ? 0 : entity.align === 'center' ? -width / 2 : entity.align === 'right' ? -width : 0;
        const attachment = entity.attachment;
        const native = entity.nativeText;
        const top =
            attachment !== undefined
                ? ((height + (lines.length - 1) * height * 1.25) * Math.floor((attachment - 1) / 3)) / 2
                : native
                  ? native.horizontal === 4 || native.vertical === 2
                      ? height / 2
                      : native.vertical === 3
                        ? 0
                        : height
                  : entity.top
                    ? 0
                    : height;
        return [
            [dx + (gost?.shear ?? 0) * top, top],
            [dx + width + (gost?.shear ?? 0) * top, top],
            [dx + width, top - boxHeight],
            [dx, top - boxHeight],
        ].map((point) => add(entity.p, rotate(point, entity.angle || 0)));
    }

    /** @param {import('../types.js').BlockShape} entity */
    function blockMembers(entity: import('../types.js').BlockShape) {
        return entity.members.map((member) =>
            transform(
                member,
                (p) => add(entity.p, rotate(mul(p, entity.scale), entity.angle || 0)),
                entity.scale,
                false,
                entity.angle || 0,
            ),
        );
    }

    /**
     * @param {Shape | DrawingReference} entity
     * @returns {Readonly<Point2>[][]}
     */
    function outlines(entity: Shape | DrawingReference): Readonly<Point2>[][] {
        if (entity.kind === 'reference') return entity.paths;
        if (entity.kind === 'block') return blockMembers(entity).flatMap(outlines);
        if (entity.kind === 'spline') return [splinePoints(entity.points)];
        if (entity.vertices || entity.kind === 'ellipse') return [curvePoints(entity)];
        if (entity.kind === 'point' || entity.kind === 'xline') return [[entity.p]];
        if (entity.kind === 'text') return [textBox(entity)];
        if (entity.kind === 'dimension') {
            const parts = dimensionParts(entity);
            const paths = [...parts.lines, ...parts.arrows, textBox(parts.text, true)];
            if ('arc' in parts && parts.arc) {
                const { center, radius, start, sweep } = parts.arc;
                const count = Math.ceil(sweep * 32);
                paths.push(
                    Array.from({ length: count + 1 }, (_, i) =>
                        add(center, rotate([radius, 0], start + (sweep * i) / count)),
                    ),
                );
            }
            return paths;
        }
        if (entity.kind === 'hatch') return entity.loops.map((loop) => curvePoints(loop));
        if (entity.kind === 'leader') {
            const { lines, head, text } = leaderDrawing(entity);
            return [...lines, head, textBox(text)];
        }
        if (entity.kind === 'symbol') {
            return symbolDrawing(entity).flatMap((primitive) => {
                if (primitive.type === 'text')
                    return [
                        textBox({
                            p: primitive.p,
                            text: primitive.text,
                            gostFont: primitive.gostFont,
                            height: primitive.height,
                            align: primitive.align,
                            angle: primitive.angle,
                            attachment: primitive.attachment,
                        }),
                    ];
                const path = primitivePath(primitive);
                return path ? [path] : [];
            });
        }
        return [];
    }

    /**
     * @param {Shape | DrawingReference} entity
     * @returns {Bounds2}
     */
    function bounds(entity: Shape | DrawingReference): Bounds2 {
        if ('vertices' in entity && entity.vertices) return contour(entity).bounds();
        if (entity.kind === 'ellipse') {
            const normal = rotate(entity.major, Math.PI / 2);
            const x = Math.hypot(entity.major[0], normal[0] * entity.ratio);
            const y = Math.hypot(entity.major[1], normal[1] * entity.ratio);
            return [entity.center[0] - x, entity.center[1] - y, entity.center[0] + x, entity.center[1] + y];
        }
        const points = outlines(entity).flat();
        return points.length
            ? [
                  Math.min(...points.map((point) => point[0])),
                  Math.min(...points.map((point) => point[1])),
                  Math.max(...points.map((point) => point[0])),
                  Math.max(...points.map((point) => point[1])),
              ]
            : [0, 0, 0, 0];
    }

    /**
     * @param {(Shape | DrawingReference)[]} entities
     * @returns {Bounds2}
     */
    function unionBounds(entities: (Shape | DrawingReference)[]): Bounds2 {
        const boxes = entities.map(bounds);
        return [
            Math.min(...boxes.map((box) => box[0])),
            Math.min(...boxes.map((box) => box[1])),
            Math.max(...boxes.map((box) => box[2])),
            Math.max(...boxes.map((box) => box[3])),
        ];
    }

    /**
     * @param {InstanceType<typeof G.Segment>} segment
     * @param {Point2} point
     */
    function nearestSegment(segment: InstanceType<typeof G.Segment>, point: Point2) {
        return G.segment_point(segment, clamp(G.segment_parameter(segment, point), 0, 1));
    }

    /**
     * @param {readonly (readonly number[])[]} points
     * @param {readonly number[]} point
     */
    function pointIn(points: readonly (readonly number[])[], point: readonly number[]) {
        let inside = false;
        for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
            const a = required(points[i]);
            const b = required(points[j]);
            if (
                required(a[1]) > required(point[1]) !== required(b[1]) > required(point[1]) &&
                required(point[0]) <
                    ((required(b[0]) - required(a[0])) * (required(point[1]) - required(a[1]))) /
                        (required(b[1]) - required(a[1])) +
                        required(a[0])
            )
                inside = !inside;
        }
        return inside;
    }

    /**
     * @param {Point2} point
     * @param {{ entities: DrawingEntity[], visible: (entity: DrawingEntity) => boolean, zoom: number, onlySegments?: boolean }} options
     */
    function hit(
        point: Point2,
        {
            entities,
            visible,
            zoom,
            onlySegments = false,
        }: {
            entities: DrawingEntity[];
            visible: (entity: DrawingEntity) => boolean;
            zoom: number;
            onlySegments?: boolean;
        },
    ) {
        let best = null;
        let distance = 9 / zoom;
        for (const entity of entities.slice().reverse()) {
            if (!visible(entity)) continue;
            if (entity.kind === 'xline') {
                const nearest = add(entity.p, mul(entity.direction, G.dot(sub(point, entity.p), entity.direction)));
                const candidate = dist(nearest, point);
                if (candidate < distance) {
                    distance = candidate;
                    best = {
                        entity,
                        point: nearest,
                        index: 0,
                        segment: new G.Segment(entity.p, add(entity.p, entity.direction)),
                    };
                }
                continue;
            }
            let shapeSegments = segments(entity);
            if (!shapeSegments.length && !onlySegments) {
                shapeSegments = outlines(entity)
                    .flatMap((points) =>
                        points.slice(1).map((end, index) => new G.Segment(required(points[index]), end)),
                    )
                    .filter((segment) => dist(segment.start, segment.end) > 1e-8);
                if (
                    entity.kind === 'hatch' &&
                    entity.loops.filter((loop) => pointIn(curvePoints(loop), point)).length % 2 === 1 &&
                    best === null
                ) {
                    best = { entity, point, index: 0 };
                    if (entity.solid) return best;
                    distance = 9 / zoom;
                }
                if (entity.kind === 'text' && pointIn(textBox(entity), point) && best === null) {
                    best = { entity, point, index: 0 };
                    distance = 9 / zoom;
                }
                if (entity.kind === 'point' && dist(point, entity.p) < distance) {
                    distance = dist(point, entity.p);
                    best = { entity, point: entity.p, index: 0 };
                }
            }
            for (const [index, segment] of shapeSegments.entries()) {
                if (dist(segment.start, segment.end) < 1e-8) continue;
                const nearest = nearestSegment(segment, point);
                const candidate = dist(nearest, point);
                if (candidate < distance) {
                    distance = candidate;
                    best = { entity, segment, index, point: nearest };
                }
            }
        }
        return best;
    }

    /**
     * @param {Shape} entity
     * @param {import("../../types.js").Bounds2} box
     */
    function rectIntersects(entity: Shape, box: import('../../types.js').Bounds2) {
        if (entity.kind === 'xline') {
            const center = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];
            const [dx, dy] = entity.direction;
            return (
                Math.abs(G.cross(entity.direction, sub(center, entity.p))) * 2 <=
                Math.abs(dy) * (box[2] - box[0]) + Math.abs(dx) * (box[3] - box[1])
            );
        }
        const extent = bounds(entity);
        if (extent[2] < box[0] || extent[0] > box[2] || extent[3] < box[1] || extent[1] > box[3]) return false;
        /** @param {readonly number[]} point */
        const inside = (point: readonly number[]) =>
            required(point[0]) >= box[0] &&
            required(point[0]) <= box[2] &&
            required(point[1]) >= box[1] &&
            required(point[1]) <= box[3];
        const corners = [
            [box[0], box[1]],
            [box[2], box[1]],
            [box[2], box[3]],
            [box[0], box[3]],
        ];
        const edges = corners.map((corner, index) => new G.Segment(corner, required(corners[(index + 1) % 4])));
        if (entity.vertices)
            return (
                entity.vertices.some((vertex) => inside(vertex)) ||
                segments(entity).some((segment) => edges.some((edge) => G.segment_intersections(segment, edge).length))
            );
        return outlines(entity).some(
            (points) =>
                points.some(inside) ||
                points
                    .slice(1)
                    .some((point, index) =>
                        edges.some((edge) =>
                            G.line_intersection(required(points[index]), point, edge.start, edge.end, { finite: true }),
                        ),
                    ),
        );
    }

    /**
     * @template {Shape} T
     * @param {T} entity
     * @param {PointMap} map
     * @returns {T}
     */
    function transform<T extends Shape>(entity: T, map: PointMap, scale = 1, mirrored = false, theta = 0): T {
        const result = clone(entity);
        if (result.kind === 'block') {
            if (mirrored) throw Error(L('Block instances cannot be mirrored'));
            result.p = map(result.p);
            result.angle = (result.angle ?? 0) + theta;
            result.scale *= scale;
            return result;
        }
        if (entity.kind === 'symbol') {
            if (mirrored) {
                if (result.kind !== 'symbol' || result.family !== 'macro')
                    throw Error(L('Symbol annotations cannot be mirrored'));
                const p = result.parameters;
                if (p.tool === 'section') {
                    p.section_points = (
                        p.section_points ?? [
                            [0, 0],
                            [0, p.length],
                        ]
                    ).map(([x, y]) => [x, -y]);
                    p.reverse = !p.reverse;
                    const [x, y] = p.caption_point ?? [6 * result.height, p.length / 2];
                    p.caption_point = [x, -y];
                }
                for (const point of [p.anchor, p.elbow, p.shelf_end]) if (point) point[1] *= -1;
                if (map(add(entity.p, [1, 0]))[0] < map(entity.p)[0])
                    p.shelf_side = -(p.shelf_side ?? ((p.shelf_end?.[0] ?? 25) < (p.elbow?.[0] ?? 10) ? -1 : 1));
            }
            const reference = entity.p;
            const direction = sub(map(add(reference, rotate([1, 0], entity.angle || 0))), map(reference));
            result.angle = vectorAngle(direction);
            result.scale = entity.scale * scale;
        }
        result.vertices?.forEach((vertex, index, vertices) => {
            vertices[index] = [...map(vertex.slice(0, 2)), vertex[2] * (mirrored ? -1 : 1)];
        });
        if (result.kind === 'ellipse') {
            const tip = add(result.center, result.major);
            result.center = map(result.center);
            result.major = sub(map(tip), result.center);
        }
        result.points?.forEach((point, index, points) => {
            points[index] = map(point);
        });
        if (result.kind === 'xline') {
            result.direction = G.unit(sub(map(add(result.p, result.direction)), map(result.p)));
            if (result.segmentLength !== undefined) result.segmentLength *= Math.abs(scale);
        }
        if (result.p) result.p = map(result.p);
        if (result.a) result.a = map(result.a);
        if (result.b) result.b = map(result.b);
        if (result.textPosition) {
            const position = result.textPosition;
            result.textPosition = map(position);
            const direction = sub(map(add(position, rotate([1, 0], result.textAngle || 0))), result.textPosition);
            result.textAngle = vectorAngle(direction);
        }
        if (result.loops)
            result.loops.forEach((loop, index, loops) => {
                loops[index] = transform(loop, map, scale, mirrored, theta);
            });
        if (result.kind === 'line' && result.centerline)
            result.centerline = axisType(G.dist(result.vertices[0], result.vertices[1]));
        if (result.height && result.kind !== 'symbol') result.height *= scale;
        if (result.spacing) result.spacing *= scale;
        if (result.kind === 'hatch') {
            if (result.patternScale !== undefined) result.patternScale *= scale;
            if (result.woodScale !== undefined) result.woodScale *= scale;
            if (result.woodName && (scale !== 1 || mirrored || theta !== 0 || dist(map([0, 0]), [0, 0]) > G.TOL))
                delete result.woodName;
            if (result.patternLines)
                result.patternLines = result.patternLines.map((family) => ({
                    angle: vectorAngle(sub(map(add(family.base, rotate([1, 0], family.angle))), map(family.base))),
                    base: map(family.base),
                    offset: sub(map(add(family.base, family.offset)), map(family.base)),
                    dashes: family.dashes.map((v) => v * scale),
                }));
        }
        if (result.arrowLength) result.arrowLength *= scale;
        if (result.arrowSize) result.arrowSize *= scale;
        if (result.arrowWidth) result.arrowWidth *= scale;
        if (result.extensionOffset) result.extensionOffset *= scale;
        if (result.extensionOvershoot) result.extensionOvershoot *= scale;
        if (result.textGap) result.textGap *= scale;
        if (result.width) result.width *= scale;
        if (result.kind === 'text' || result.kind === 'hatch' || result.kind === 'leader') {
            const direction = rotate([1, 0], entity.angle || 0);
            const mapped = sub(map(add([0, 0], direction)), map([0, 0]));
            if (dist(G.unit(mapped), direction) > 1e-10) result.angle = vectorAngle(mapped);
            else result.angle = entity.angle ?? 0;
        }
        if (result.kind === 'text' && entity.kind === 'text' && result.nativeText && entity.nativeText) {
            const offset = (/** @type {Point2} */ value: Point2) =>
                [value[0] * scale, value[1] * scale * (mirrored ? -1 : 1)] as Point2;
            result.nativeText.insertion = offset(entity.nativeText.insertion);
            if (entity.nativeText.alignment) result.nativeText.alignment = offset(entity.nativeText.alignment);
        }
        if (result.kind === 'dimension') {
            if (result.annotation?.shelf_elbow) result.annotation.shelf_elbow = map(result.annotation.shelf_elbow);
            if (result.dim === 'angular') {
                result.center = map(result.center);
                if (mirrored) [result.a, result.b] = [result.b, result.a];
            } else if (theta !== 0 && ['horizontal', 'vertical'].includes(result.dim)) result.dim = 'aligned';
        }
        return result;
    }

    /**
     * @param {Shape} entity
     * @param {number} length
     * @returns {Shape}
     */
    function convertLine(entity: Shape, length: number): Shape {
        if (entity.kind === 'line') {
            const [start, end] = entity.vertices;
            return {
                kind: 'xline',
                p: [start[0], start[1]],
                direction: G.unit(sub(end, start)),
                segmentLength: dist(start, end),
            };
        }
        if (entity.kind !== 'xline') throw Error(L('Select a straight segment'));
        const size = entity.segmentLength ?? length;
        if (!Number.isFinite(size) || size <= G.TOL) throw Error(L('Use a positive finite line length'));
        return segmentEntity(new G.Segment(entity.p, add(entity.p, mul(entity.direction, size))));
    }

    return {
        convertLine,
        bounds,
        contour,
        contourEntity,
        curvePoints,
        fromSpec,
        hit,
        makeArc,
        makeCircle,
        nearestSegment,
        outlines,
        pointIn,
        rectIntersects,
        segmentEntity,
        segments,
        splineEvaluator,
        splinePoints,
        textBox,
        blockMembers,
        textLines,
        transform,
        unionBounds,
    };
}
