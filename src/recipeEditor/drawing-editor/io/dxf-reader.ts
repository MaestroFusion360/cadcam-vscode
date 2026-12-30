import { splineEntity } from '../document/entities.js';
import { required } from '../document/required.js';
import { closedLoops } from '../document/closed-loops.js';
import type { EntityGeometry } from '../types.js';
import { hasStrokeFont } from '../geometry/gost.js';
import { Geometry as G } from '../geometry/geometry.js';
import { annotationData } from '../document/annotation-data.js';
import { leaderDefaults, leaderParts } from '../geometry/leader.js';
import { symbolFromDxf } from '../geometry/symbols.js';
import { readStyledText } from '../geometry/text.js';
import { ATTRIBUTE_CODES, tagValue } from '../document/dxf-document.js';
import { linearDimensionFromDxf } from '../geometry/dimension.js';
import { magnitude, rotate, vectorAngle } from '../../shared/core/math.js';

const { add, mod, radians, sub, mul, dot, cross, dist, TAU } = G;

type ContourShape = import('../types.js').ContourShape;
type DrawingReference = import('../types.js').DrawingReference;
type DxfRecord = import('../types.js').DxfRecord;
type Shape = import('../types.js').Shape;
type TextShape = import('../types.js').TextShape;
type Point2 = import('../../types.js').Point2;
type PointMap = import('../../types.js').PointMap;
type Vertex = import('../../types.js').Vertex;
type TextStyleMap = Map<string | undefined, { font: string | undefined; width: number; oblique: number }>;

// Converts DXF records into editable entities and read-only reference paths.
/**
 * @param {object} deps
 * @param {EntityGeometry} deps.entities
 */
