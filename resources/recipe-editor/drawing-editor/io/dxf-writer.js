// @ts-check
/** @import { DrawingStore, EntityGeometry } from '../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { annotationApp, annotationTags } from '../document/annotation-data.js';
import { dimensionParts, dimensionStyleValues, dimensionTolerance } from '../geometry/dimension.js';
import { leaderDefaults } from '../geometry/leader.js';
import { styledText } from '../geometry/text.js';
import { rotate } from '../../js/core/math.js';
import { L, template } from '../i18n.js';
import { dimensionFactor } from '../document/units.js';
import { leaderDrawing } from '../document/leader-shape.js';

const { add, mod, degrees, sub, dist, TAU } = G;

// Serializes the editable document as a DXF drawing. Geometry helpers and
// block generation mirror the MiniCAD writer so native files round-trip.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {EntityGeometry} deps.entities
 */
export function createDxfWriter({ store, entities }) {
    const { contour, segmentEntity, segments } = entities;

    return function writeDxf(list = store.entities(), layers = store.document.layers) {
        const blocks = new Map(
            list
                .filter((entity) => entity.kind === 'dimension' || entity.kind === 'leader')
                .map((entity, index) => [
                    entity,
                    {
                        owner: undefined,
                        name: (entity.kind === 'dimension' ? '*D' : 'MC_MACRO_LEADER_') + (index + 1),
                        parts: entity.kind === 'dimension' ? dimensionParts(entity) : leaderDrawing(entity),
                    },
                ]),
        );
        const out = [];
        let handle = 256;
        const pair = (code, value) => out.push(String(code), String(value));
        const pairs = (...entries) => entries.forEach(([code, value]) => pair(code, value));
        const xy = (code, point) => pairs([code, point[0]], [code + 10, point[1]], [code + 20, 0]);
        const start = (type, layer, owner) =>
            pairs(
                [0, type],
                [5, (handle++).toString(16).toUpperCase()],
                ...(owner ? [[330, owner]] : []),
                [100, 'AcDbEntity'],
                [8, layer],
                [
                    100,
                    {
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
                    }[type],
                ],
            );

        function emit(entity, layer = entity.layer || '0', owner) {
            if (entity.kind === 'line' && entity.vertices.length === 2) {
                start('LINE', layer, owner);
                xy(10, entity.vertices[0]);
                xy(11, entity.vertices[1]);
            } else if (entity.kind === 'circle') {
                const circle = G.circle_geometry(contour(entity));
                if (!circle) throw Error(L('Invalid circle'));
                start('CIRCLE', layer, owner);
                xy(10, circle[0]);
                pair(40, circle[1]);
            } else if (entity.kind === 'arc' && entity.vertices.length === 2) {
                const [segment] = segments(entity);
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
                const n = entity.points.length - 1;
                const k = 3;
                const knots = Array.from({ length: n + k + 2 }, (_, index) =>
                    index <= k ? 0 : index >= n + 1 ? 1 : (index - k) / (n + 1 - k),
                );
                start('SPLINE', layer);
                pairs([70, 8], [71, 3], [72, knots.length], [73, entity.points.length], [74, 0]);
                knots.forEach((knot) => pair(40, knot));
                entity.points.forEach((point) => xy(10, point));
            } else if (entity.kind === 'text') {
                if (
                    !entity.bold &&
                    !entity.italic &&
                    !entity.underline &&
                    entity.gostFont &&
                    entity.attachment === undefined &&
                    !/[\r\n]/.test(entity.text)
                ) {
                    start('TEXT', layer, owner);
                    xy(10, entity.p);
                    pairs(
                        [40, entity.height],
                        [1, entity.text],
                        [7, entity.textStyle || entity.gostFont],
                        [41, entity.widthFactor ?? 1],
                        [50, degrees(entity.angle || 0)],
                        [51, degrees(entity.oblique || 0)],
                        [100, 'AcDbText'],
                    );
                    return;
                }
                start('MTEXT', layer, owner);
                if (entity.gostFont) pair(7, entity.textStyle || entity.gostFont);
                const alignment = entity.align === 'center' ? 2 : entity.align === 'right' ? 3 : 1;
                const offset = ((entity.width || 0) * (alignment - 1)) / 2;
                xy(10, add(entity.p, rotate([offset, 0], entity.angle || 0)));
                pairs(
                    [40, entity.height],
                    [41, entity.width || 0],
                    [71, entity.attachment ?? (entity.top ? alignment : alignment + 6)],
                    [50, degrees(entity.angle || 0)],
                );
                const characters = [...(entity.rawText ?? styledText(entity))];
                let index = 0;
                for (; index + 250 < characters.length; index += 250)
                    pair(3, characters.slice(index, index + 250).join(''));
                pair(1, characters.slice(index).join(''));
            } else if (entity.kind === 'dimension') {
                const { name, parts } = blocks.get(entity);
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
                const flag = { radius: 164, diameter: 163, angular: 165, aligned: 33 }[entity.dim] ?? 32;
                start('DIMENSION', layer);
                pairs([280, 0], [2, name], [3, 'Standard']);
                xy(10, parts.position);
                xy(11, entity.textPosition ?? parts.midpoint);
                pairs(
                    [70, flag],
                    [71, 5],
                    [42, parts.measured],
                    [
                        1,
                        tolerance.format !== 'none' || entity.annotation
                            ? 'rawText' in parts.text
                                ? parts.text.rawText
                                : undefined
                            : entity.override || '<>',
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
                ]) {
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
                        ...(radial && { placement: entity.p }),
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
                start('INSERT', layer);
                pair(2, blocks.get(entity).name);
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
            } else if (entity.kind === 'hatch') {
                start('HATCH', layer);
                xy(10, [0, 0]);
                pairs(
                    [210, 0],
                    [220, 0],
                    [230, 1],
                    [2, entity.solid ? 'SOLID' : 'ANSI31'],
                    [70, entity.solid ? 1 : 0],
                    [71, 0],
                    [91, entity.loops.length],
                );
                entity.loops.forEach((loop, index) => {
                    pairs([92, index === 0 ? 3 : 2], [72, 1], [73, 1], [93, loop.vertices.length]);
                    for (const vertex of loop.vertices) pairs([10, vertex[0]], [20, vertex[1]], [42, vertex[2]]);
                    pair(97, 0);
                });
                pairs([75, 0], [76, 1]);
                if (!entity.solid) {
                    pairs(
                        [52, degrees(entity.angle)],
                        [41, 1],
                        [77, 0],
                        [78, 1],
                        [53, degrees(entity.angle)],
                        [43, 0],
                        [44, 0],
                        [45, -Math.sin(entity.angle) * entity.spacing],
                        [46, Math.cos(entity.angle) * entity.spacing],
                        [79, 0],
                    );
                }
                pair(98, 0);
            } else throw Error(template('Unsupported entity {0}', entity.kind));
        }

        function emitTriangle(head, layer, owner) {
            start('SOLID', layer, owner);
            [...head, head[2]].forEach((point, index) => xy(10 + index, point));
        }

        function emitLeader(parts, entity, owner) {
            const [tip, left, right] = parts.head;
            const line = (startPoint, endPoint) => emit(segmentEntity(new G.Segment(startPoint, endPoint)), '0', owner);
            if (parts.headStyle === 'filled') emitTriangle(parts.head, '0', owner);
            if (parts.headStyle === 'dot') {
                const radius = entity.arrowWidth / 2;
                const ring = Array.from({ length: 16 }, (_, index) =>
                    add(tip, rotate([radius, 0], (index * TAU) / 16)),
                );
                ring.forEach((point, index) => emitTriangle([tip, point, ring[(index + 1) % ring.length]], '0', owner));
            }
            if (parts.headStyle === 'open' || parts.headStyle === 'closed') {
                line(tip, left);
                line(tip, right);
                if (parts.headStyle === 'closed') line(left, right);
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
        const fonts = new Map();
        for (const entity of list) {
            if (entity.kind === 'dimension' && entity.annotation?.gostFont)
                fonts.set(entity.annotation.gostFont, entity.annotation.gostFont);
            else if (entity.kind === 'text' && entity.gostFont)
                fonts.set(entity.textStyle || entity.gostFont, entity.gostFont);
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
        if (blocks.size) {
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
            pairs(
                [0, 'TABLE'],
                [2, 'BLOCK_RECORD'],
                [5, '81'],
                [330, '0'],
                [100, 'AcDbSymbolTable'],
                [70, blocks.size],
            );
            for (const block of blocks.values()) {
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
            for (const [entity, { name, parts, owner }] of blocks) {
                pairs(
                    [0, 'BLOCK'],
                    [5, (handle++).toString(16).toUpperCase()],
                    [330, owner],
                    [100, 'AcDbEntity'],
                    [8, '0'],
                    [100, 'AcDbBlockBegin'],
                    [2, name],
                    [70, entity.kind === 'dimension' ? 1 : 0],
                );
                xy(10, [0, 0]);
                pairs([3, name], [1, '']);
                parts.lines.forEach((line) => emit(segmentEntity(new G.Segment(line[0], line[1])), '0', owner));
                if (parts.arc) {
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
                if (entity.kind === 'dimension') parts.arrows.forEach((head) => emitTriangle(head, '0', owner));
                else emitLeader(parts, entity, owner);
                emit({ kind: 'text', ...parts.text }, '0', owner);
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
        list.forEach((entity) => emit(entity));
        pairs([0, 'ENDSEC'], [0, 'EOF']);
        return out.join('\n') + '\n';
    };
}
