import { nativeBinding } from '../geometry/dimension-links.js';
import { required } from '../document/required.js';
import type { DimensionKind, DrawingEntity, DrawingStore, EntityGeometry, Shape } from '../types.js';
import type { Point2 } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { woodArcs } from '../geometry/hatch-wood.js';
import { hatchFamilies } from '../geometry/hatch-patterns.js';
import { ATTRIBUTE_CODES } from '../document/dxf-document.js';
import { annotationApp, annotationTags } from '../document/annotation-data.js';
import { dimensionParts, dimensionStyleValues, dimensionTolerance } from '../geometry/dimension.js';
import { clampedCubicKnots } from '../geometry/spline-knots.js';
import { leaderDefaults } from '../geometry/leader.js';
import { symbolLocalPrimitives, symbolNativeParameters } from '../geometry/symbols.js';
import { readStyledText, styledText } from '../geometry/text.js';
import { rotate } from '../../shared/core/math.js';
import { L, template } from '../i18n.js';
import { dimensionFactor } from '../document/units.js';
import { leaderDrawing } from '../document/leader-shape.js';

const { add, mod, degrees, sub, dist, TAU } = G;

type DxfPair = [code: number, value: string | number];
type DimensionParts = ReturnType<typeof dimensionParts>;
type LeaderParts = ReturnType<typeof leaderDrawing>;
type DimensionBlock = { owner: string | undefined; name: string; kind: 'dimension'; parts: DimensionParts };
type LeaderBlock = { owner: string | undefined; name: string; kind: 'leader'; parts: LeaderParts };
type SymbolBlock = {
    owner: string | undefined;
    name: string;
    kind: 'symbol';
    style?: import('../types.js').DraftParameters;
    primitives: import('../types.js').SymbolPrimitive[];
};
type UserBlock = {
    owner: string | undefined;
    name: string;
    kind: 'user';
    members: import('../types.js').BlockMember[];
};
type WoodBlock = { owner: string | undefined; name: string; kind: 'wood'; shape: import('../types.js').HatchShape };
type Block = DimensionBlock | LeaderBlock | SymbolBlock | UserBlock | WoodBlock;
type DrawableShape = Shape & { layer?: string };

/** @type {Record<string, string>} */
const acdbClasses: Record<string, string> = {
    XLINE: 'AcDbXline',
    LINE: 'AcDbLine',
    CIRCLE: 'AcDbCircle',
    ARC: 'AcDbCircle',
    LWPOLYLINE: 'AcDbPolyline',
    POINT: 'AcDbPoint',
    SOLID: 'AcDbTrace',
    ELLIPSE: 'AcDbEllipse',
    SPLINE: 'AcDbSpline',
    TEXT: 'AcDbText',
    MTEXT: 'AcDbMText',
    HATCH: 'AcDbHatch',
    DIMENSION: 'AcDbDimension',
    INSERT: 'AcDbBlockReference',
};

/** @type {Record<DimensionKind, number>} */
const dimensionFlags: Record<DimensionKind, number> = {
    horizontal: 32,
    vertical: 32,
    aligned: 33,
    radius: 164,
    diameter: 163,
    angular: 165,
};

// Serializes the editable document as a DXF drawing. Geometry helpers and
// block generation mirror the MiniCAD writer so native files round-trip.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {EntityGeometry} deps.entities
 */