export function createDxfReader({ entities }: { entities: EntityGeometry }) {
    const { contour, contourEntity, makeArc, makeCircle, outlines, segmentEntity, segments, transform } = entities;

    /**
     * @param {DxfRecord} record
     * @param {TextStyleMap} [textStyles]
     * @returns {Shape | undefined}
     */
    function dxfShape(record: DxfRecord, textStyles: TextStyleMap = new Map()): Shape | undefined {
        const type = record.type;
        const tags = record.tags;
        /** @type {<T>(code: number, fallback?: T) => string | T | undefined} */
        const get: <T = string>(code: number, fallback?: T) => string | T | undefined = <T = string>(
            code: number,
            fallback?: T,
        ): string | T | undefined => tagValue(tags, code) ?? fallback;
        /**
         * @param {number} code
         * @param {number} [fallback]
         * @returns {number}
         */
        const num = (code: number, fallback: number = 0): number => Number(get(code, fallback));
        /** @type {(code: number) => import("../../types.js").Point2} */
        const point: (code: number) => import('../../types.js').Point2 = (code): import('../../types.js').Point2 => [
            num(code),
            num(code + 10),
        ];
        // Only XY geometry can round-trip through the editor's 2D model. Keep
        // unsupported extrusion/elevation/Z coordinates in their original records.
        // Thickness (39) is a transferable entity attribute, not part of the 2D
        // geometry, so the property transfer path carries it on editable objects.
        if (
            num(210) !== 0 ||
            num(220) !== 0 ||
            num(230, 1) !== 1 ||
            (type === 'LWPOLYLINE' && num(38) !== 0) ||
            tags.some(([code, value]) => code >= 30 && code <= 37 && Number(value) !== 0)
        )
            return;
        /** @type {import("../types.js").Shape | undefined} */
        let entity: import('../types.js').Shape | undefined;
        if (type === 'LINE') {
            entity = segmentEntity(new G.Segment(point(10), point(11)));
            if (annotationData(tags)?.kind === 'centerline')
                entity.centerline = get(6) === 'DASHDOT' ? 'DASHDOT' : 'CONTINUOUS';
            else if (get(6)?.toUpperCase() === 'DASHDOT') entity.dashdot = true;
        } else if (type === 'XLINE') {
            if (![...point(10), ...point(11)].every(Number.isFinite) || magnitude(point(11)) <= G.TOL) return;
            entity = { kind: 'xline', p: point(10), direction: G.unit(point(11)) };
        } else if (type === 'DIMENSION') entity = linearDimensionFromDxf(tags, get);
        else if (type === 'INSERT') {
            const data = annotationData(tags);
            const native = data?.parameters;
            if (
                data &&
                (['surface', 'datum', 'gdt'].includes(data.kind) ||
                    (data.kind === 'macro' &&
                        (native.tool === 'detail' ||
                            native.tool === 'view' ||
                            native.tool === 'section' ||
                            native.tool === 'thread' ||
                            native.tool === 'position')))
            ) {
                const sx = num(41, 1);
                const sy = num(42, 1);
                if (!native || !(sx > G.TOL) || sx !== sy || num(70, 1) !== 1 || num(71, 1) !== 1) return;
                entity = symbolFromDxf(data.kind, native, {
                    p: point(10),
                    angle: radians(num(50)),
                    scale: sx,
                });
                if (!entity) return;
            } else {
                if (
                    data?.kind !== 'macro' ||
                    native.tool !== 'leader' ||
                    num(41, 1) !== num(42, 1) ||
                    num(41, 1) <= 0 ||
                    num(70, 1) !== 1 ||
                    num(71, 1) !== 1 ||
                    num(210) ||
                    num(220) ||
                    num(230, 1) !== 1
                )
                    return;
                const origin = [Number(native.x ?? 0), Number(native.y ?? 0)];
                const scale = num(41, 1);
                /**
                 * @param {readonly number[]} value
                 * @returns {Point2}
                 */
                const project = (value: readonly number[]): Point2 =>
                    add(point(10), rotate(mul(add(origin, value), scale), radians(num(50))));
                /** @type {[Point2,Point2,Point2]} */
                const points: [Point2, Point2, Point2] = [
                    project(native.anchor),
                    project(native.elbow),
                    project(native.shelf_end),
                ];
                const arrowLength = Number(native.arrow_length ?? leaderDefaults.arrowLength) * scale;
                const arrowWidth = Number(native.arrow_width ?? leaderDefaults.arrowWidth) * scale;
                if (!points.flat().every(Number.isFinite)) return;
                leaderParts(points, arrowLength, arrowWidth);
                entity = {
                    kind: 'leader',
                    points,
                    arrowLength,
                    arrowWidth,
                    headStyle: native.head ?? 'filled',
                    height: Number(native.height ?? leaderDefaults.height) * scale,
                    text: String(native.label ?? 'A'),
                    angle: radians(num(50)),
                };
            }
        } else if (type === 'CIRCLE') entity = makeCircle(point(10), num(40));
        else if (type === 'ARC')
            entity = makeArc(point(10), num(40), radians(num(50)), radians(mod(num(51) - num(50), 360)));
        else if (type === 'LWPOLYLINE') {
            /** @type {Vertex[]} */
            const vertices: Vertex[] = [];
            for (const [code, value] of tags) {
                if (code === 10) vertices.push([Number(value), 0, 0]);
                if (code === 20 && vertices.length) required(vertices[vertices.length - 1])[1] = Number(value);
                if (code === 42 && vertices.length) required(vertices[vertices.length - 1])[2] = Number(value);
            }
            entity = contourEntity(new G.Contour(vertices, !!(num(70) & 1)));
        } else if (type === 'POINT') entity = { kind: 'point', p: point(10) };
        else if (type === 'ELLIPSE' && Math.abs(num(42) - num(41) - TAU) < 1e-5)
            entity = { kind: 'ellipse', center: point(10), major: point(11), ratio: num(40) };
        else if (type === 'SPLINE' && num(71) === 3 && !(num(70) & 7)) {
            /** @type {import("../../types.js").Point2[]} */
            const points: import('../../types.js').Point2[] = [];
            for (const [code, value] of tags) {
                if (code === 10) points.push([Number(value), 0]);
                if (code === 20 && points.length) required(points[points.length - 1])[1] = Number(value);
            }
            const knots = tags.filter((tag) => tag[0] === 40).map((tag) => Number(tag[1]));
            const n = points.length - 1;
            const k = 3;
            const expected = Array.from({ length: n + k + 2 }, (_, index) =>
                index <= k ? 0 : index >= n + 1 ? 1 : (index - k) / (n + 1 - k),
            );
            if (
                knots.length === expected.length &&
                knots.every((value, index) => Math.abs(value - required(expected[index])) < 1e-8)
            )
                entity = splineEntity(points);
        } else if (type === 'TEXT' || type === 'MTEXT') {
            const rawText = tags
                .filter(([code]) => code === 3 || code === 1)
                .map(([, value]) => value)
                .join('');
            const mtext = type === 'MTEXT';
            const attachment = mtext ? num(71, 1) : undefined;
            const horizontal = mtext ? 0 : num(72);
            const vertical = mtext ? 0 : num(73);
            const alignment = mtext
                ? mod((attachment ?? 1) - 1, 3)
                : horizontal === 1 || horizontal === 4
                  ? 1
                  : horizontal === 2
                    ? 2
                    : 0;
            const width = mtext ? num(41) : 0;
            const vector = mtext && (get(11) !== undefined || get(21) !== undefined) ? point(11) : undefined;
            const rotation = vector && magnitude(vector) > G.TOL ? Math.atan2(vector[1], vector[0]) : radians(num(50));
            const insertion = point(10);
            const alignmentPoint = !mtext && (get(11) !== undefined || get(21) !== undefined) ? point(11) : undefined;
            const anchor = mtext
                ? sub(insertion, rotate([(width * alignment) / 2, 0], rotation))
                : alignmentPoint && (horizontal || vertical) && horizontal !== 3 && horizontal !== 5
                  ? alignmentPoint
                  : insertion;
            const textStyle = String(get(7, '')).trim();
            const style = textStyle.toUpperCase();
            const definition = textStyles.get(style);
            const fontParts = (definition?.font || style).split(/[\\/]/);
            const font = required(fontParts[fontParts.length - 1])
                .toUpperCase()
                .replace(/\.SHX$/, '');
            const gost = /^GOST_[AB]U$/.test(font) || /\.LFF$/.test(font) || hasStrokeFont(font);
            entity = {
                ...(gost ? { gostFont: /^GOST_[AB]U$/.test(font) ? font : definition?.font || textStyle } : {}),
                ...(textStyle ? { textStyle } : {}),
                ...(definition?.font ? { textFont: definition.font } : {}),
                widthFactor: mtext ? (definition?.width ?? 1) : num(41, 1),
                oblique: radians(mtext ? (definition?.oblique ?? 0) : num(51, definition?.oblique ?? 0)),
                ...(mtext
                    ? { attachment }
                    : {
                          nativeText: {
                              horizontal,
                              vertical,
                              insertion: rotate(sub(insertion, anchor), -rotation),
                              ...(alignmentPoint ? { alignment: rotate(sub(alignmentPoint, anchor), -rotation) } : {}),
                              ...(get(71) !== undefined ? { generation: num(71) } : {}),
                          },
                      }),
                kind: 'text',
                p: anchor,
                width,
                height: num(40, 3),
                angle: rotation,
                ...(mtext ? readStyledText(rawText) : { text: rawText }),
                ...(mtext ? { rawText } : {}),
                align: ['left', 'center', 'right'][alignment],
                top: mtext ? (attachment ?? 1) <= 3 : vertical === 3,
            };
        } else if (type === 'SOLID') {
            const corners = [point(10), point(11), point(13), point(12)].filter(
                (p, i, list) => i === 0 || dist(p, required(list[i - 1])) > G.TOL,
            );
            if (corners.length > 2 && dist(required(corners[0]), required(corners.at(-1))) <= G.TOL) corners.pop();
            if (corners.length >= 3)
                entity = {
                    kind: 'hatch',
                    nativeSolid: true,
                    solid: true,
                    loops: closedLoops([
                        contourEntity(
                            new G.Contour(
                                corners.map(([x, y]) => [x, y, 0]),
                                true,
                            ),
                        ),
                    ]),
                };
        } else if (type === 'HATCH') {
            /** @type {ContourShape[]} */
            const loops: ContourShape[] = [];
            let valid = true;
            for (let index = 0; index < tags.length; index += 1) {
                if (required(tags[index])[0] !== 92) continue;
                if (!(Number(required(tags[index])[1]) & 2)) {
                    valid = false;
                    break;
                }
                while (index < tags.length && required(tags[index])[0] !== 93) index += 1;
                const count = Number(tags[index]?.[1]);
                /** @type {Vertex[]} */
                const vertices: Vertex[] = [];
                for (
                    let position = index + 1;
                    position < tags.length && required(tags[position])[0] !== 97 && required(tags[position])[0] !== 92;
                    position += 1
                ) {
                    const [code, value] = required(tags[position]);
                    if (code === 10) vertices.push([Number(value), 0, 0]);
                    if (code === 20 && vertices.length) required(vertices[vertices.length - 1])[1] = Number(value);
                    if (code === 42 && vertices.length) required(vertices[vertices.length - 1])[2] = Number(value);
                }
                if (vertices.length !== count) {
                    valid = false;
                    break;
                }
                loops.push(contourEntity(new G.Contour(vertices, true)));
            }
            const families = [];
            const patternStart = tags.findIndex(([code]) => code === 78);
            if (patternStart >= 0) {
                for (let i = patternStart + 1; i < tags.length; i++)
                    if (required(tags[i])[0] === 53) {
                        const direction = Number(required(tags[i])[1]);
                        const fields = tags.slice(i + 1);
                        const end = fields.findIndex(([code]) => [53, 47, 98, 1001].includes(code));
                        const line = end < 0 ? fields : fields.slice(0, end);
                        const n = (/** @type {number} */ code: number) => Number(tagValue(line, code) ?? 0);
                        families.push({
                            angle: radians(direction),
                            base: [n(43), n(44)] as Point2,
                            offset: [n(45), n(46)] as Point2,
                            dashes: line.filter(([code]) => code === 49).map(([, value]) => Number(value)),
                        });
                    }
            }
            const hatchData = annotationData(tags);
            if (valid && loops.length)
                entity = {
                    kind: 'hatch',
                    loops: closedLoops(loops),
                    spacing: Math.hypot(num(45), num(46)) || 3,
                    angle: radians(num(52, num(53, 45))),
                    solid: !!num(70),
                    ...(hatchData?.kind === 'hatch'
                        ? { pattern: hatchData.parameters.pattern, patternScale: Number(hatchData.parameters.scale) }
                        : !num(70)
                          ? { pattern: tagValue(tags, 2)?.trim(), patternScale: num(41, 1) }
                          : {}),
                    ...(families.length ? { patternLines: families } : {}),
                };
        }
        if (entity?.kind === 'point' && !entity.p.every(Number.isFinite)) return;
        if (
            entity?.kind === 'text' &&
            (![...entity.p, entity.height, entity.width, entity.angle].every(Number.isFinite) || entity.height <= 0)
        )
            return;
        if (
            entity?.kind === 'ellipse' &&
            (![...entity.center, ...entity.major, entity.ratio].every(Number.isFinite) ||
                magnitude(entity.major) <= G.TOL ||
                entity.ratio <= 0 ||
                entity.ratio > 1)
        )
            return;
        if (entity?.kind === 'spline' && (entity.points.length < 4 || !entity.points.flat().every(Number.isFinite)))
            return;
        if (entity?.vertices && [...contour(entity).segments()].some((segment) => G.segment_length(segment) < 1e-8))
            return undefined;
        return entity;
    }

    /**
     * @param {DxfRecord} record
     * @param {TextStyleMap} [textStyles]
     */
    function readShape(record: DxfRecord, textStyles: TextStyleMap = new Map()) {
        try {
            return dxfShape(record, textStyles);
        } catch {
            // Keep malformed or unsupported geometry in the source DXF.
            return undefined;
        }
    }

    /** @param {ReturnType<typeof import('../document/dxf-document.js').readDxfDocument>} source @param {DxfRecord} record @returns {import('../types.js').HatchShape | undefined} */
    function readWood(
        source: ReturnType<typeof import('../document/dxf-document.js').readDxfDocument>,
        record: DxfRecord,
    ): import('../types.js').HatchShape | undefined {
        const data = annotationData(record.tags);
        const name = tagValue(record.tags, 2)?.trim();
        if (record.type !== 'INSERT' || data?.kind !== 'hatch' || data.parameters.pattern !== 'gost_wood' || !name)
            return;
        const block = source.blocks.get(name.toUpperCase());
        const boundary = block?.entities.find((e) => e.type === 'HATCH');
        if (!block || !boundary) return;
        const shape = readShape(boundary, source.textStyles);
        if (shape?.kind !== 'hatch') return;
        const n = (/** @type {number} */ c: number, fallback = 0) => Number(tagValue(record.tags, c) ?? fallback);
        const scale = n(41, 1),
            theta = radians(n(50)),
            p = [n(10), n(20)] as Point2;
        if (
            !(scale > G.TOL) ||
            scale !== n(42, 1) ||
            scale !== n(43, 1) ||
            n(30) ||
            n(210) ||
            n(220) ||
            n(230, 1) !== 1
        )
            return;
        const base = block.base;
        const result = transform(shape, (q) => add(p, rotate(mul(sub(q, base), scale), theta)), scale, false, theta);
        return {
            ...result,
            solid: false,
            pattern: 'gost_wood',
            patternLines: undefined,
            patternScale: Number(data.parameters.scale) * scale,
            woodScale: Number(data.parameters.scale) * scale,
            woodName: name,
            angle: radians(Number(data.parameters.angle)) + theta,
        };
    }

    /** @param {ReturnType<typeof import('../document/dxf-document.js').readDxfDocument>} source @param {DxfRecord} record
     * @returns {import('../types.js').BlockShape | undefined}
     */
    function readUserBlock(
        source: ReturnType<typeof import('../document/dxf-document.js').readDxfDocument>,
        record: DxfRecord,
        ancestors = new Set() as Set<string>,
    ): import('../types.js').BlockShape | undefined {
        const annotation = annotationData(record.tags);
        const macro = annotation?.kind === 'macro' && !annotation.parameters.tool;
        if (record.type !== 'INSERT' || (!macro && annotation?.kind !== 'user_block' && annotation)) return;
        const name = tagValue(record.tags, 2)?.trim();
        if (!name) return;
        const key = name.toUpperCase();
        if (ancestors.has(key) || ancestors.size >= 24) return;
        const block = source.blocks.get(key);
        if (!block || !block.entities.length) return;
        const children = new Set([...ancestors, key]);
        const num = (/** @type {number} */ code: number, fallback = 0) =>
            Number(tagValue(record.tags, code) ?? fallback);
        const scale = num(41, 1);
        /** @type {import('../../types.js').Point2} */
        const p: import('../../types.js').Point2 = [num(10), num(20)];
        if (
            ![...p, scale, num(50)].every(Number.isFinite) ||
            scale <= G.TOL ||
            num(42, 1) !== scale ||
            num(43, 1) !== scale ||
            num(70, 1) !== 1 ||
            num(71, 1) !== 1 ||
            num(66) !== 0 ||
            num(30) ||
            num(210) ||
            num(220) ||
            num(230, 1) !== 1
        )
            return;
        /** @type {import('../types.js').BlockMember[]} */
        const members: import('../types.js').BlockMember[] = [];
        for (const child of block.entities) {
            const shape =
                readWood(source, child) ??
                readUserBlock(source, child, children) ??
                readShape(child, source.textStyles);
            if (
                !shape ||
                !(
                    ('vertices' in shape && shape.vertices) ||
                    shape.kind === 'point' ||
                    shape.kind === 'ellipse' ||
                    shape.kind === 'spline' ||
                    shape.kind === 'text' ||
                    shape.kind === 'hatch' ||
                    shape.kind === 'block'
                )
            )
                return;
            members.push({
                ...transform(shape, (point) => sub(point, block.base)),
                layer: tagValue(child.tags, 8)?.trim() || '0',
                ...(macro || ancestors.size || !annotation
                    ? {
                          attributeSnapshot: {
                              type: child.type,
                              tags: child.tags.filter(
                                  ([code]) =>
                                      ATTRIBUTE_CODES.includes(code) || (child.type === 'LWPOLYLINE' && code === 43),
                              ),
                          },
                      }
                    : {}),
            } as import('../types.js').BlockMember);
        }
        return { kind: 'block', name, ...(macro ? { macro: true } : {}), p, scale, angle: radians(num(50)), members };
    }

    /**
     * @param {ReturnType<typeof import("../document/dxf-document.js").readDxfDocument>} source
     * @param {DxfRecord} record
     * @returns {DrawingReference | undefined}
     */
    function referenceDrawing(
        source: ReturnType<typeof import('../document/dxf-document.js').readDxfDocument>,
        record: DxfRecord,
    ): DrawingReference | undefined {
        /** @type {Point2[][]} */
        const paths: Point2[][] = [];
        /** @type {TextShape[]} */
        const texts: TextShape[] = [];
        /** @type {(Shape & { layer: string })[]} */
        const snapShapes: (Shape & { layer: string })[] = [];
        /**
         * @param {readonly number[]} point
         * @returns {Point2}
         */
        const noTransform = (point: readonly number[]): Point2 => [required(point[0]), required(point[1])];
        const limit = 100000;
        let remaining = limit;
        let incomplete = false;
        const exhausted = Symbol('Reference expansion limit');
        /**
         * @param {number} [count]
         */
        const consume = (count: number = 1) => {
            remaining -= count;
            if (remaining < 0) throw exhausted;
        };
        /**
         * @param {DxfRecord} item
         * @param {PointMap} project
         * @param {string} inheritedLayer
         * @param {Set<string>} [ancestors]
         */
        function trace(item: DxfRecord, project: PointMap, inheritedLayer: string, ancestors: Set<string> = new Set()) {
            consume();
            const { type, tags } = item;
            const layerTag = tagValue(tags, 8)?.trim();
            const layer = layerTag && layerTag !== '0' ? layerTag : inheritedLayer;
            /**
             * @param {number} code
             * @param {number} [fallback]
             * @returns {number}
             */
            const num = (code: number, fallback: number = 0): number => Number(tagValue(tags, code) ?? fallback);
            /** @type {(code: number) => import("../../types.js").Point2} */
            const point: (code: number) => import('../../types.js').Point2 = (
                code,
            ): import('../../types.js').Point2 => [num(code), num(code + 10)];
            if (type === 'INSERT' || type === 'DIMENSION') {
                const name = tagValue(tags, 2)?.trim().toUpperCase();
                if (!name) {
                    incomplete = true;
                    return;
                }
                const block = source.blocks.get(name);
                if (!block || ancestors.has(name) || ancestors.size >= 24) {
                    incomplete = true;
                    return;
                }
                const visited = new Set([...ancestors, name]);
                const insertion = type === 'INSERT' ? point(10) : [0, 0];
                const sx = type === 'INSERT' ? num(41, 1) : 1;
                const sy = type === 'INSERT' ? num(42, 1) : 1;
                const rotation = type === 'INSERT' ? radians(num(50)) : 0;
                const columns = type === 'INSERT' ? Math.max(1, num(70, 1)) : 1;
                const rows = type === 'INSERT' ? Math.max(1, num(71, 1)) : 1;
                if (!Number.isSafeInteger(rows) || !Number.isSafeInteger(columns)) throw exhausted;
                for (let row = 0; row < rows; row += 1) {
                    for (let column = 0; column < columns; column += 1) {
                        consume();
                        const offset = [column * num(44), row * num(45)];
                        /** @type {import("../../types.js").PointMap} */
                        const position: import('../../types.js').PointMap = ([x, y]) =>
                            project(
                                add(
                                    insertion,
                                    rotate(
                                        add(
                                            [(required(x) - block.base[0]) * sx, (required(y) - block.base[1]) * sy],
                                            offset,
                                        ),
                                        rotation,
                                    ),
                                ),
                            );
                        for (const child of block.entities) trace(child, position, layer, visited);
                    }
                }
                return;
            }
            if (['SOLID', 'TRACE', '3DFACE'].includes(type)) {
                incomplete = true;
                paths.push([10, 11, 13, 12, 10].map((code) => project(point(code))));
                return;
            }
            if (type === 'ATTDEF' || (type === 'ATTRIB' && num(70) & 1)) return;
            const shape = readShape(type === 'ATTRIB' ? { ...item, type: 'TEXT' } : item, source.textStyles);
            if (!shape) {
                incomplete = true;
                return;
            }
            if (shape.kind === 'hatch' || shape.kind === 'symbol' || shape.kind === 'dimension') incomplete = true;
            if (shape.kind === 'text') {
                if ((type === 'ATTRIB' || type === 'TEXT') && num(72) === 1 && tagValue(tags, 11) !== undefined) {
                    shape.p = point(11);
                    shape.align = 'center';
                    if (num(type === 'ATTRIB' ? 74 : 73) === 2) shape.attachment = 5;
                }
                const origin = project(shape.p);
                const direction = sub(project(add(shape.p, rotate([1, 0], shape.angle ?? 0))), origin);
                texts.push({
                    ...shape,
                    p: origin,
                    height: shape.height * magnitude(direction),
                    angle: vectorAngle(direction),
                });
                return;
            }
            if (num(210) === 0 && num(220) === 0 && num(230, 1) === 1) {
                const origin = project([0, 0]);
                const x = sub(project([1, 0]), origin);
                const y = sub(project([0, 1]), origin);
                const scale = magnitude(x);
                const similarity =
                    scale > G.TOL &&
                    Math.abs(scale - magnitude(y)) <= scale * 1e-8 &&
                    Math.abs(dot(x, y)) <= scale ** 2 * 1e-8;
                const mirrored = cross(x, y) < 0;
                if (shape.kind === 'point' || shape.kind === 'spline' || (shape.kind === 'ellipse' && similarity)) {
                    snapShapes.push({ ...transform(shape, project, scale, mirrored), layer });
                } else if (shape.vertices) {
                    if (similarity) snapShapes.push({ ...transform(shape, project, scale, mirrored), layer });
                    else {
                        for (const segment of segments(shape)) {
                            if (!segment.bulge) {
                                const start = project(segment.start);
                                const end = project(segment.end);
                                if (dist(start, end) > G.TOL)
                                    snapShapes.push({ ...segmentEntity(new G.Segment(start, end)), layer });
                            }
                        }
                    }
                }
            }
            for (const points of outlines(shape)) paths.push(points.map(project));
        }
        const layer = tagValue(record.tags, 8)?.trim() || '0';
        try {
            trace(record, noTransform, layer);
        } catch (error) {
            if (error === exhausted)
                return { kind: 'reference', layer, paths, texts, snapShapes: [], incomplete: true };
            throw error;
        }
        if (!paths.length && !texts.length) return undefined;
        return { kind: 'reference', layer, paths, texts, snapShapes, ...(incomplete ? { orderIncomplete: true } : {}) };
    }

    return { readShape, referenceDrawing, readUserBlock, readWood };
}