export function createDxfWriter({ store, entities }: { store: DrawingStore; entities: EntityGeometry }) {
    const { contour, segmentEntity, segments } = entities;

    /**
     * @param {Map<number,string>} [handles]
     * @param {DrawingEntity[]} [list]
     * @param {Record<string, import('../types.js').Layer>} [layers]
     * @returns {string}
     */
    function writeDxf(
        list: DrawingEntity[] = store.entities(),
        layers: Record<string, import('../types.js').Layer> = store.document.layers,
        handles: Map<number, string> = new Map(),
    ): string {
        /** @type {Map<DrawableShape, Block>} */
        const blocks: Map<DrawableShape, Block> = new Map();
        /** @type {DrawableShape[]} */
        const blockEntities: DrawableShape[] = list.filter(
            (entity) =>
                entity.kind === 'dimension' ||
                entity.kind === 'leader' ||
                entity.kind === 'symbol' ||
                entity.kind === 'block' ||
                (entity.kind === 'hatch' && entity.pattern === 'gost_wood' && !entity.solid),
        );
        /** @type {Map<string, UserBlock>} */
        const userBlocks: Map<string, UserBlock> = new Map();
        /** @param {DrawableShape} entity */
        function collectChildren(entity: DrawableShape) {
            if (entity.kind !== 'block') return;
            for (const member of entity.members) {
                if (
                    member.kind === 'block' ||
                    (member.kind === 'hatch' && member.pattern === 'gost_wood' && !member.solid)
                ) {
                    blockEntities.push(member as DrawableShape);
                }
            }
        }
        for (const entity of blockEntities) collectChildren(entity);
        blockEntities.forEach((entity, index) => {
            if (entity.kind === 'block') {
                const key = entity.name.toUpperCase();
                let block = userBlocks.get(key);
                if (block && JSON.stringify(block.members) !== JSON.stringify(entity.members))
                    throw Error(L('Conflicting block definitions'));
                if (!block) {
                    block = { owner: undefined, name: entity.name, kind: 'user', members: entity.members };
                    userBlocks.set(key, block);
                }
                blocks.set(entity, block);
            } else if (entity.kind === 'hatch' && entity.pattern === 'gost_wood' && !entity.solid)
                blocks.set(entity, {
                    owner: undefined,
                    name: entity.woodName ?? 'MC_HATCH_' + (index + 1),
                    kind: 'wood',
                    shape: entity,
                });
            else if (entity.kind === 'dimension')
                blocks.set(entity, {
                    owner: undefined,
                    name: '*D' + (index + 1),
                    kind: 'dimension',
                    parts: dimensionParts(entity),
                });
            else if (entity.kind === 'leader')
                blocks.set(entity, {
                    owner: undefined,
                    name: 'MC_MACRO_LEADER_' + (index + 1),
                    kind: 'leader',
                    parts: leaderDrawing(entity),
                });
            else if (entity.kind === 'symbol')
                blocks.set(entity, {
                    owner: undefined,
                    name:
                        (entity.family === 'macro'
                            ? 'MC_MACRO_' + entity.parameters.tool.toUpperCase() + '_'
                            : 'MC_SYMBOL_') +
                        (index + 1),
                    kind: 'symbol',
                    style: entity.family === 'macro' ? entity.parameters : undefined,
                    primitives: symbolLocalPrimitives(entity),
                });
        });
        /**
         * @type {string[]}
         */
        const out: string[] = [];
        let handle = 256;
        /**
         * @param {number} code
         * @param {string | number} value
         */
        const pair = (code: number, value: string | number) => out.push(String(code), String(value));
        /**
         * @param {...DxfPair} entries
         */
        const pairs = (...entries: DxfPair[]) => entries.forEach(([code, value]) => pair(code, value));
        /**
         * @param {number} code
         * @param {readonly number[]} point
         */
        const xy = (code: number, point: readonly number[]) =>
            pairs([code, required(point[0])], [code + 10, required(point[1])], [code + 20, 0]);
        /**
         * @param {string} type
         * @param {import('../types.js').DraftParameters} [style]
         * @param {string} layer
         * @param {string | undefined} [owner]
         */
        const start = (
            type: string,
            layer: string,
            owner?: string | undefined,
            axis = '',
            weight = 0,
            linetype = '',
            style: import('../types.js').DraftParameters | undefined = undefined,
        ) => {
            /** @type {DxfPair[]} */
            const tags: DxfPair[] = [
                [0, type],
                [5, (handle++).toString(16).toUpperCase()],
            ];
            if (owner) tags.push([330, owner]);
            tags.push([100, 'AcDbEntity'], [8, layer]);
            if (style && style.tool !== 'thread') {
                tags.push([370, type === 'LINE' ? weight : (style.lineweight ?? 25)], [62, style.color ?? 256]);
                if (style.true_color != null) tags.push([420, style.true_color]);
            } else if (weight) tags.push([370, weight]);
            if (linetype === 'DASHDOT' && style?.centerline_color)
                tags.push([420, parseInt(style.centerline_color.slice(1), 16)]);
            if (linetype) tags.push([6, linetype]);
            if (axis) tags.push([6, axis], [420, 0xff8000]);
            if (type === 'XLINE') tags.push([420, 0xff80c0], [370, 13]);
            tags.push([100, required(acdbClasses[type])]);
            pairs(...tags);
        };

        /**
         * @param {DrawableShape} entity
         * @param {string} [layer]
         * @param {string | undefined} [owner]
         */
        function emit(entity: DrawableShape, layer: string = entity.layer || '0', owner?: string | undefined) {
            const startIndex = out.length;
            const kind = entity.kind;
            if (entity.kind === 'block') {
                const block = blocks.get(entity);
                if (!block || block.kind !== 'user') throw Error(L('Invalid document'));
                start('INSERT', layer, owner);
                pair(2, block.name);
                xy(10, entity.p);
                pairs([41, entity.scale], [42, entity.scale], [43, entity.scale], [50, degrees(entity.angle || 0)]);
                pairs(
                    ...(entity.macro
                        ? annotationTags('macro', {})
                        : annotationTags('user_block', { name: entity.name })),
                );
            } else if (entity.kind === 'xline') {
                start('XLINE', layer, owner);
                xy(10, entity.p);
                xy(11, entity.direction);
            } else if (entity.kind === 'line' && entity.vertices.length === 2) {
                start('LINE', layer, owner, entity.centerline);
                xy(10, required(entity.vertices[0]));
                xy(11, required(entity.vertices[1]));
                if (entity.centerline) pairs(...annotationTags('centerline', {}));
            } else if (entity.kind === 'circle') {
                const circle = G.circle_geometry(contour(entity));
                if (!circle) throw Error(L('Invalid circle'));
                start('CIRCLE', layer, owner);
                xy(10, circle[0]);
                pair(40, circle[1]);
            } else if (entity.kind === 'arc' && entity.vertices.length === 2) {
                const segment = required(segments(entity)[0]);
                const arc = G.arc_from_bulge(segment.start, segment.end, segment.bulge);
                start('ARC', layer, owner);
                xy(10, arc.center);
                pair(40, arc.radius);
                pair(100, 'AcDbArc');
                pair(50, mod(degrees(arc.start_angle + Math.min(0, arc.sweep)), 360));
                pair(51, mod(degrees(arc.start_angle + Math.max(0, arc.sweep)), 360));
            } else if (entity.vertices) {
                start('LWPOLYLINE', layer);
                pairs([90, entity.vertices.length], [70, entity.closed ? 1 : 0]);
                for (const vertex of entity.vertices) pairs([10, vertex[0]], [20, vertex[1]], [42, vertex[2]]);
            } else if (entity.kind === 'point') {
                start('POINT', layer);
                xy(10, entity.p);
            } else if (entity.kind === 'ellipse') {
                start('ELLIPSE', layer);
                xy(10, entity.center);
                xy(11, entity.major);
                pairs([40, entity.ratio], [41, 0], [42, TAU]);
            } else if (entity.kind === 'spline') {
                const knots = clampedCubicKnots(entity.points.length);
                start('SPLINE', layer);
                pairs([70, 8], [71, 3], [72, knots.length], [73, entity.points.length], [74, 0]);
                knots.forEach((knot) => pair(40, knot));
                entity.points.forEach((point) => xy(10, point));
            } else if (entity.kind === 'text') {
                if (
                    !entity.bold &&
                    !entity.italic &&
                    !entity.underline &&
                    (entity.nativeText || (entity.gostFont && entity.attachment === undefined)) &&
                    !/[\r\n]/.test(entity.text)
                ) {
                    const native = entity.nativeText;
                    const angle = entity.angle ?? 0;
                    start('TEXT', layer, owner);
                    xy(10, native ? add(entity.p, rotate(native.insertion, angle)) : entity.p);
                    pairs(
                        [40, entity.height],
                        [1, entity.text],
                        [41, entity.widthFactor ?? 1],
                        [50, degrees(angle)],
                        [51, degrees(entity.oblique ?? 0)],
                    );
                    if (entity.textStyle || entity.gostFont) pair(7, entity.textStyle || entity.gostFont || 'STANDARD');
                    if (native?.generation !== undefined) pair(71, native.generation);
                    if (native) {
                        pair(72, native.horizontal);
                        if (native.alignment || native.horizontal || native.vertical)
                            xy(11, add(entity.p, rotate(native.alignment ?? [0, 0], angle)));
                    }
                    pair(100, 'AcDbText');
                    if (native) pair(73, native.vertical);
                } else {
                    start('MTEXT', layer, owner);
                    if (entity.textStyle || entity.gostFont) pair(7, entity.textStyle || entity.gostFont || 'STANDARD');
                    const alignment = entity.align === 'center' ? 2 : entity.align === 'right' ? 3 : 1;
                    const native = entity.nativeText;
                    const attachment =
                        entity.attachment ??
                        (native
                            ? (native.vertical === 3 ? 0 : native.vertical === 2 || native.horizontal === 4 ? 3 : 6) +
                              alignment
                            : entity.top
                              ? alignment
                              : alignment + 6);
                    const offset = ((entity.width || 0) * (alignment - 1)) / 2;
                    xy(10, add(entity.p, rotate([offset, 0], entity.angle || 0)));
                    pairs(
                        [40, entity.height],
                        [41, entity.width || 0],
                        [71, attachment],
                        [50, degrees(entity.angle || 0)],
                    );
                    const raw = entity.rawText;
                    const characters = [
                        ...(raw !== undefined && readStyledText(raw).text === entity.text ? raw : styledText(entity)),
                    ];
                    let index = 0;
                    for (; index + 250 < characters.length; index += 250)
                        pair(3, characters.slice(index, index + 250).join(''));
                    pair(1, characters.slice(index).join(''));
                }
            } else if (entity.kind === 'dimension') {
                const block = blocks.get(entity);
                if (!block || block.kind !== 'dimension') throw Error(L('Invalid document'));
                const { name, parts } = block;
                const {
                    height,
                    arrowSize,
                    arrowWidth,
                    extensionOffset,
                    extensionOvershoot,
                    textGap,
                    decimals,
                    trimZeros,
                } = dimensionStyleValues(entity);
                const tolerance = entity.tolerance ?? dimensionTolerance('none');
                const aligned = entity.dim === 'aligned';
                const radial = entity.dim === 'radius' || entity.dim === 'diameter';
                const angular = entity.dim === 'angular';
                const flag = dimensionFlags[entity.dim] ?? 32;
                start('DIMENSION', layer);
                pairs([280, 0], [2, name], [3, 'Standard']);
                xy(10, parts.position);
                xy(11, parts.text.p);
                pair(53, degrees(parts.text.angle));
                pairs(
                    [70, flag],
                    [71, parts.text.attachment ?? 8],
                    [42, parts.measured],
                    [
                        1,
                        tolerance.format !== 'none' || entity.annotation ? parts.text.rawText : entity.override || '<>',
                    ],
                );
                if (radial) {
                    pair(100, entity.dim === 'diameter' ? 'AcDbDiametricDimension' : 'AcDbRadialDimension');
                    xy(15, entity.b);
                    pair(40, 0);
                } else {
                    pair(100, angular ? 'AcDb3PointAngularDimension' : 'AcDbAlignedDimension');
                    xy(13, entity.a);
                    xy(14, entity.b);
                    if (angular) xy(15, entity.center);
                    else if (!aligned) pairs([50, degrees(parts.rotation)], [100, 'AcDbRotatedDimension']);
                }
                pairs([1001, 'ACAD'], [1000, 'DSTYLE'], [1002, '{']);
                for (const [code, value] of [
                    [140, height],
                    [41, arrowSize],
                    [42, extensionOffset],
                    [44, extensionOvershoot],
                    [147, textGap],
                    [144, dimensionFactor(entity)],
                    [47, tolerance.upper],
                    [48, -tolerance.lower],
                    [146, tolerance.format === 'symmetric' ? 1 : Number(entity.annotation?.tolerance_scale) || 0.7],
                ] as const) {
                    pairs([1070, code], [1040, value]);
                }
                pairs(
                    [1070, 271],
                    [1070, decimals],
                    [1070, 78],
                    [1070, trimZeros ? 8 : 0],
                    [1070, 71],
                    [1070, 0],
                    [1070, 72],
                    [1070, 0],
                    [1002, '}'],
                );
                const source = entity.annotation ?? {};
                pairs(
                    ...annotationTags('dimension', {
                        ...source,
                        shelf_elbow: parts.shelfElbow,
                        source_binding: nativeBinding(entity, handles),
                        source_signature: undefined,
                        layout_version: 2,
                        extension_lines: source.extension_lines ?? true,
                        dimension_lines: source.dimension_lines ?? true,
                        arrow: source.arrow ?? '',
                        automatic: source.automatic !== false,
                        symbol_explicit: source.symbol_explicit ?? Boolean(source.symbol),
                        placement: typeof source.placement === 'string' ? source.placement : 'auto',
                        ...(radial && { radial_location: entity.p }),
                        ...tolerance,
                        decimals,
                        height,
                        arrow_size: arrowSize,
                        arrow_width: arrowWidth,
                        extension_offset: extensionOffset,
                        extension_overshoot: extensionOvershoot,
                        text_gap: textGap,
                        trim_zeros: trimZeros,
                        override: entity.override ?? '',
                        tolerance_decimals: source.tolerance_decimals ?? 4,
                    }),
                );
            } else if (entity.kind === 'leader') {
                const block = blocks.get(entity);
                if (!block || block.kind !== 'leader') throw Error(L('Invalid document'));
                start('INSERT', layer);
                pair(2, block.name);
                xy(10, [0, 0]);
                const [anchor, elbow, end] = entity.points;
                pairs(
                    ...annotationTags('macro', {
                        tool: 'leader',
                        x: anchor[0],
                        y: anchor[1],
                        anchor: [0, 0],
                        elbow: sub(elbow, anchor),
                        shelf_end: sub(end, anchor),
                        shelf_length: dist(elbow, end),
                        shelf_side: end[0] < elbow[0] ? -1 : 1,
                        label: entity.text,
                        height: entity.height,
                        head: entity.headStyle ?? leaderDefaults.headStyle,
                        arrow_length: entity.arrowLength ?? leaderDefaults.arrowLength,
                        arrow_width: entity.arrowWidth ?? leaderDefaults.arrowWidth,
                    }),
                );
            } else if (entity.kind === 'symbol') {
                const block = blocks.get(entity);
                if (!block || block.kind !== 'symbol') throw Error(L('Invalid document'));
                start('INSERT', layer);
                pair(2, block.name);
                xy(10, entity.p);
                const scale = entity.scale;
                pairs(
                    [41, scale],
                    [42, scale],
                    [43, scale],
                    [50, degrees(Number.isFinite(entity.angle) ? Number(entity.angle) : 0)],
                    ...annotationTags(entity.family, symbolNativeParameters(entity)),
                );
            } else if (entity.kind === 'hatch' && entity.pattern === 'gost_wood' && !entity.solid) {
                const block = blocks.get(entity);
                if (!block || block.kind !== 'wood') throw Error(L('Invalid document'));
                start('INSERT', layer, owner);
                pair(2, block.name);
                xy(10, [0, 0]);
                pairs(
                    ...annotationTags('hatch', {
                        pattern: 'gost_wood',
                        scale: entity.patternScale ?? 1,
                        angle: degrees(entity.angle ?? 0),
                        solid: false,
                    }),
                );
            } else if (entity.kind === 'hatch' && entity.nativeSolid) {
                const vertices = entity.loops[0].vertices;
                if (vertices.length !== 3 && vertices.length !== 4) throw Error(L('Invalid document'));
                start('SOLID', layer, owner);
                xy(10, vertices[0]);
                xy(11, vertices[1]);
                xy(12, required(vertices.at(-1)));
                xy(13, required(vertices[2]));
            } else if (entity.kind === 'hatch') {
                start('HATCH', layer, owner);
                xy(10, [0, 0]);
                pairs(
                    [210, 0],
                    [220, 0],
                    [230, 1],
                    [2, entity.solid ? 'SOLID' : (entity.pattern ?? 'ANSI31')],
                    [70, entity.solid ? 1 : 0],
                    [71, 0],
                    [91, entity.loops.length],
                );
                entity.loops.forEach((loop, index) => {
                    pairs([92, index === 0 ? 3 : 2], [72, 1], [73, 1], [93, loop.vertices.length]);
                    for (const vertex of loop.vertices) pairs([10, vertex[0]], [20, vertex[1]], [42, vertex[2]]);
                    pair(97, 0);
                });
                pairs([75, 0], [76, entity.pattern ? 2 : 1]);
                if (!entity.solid) {
                    const families = hatchFamilies(entity);
                    pairs(
                        [52, degrees(entity.angle ?? 0)],
                        [41, entity.patternScale ?? 1],
                        [77, 0],
                        [78, families.length],
                    );
                    for (const family of families) {
                        pairs(
                            [53, degrees(family.angle)],
                            [43, family.base[0]],
                            [44, family.base[1]],
                            [45, family.offset[0]],
                            [46, family.offset[1]],
                            [79, family.dashes.length],
                        );
                        family.dashes.forEach((value) => pair(49, value));
                    }
                }
                pair(98, 0);
                if (entity.pattern)
                    pairs(
                        ...annotationTags('hatch', {
                            pattern: entity.pattern,
                            scale: entity.patternScale ?? 1,
                            angle: degrees(entity.angle ?? 0),
                            solid: !!entity.solid,
                        }),
                    );
            } else throw Error(template('Unsupported entity {0}', kind));
            // Apply detached graphic attributes to standalone DXF exports as well.
            if ('attributeSnapshot' in entity && entity.attributeSnapshot) {
                const attrs = entity.attributeSnapshot.tags.filter(
                    ([code]) =>
                        ATTRIBUTE_CODES.includes(code) ||
                        (entity.vertices &&
                            entity.closed !== undefined &&
                            code === 43 &&
                            !['line', 'arc', 'circle'].includes(kind)),
                );
                for (const [code, value] of attrs) {
                    const end = out.length;
                    let index = startIndex;
                    while (index < end && out[index] !== '1001' && out[index] !== String(code)) index += 2;
                    if (index < end && out[index] === String(code)) out[index + 1] = value;
                    else {
                        let subclass = startIndex;
                        while (subclass < end && !(out[subclass] === '100' && out[subclass + 1] !== 'AcDbEntity'))
                            subclass += 2;
                        if (code === 43) {
                            let count = subclass;
                            while (count < end && out[count] !== '70') count += 2;
                            if (count < end) out.splice(count + 2, 0, String(code), value);
                        } else out.splice(subclass, 0, String(code), value);
                    }
                }
            }
        }

        /**
         * @param {Point2[]} head
         * @param {string} layer
         * @param {string | undefined} owner
         */
        function emitTriangle(head: Point2[], layer: string, owner: string | undefined) {
            start('SOLID', layer, owner);
            [...head, required(head[2])].forEach((point, index) => xy(10 + index, point));
        }

        /**
         * @param {LeaderParts} parts
         * @param {{ arrowWidth?: number }} entity
         * @param {string | undefined} owner
         */
        function emitLeader(parts: LeaderParts, entity: { arrowWidth?: number }, owner: string | undefined) {
            const [tip, left, right] = parts.head;
            /**
             * @param {Point2} startPoint
             * @param {Point2} endPoint
             */
            const line = (startPoint: Point2, endPoint: Point2) =>
                emit(segmentEntity(new G.Segment(startPoint, endPoint)), '0', owner);
            const headStyle = 'headStyle' in parts ? parts.headStyle : undefined;
            if (!tip || !left || !right) return;
            if (headStyle === 'filled') emitTriangle(parts.head, '0', owner);
            if (headStyle === 'dot') {
                const radius = (entity.arrowWidth ?? Number.NaN) / 2;
                const ring = Array.from({ length: 16 }, (_, index) =>
                    add(tip, rotate([radius, 0], (index * TAU) / 16)),
                );
                ring.forEach((point, index) =>
                    emitTriangle([tip, point, required(ring[(index + 1) % ring.length])], '0', owner),
                );
            }
            if (headStyle === 'open' || headStyle === 'closed') {
                line(tip, left);
                line(tip, right);
                if (headStyle === 'closed') line(left, right);
            }
        }

        /**
         * @param {import('../types.js').DraftParameters|undefined} style
         * @param {import('../types.js').SymbolPrimitive} primitive
         * @param {string} owner
         */
        function emitSymbolPrimitive(
            primitive: import('../types.js').SymbolPrimitive,
            owner: string,
            style: import('../types.js').DraftParameters | undefined,
        ) {
            if (primitive.type === 'ellipse') {
                start('ELLIPSE', '0', owner, '', 0, '', style);
                xy(10, primitive.center);
                const { rx, ry } = primitive;
                xy(11, rx >= ry ? [rx, 0] : [0, ry]);
                pairs([40, Math.min(rx, ry) / Math.max(rx, ry)], [41, 0], [42, TAU]);
            } else if (primitive.type === 'line') {
                start('LINE', '0', owner, '', primitive.weight, primitive.linetype, style);
                xy(10, primitive.a);
                xy(11, primitive.b);
            } else if (primitive.type === 'circle') {
                if (primitive.filled) {
                    start('HATCH', '0', owner, '', 0, '', style);
                    xy(10, [0, 0]);
                    pairs(
                        [210, 0],
                        [220, 0],
                        [230, 1],
                        [2, 'SOLID'],
                        [70, 1],
                        [71, 0],
                        [91, 1],
                        [92, 1],
                        [93, 1],
                        [72, 2],
                        [10, primitive.center[0]],
                        [20, primitive.center[1]],
                        [40, primitive.radius],
                        [50, 0],
                        [51, 360],
                        [73, 1],
                        [97, 0],
                        [75, 0],
                        [76, 1],
                        [98, 0],
                    );
                    return;
                }
                start('CIRCLE', '0', owner, '', primitive.weight, primitive.weight ? 'CONTINUOUS' : '', style);
                xy(10, primitive.center);
                pair(40, primitive.radius);
            } else if (primitive.type === 'arc') {
                start('ARC', '0', owner, '', primitive.weight, primitive.weight ? 'CONTINUOUS' : '');
                xy(10, primitive.center);
                pair(40, primitive.radius);
                pair(100, 'AcDbArc');
                pair(50, degrees(primitive.start));
                pair(51, degrees(primitive.start + primitive.sweep));
            } else if (primitive.type === 'triangle') {
                start('SOLID', '0', owner, '', 0, '', style);
                [...primitive.points, primitive.points[2]].forEach((point, i) => xy(10 + i, point));
            } else if (primitive.attachment === 5) {
                emit(
                    {
                        kind: 'text',
                        p: primitive.p,
                        text: primitive.text,
                        gostFont: primitive.gostFont,
                        height: primitive.height,
                        angle: primitive.angle,
                        align: primitive.align,
                        attachment: 5,
                        top: false,
                    },
                    '0',
                    owner,
                );
            } else {
                start('TEXT', '0', owner, '', 0, '', style);
                xy(10, primitive.p);
                pairs([40, primitive.height], [1, primitive.text], [50, degrees(primitive.angle)]);
                if (primitive.gostFont) pair(7, primitive.gostFont);
                if (primitive.align === 'center') {
                    pair(72, 1);
                    xy(11, primitive.p);
                }
                pair(100, 'AcDbText');
                if (primitive.align === 'center') pair(73, 1);
            }
        }

        pairs(
            [0, 'SECTION'],
            [2, 'HEADER'],
            [9, '$ACADVER'],
            [1, 'AC1021'],
            [9, '$INSUNITS'],
            [70, store.document.units ?? 4],
            [0, 'ENDSEC'],
            [0, 'SECTION'],
            [2, 'TABLES'],
            [0, 'TABLE'],
            [2, 'LAYER'],
            [5, '80'],
            [330, '0'],
            [100, 'AcDbSymbolTable'],
            [70, Object.keys(layers).length],
        );
        for (const [name, layer] of Object.entries(layers)) {
            pairs(
                [0, 'LAYER'],
                [5, (handle++).toString(16).toUpperCase()],
                [100, 'AcDbSymbolTableRecord'],
                [100, 'AcDbLayerTableRecord'],
                [2, name],
                [70, layer.locked ? 4 : 0],
                [62, layer.visible ? 7 : -7],
                [6, 'CONTINUOUS'],
                [420, parseInt(layer.color.slice(1), 16)],
            );
        }
        pairs([0, 'ENDTAB']);
        /** @type {Map<string, string>} */
        const fonts: Map<string, string> = new Map();
        for (const entity of new Set([...list, ...blockEntities])) {
            if (entity.kind === 'dimension' && entity.annotation?.gostFont)
                fonts.set(entity.annotation.gostFont, entity.annotation.gostFont);
            else if (entity.kind === 'block') {
                for (const member of entity.members)
                    if (member.kind === 'text' && (member.gostFont || member.textFont)) {
                        const font = member.gostFont || member.textFont || '';
                        fonts.set(member.textStyle || font, font);
                    }
            } else if (entity.kind === 'text' && (entity.gostFont || entity.textFont)) {
                const font = entity.gostFont || entity.textFont || '';
                fonts.set(entity.textStyle || font, font);
            }
        }
        for (const block of blocks.values()) {
            if (block.kind === 'symbol')
                for (const primitive of block.primitives)
                    if (primitive.type === 'text' && primitive.gostFont)
                        fonts.set(primitive.gostFont, primitive.gostFont);
            if (block.kind === 'leader' && block.parts.text.gostFont)
                fonts.set(block.parts.text.gostFont, block.parts.text.gostFont);
        }
        if (fonts.size) {
            pairs([0, 'TABLE'], [2, 'STYLE'], [5, '84'], [330, '0'], [100, 'AcDbSymbolTable'], [70, fonts.size]);
            for (const [style, font] of fonts) {
                pairs(
                    [0, 'STYLE'],
                    [5, (handle++).toString(16).toUpperCase()],
                    [330, '84'],
                    [100, 'AcDbSymbolTableRecord'],
                    [100, 'AcDbTextStyleTableRecord'],
                    [2, style],
                    [70, 0],
                    [40, 0],
                    [41, 1],
                    [50, 0],
                    [71, 0],
                    [42, 0],
                    [3, /^GOST_[AB]U$/i.test(font) ? font + '.shx' : font],
                    [4, ''],
                );
            }
            pairs([0, 'ENDTAB']);
        }
        const definitions = new Set(blocks.values());
        if (definitions.size || list.some((e) => e.kind === 'hatch' && e.pattern)) {
            pairs(
                [0, 'TABLE'],
                [2, 'APPID'],
                [5, '82'],
                [330, '0'],
                [100, 'AcDbSymbolTable'],
                [70, 1],
                [0, 'APPID'],
                [5, '83'],
                [330, '82'],
                [100, 'AcDbSymbolTableRecord'],
                [100, 'AcDbRegAppTableRecord'],
                [2, annotationApp],
                [70, 0],
                [0, 'ENDTAB'],
            );
        }
        if (definitions.size) {
            pairs(
                [0, 'TABLE'],
                [2, 'BLOCK_RECORD'],
                [5, '81'],
                [330, '0'],
                [100, 'AcDbSymbolTable'],
                [70, definitions.size],
            );
            for (const block of definitions) {
                block.owner = (handle++).toString(16).toUpperCase();
                pairs(
                    [0, 'BLOCK_RECORD'],
                    [5, block.owner],
                    [330, '81'],
                    [100, 'AcDbSymbolTableRecord'],
                    [100, 'AcDbBlockTableRecord'],
                    [2, block.name],
                    [340, '0'],
                    [70, 0],
                    [280, 1],
                    [281, 0],
                );
            }
            pairs([0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'BLOCKS']);
            const emitted = new Set();
            for (const [entity, block] of blocks) {
                if (emitted.has(block)) continue;
                emitted.add(block);
                const { name } = block;
                const owner = String(block.owner);
                pairs(
                    [0, 'BLOCK'],
                    [5, (handle++).toString(16).toUpperCase()],
                    [330, owner],
                    [100, 'AcDbEntity'],
                    [8, '0'],
                    [100, 'AcDbBlockBegin'],
                    [2, name],
                    [70, block.kind === 'dimension' ? 1 : 0],
                );
                xy(10, [0, 0]);
                pairs([3, name], [1, '']);
                if (block.kind === 'user') {
                    block.members.forEach((member) => emit(member, member.layer, owner));
                } else if (block.kind === 'wood') {
                    const shape = block.shape;
                    emit(
                        {
                            ...shape,
                            solid: true,
                            pattern: undefined,
                            nativeSolid: false,
                            attributeSnapshot: { type: 'HATCH', tags: [[60, '1']] },
                        },
                        '0',
                        owner,
                    );
                    for (const arc of woodArcs({ ...shape, patternScale: shape.woodScale ?? shape.patternScale })) {
                        emit(
                            {
                                ...entities.makeArc(arc.center, arc.radius, arc.start, arc.sweep),
                                attributeSnapshot: {
                                    type: 'ARC',
                                    tags: [
                                        [62, '0'],
                                        [370, '-2'],
                                        [6, 'BYBLOCK'],
                                    ],
                                },
                            },
                            '0',
                            owner,
                        );
                    }
                } else if (block.kind === 'symbol') {
                    block.primitives.forEach((primitive) => emitSymbolPrimitive(primitive, owner, block.style));
                } else if (block.kind === 'dimension') {
                    const { parts } = block;
                    parts.lines.forEach((line) =>
                        emit(segmentEntity(new G.Segment(required(line[0]), required(line[1]))), '0', owner),
                    );
                    if ('arc' in parts && parts.arc) {
                        const { center, radius, start: angle, sweep } = parts.arc;
                        start('ARC', '0', owner);
                        xy(10, center);
                        pairs(
                            [40, radius],
                            [100, 'AcDbArc'],
                            [50, mod(degrees(angle), 360)],
                            [51, mod(degrees(angle + sweep), 360)],
                        );
                    }
                    parts.arrows.forEach((head) => emitTriangle(head, '0', owner));
                    emit(parts.text, '0', owner);
                } else {
                    const { parts } = block;
                    parts.lines.forEach((line) =>
                        emit(segmentEntity(new G.Segment(required(line[0]), required(line[1]))), '0', owner),
                    );
                    emitLeader(parts, entity, owner);
                    emit({ kind: 'text', ...parts.text }, '0', owner);
                }
                pairs(
                    [0, 'ENDBLK'],
                    [5, (handle++).toString(16).toUpperCase()],
                    [330, owner],
                    [100, 'AcDbEntity'],
                    [8, '0'],
                    [100, 'AcDbBlockEnd'],
                );
            }
        }
        pairs([0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']);
        // Each editable model entity emits one DXF record. Block members have already been written.
        list.forEach((entity, i) => {
            if (!handles.has(entity.id)) handles.set(entity.id, (handle + i).toString(16).toUpperCase());
        });
        list.forEach((entity) => emit(entity));
        pairs([0, 'ENDSEC'], [0, 'EOF']);
        return out.join('\n') + '\n';
    }
    return writeDxf;
}
