import { drawInscription, strokeRun } from './fonts.js';
import type {
    DrawingDrag,
    DrawingStore,
    EntityGeometry,
    NativeView,
    RenderInput,
    Shape,
    SnapTarget,
    Viewport,
} from '../types.js';
import type { Point2 } from '../../types.js';

type DrawableText = {
    p: Point2;
    height: number;
    text: string;
    width?: number;
    align?: string;
    angle?: number;
    attachment?: number;
    nativeText?: import('../types.js').TextShape['nativeText'];
    widthFactor?: number;
    oblique?: number;
    top?: boolean;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    gostFont?: string;
    stack?: { top: string; bottom: string; scale: number; end: string };
};
type RendererSurface = {
    context: CanvasRenderingContext2D;
    draw: (entity: Shape & { layer?: string }, highlight?: boolean, ghost?: boolean) => void;
    fillTriangle: (triangle: Point2[]) => void;
    path: (entity: Shape) => void;
    render: (options?: RenderInput) => void;
    screen: (point: readonly number[]) => Point2;
    strokeLine: (start: Point2, end: Point2) => void;
    textDraw: (entity: DrawableText) => void;
};

import { gostText } from '../geometry/gost.js';
import { Geometry as G } from '../geometry/geometry.js';
import { BoundsIndex, expandedBounds } from '../geometry/spatial-index.js';
import { woodArcs } from '../geometry/hatch-wood.js';
import { drawHatchFamilies, hatchFamilies } from '../geometry/hatch-patterns.js';
import { aciColor } from '../geometry/aci-colors.js';
import { tagValue } from '../document/dxf-document.js';
import { required } from '../document/required.js';
import { dimensionParts } from '../geometry/dimension.js';
import { leaderDrawing } from '../document/leader-shape.js';
import { symbolDrawing } from '../geometry/symbols.js';

const { add, mul, mod, TAU } = G;
const PREVIEW_COLOR = '#3b82f6';

// MiniCAD app/ui/theme.py and app/ui/rendering/selection.py.
const textSelection = '#00ff66';
const selection = '#ffffff';

/**
 * @param {string | undefined} value
 * @returns {CanvasTextAlign}
 */
function canvasTextAlign(value: string | undefined): CanvasTextAlign {
    if (value === 'center' || value === 'end' || value === 'left' || value === 'right' || value === 'start')
        return value;
    return 'left';
}

// Draws the document, native references, command previews and canvas overlays.
// It never mutates editor state: every input arrives through the render call.
/**
 * @param {object} deps
 * @param {CanvasRenderingContext2D} deps.context
 * @param {Viewport} deps.viewport
 * @param {DrawingStore} deps.store
 * @param {NativeView} deps.nativeView
 * @param {EntityGeometry} deps.entities
 * @param {()=>number|undefined} [deps.getDraftTarget]
 * @param {() => string} deps.getMode
 * @param {() => number} deps.getGridStep
 * @param {() => number} deps.getDefaultGridStep
 * @param {() => boolean} deps.getGridVisible
 */
export function createRenderer({
    getDraftTarget,
    context,
    viewport,
    store,
    nativeView,
    entities,
    getMode,
    getGridStep,
    getDefaultGridStep,
    getGridVisible,
}: {
    context: CanvasRenderingContext2D;
    viewport: Viewport;
    store: DrawingStore;
    nativeView: NativeView;
    entities: EntityGeometry;
    getDraftTarget?: () => number | undefined;
    getMode: () => string;
    getGridStep: () => number;
    getDefaultGridStep: () => number;
    getGridVisible: () => boolean;
}) {
    /** @type {((renderer: RendererSurface) => void) | undefined} */
    let previewPainter: ((renderer: RendererSurface) => void) | undefined;
    /** @type {WeakMap<import('../types.js').HatchShape,ReturnType<typeof woodArcs>>} */
    let woodCache: WeakMap<import('../types.js').HatchShape, ReturnType<typeof woodArcs>> = new WeakMap();
    /** @type {Map<number,import('../types.js').DxfRecord>} */
    let records: Map<number, import('../types.js').DxfRecord> = new Map();
    store.subscribe((entry) => {
        woodCache = new WeakMap();
        if (!entry) records = new Map(store.imported?.source.entities.map((record) => [record.id, record]));
    });

    /**
     * @param {readonly number[]} point
     * @returns {Point2}
     */
    const screen = (point: readonly number[]): Point2 => viewport.screen(point);

    /** @param {Shape} entity */
    function path(entity: Shape) {
        if (!entity.vertices) return;
        const segments = entities.segments(entity);
        if (!segments.length) return;
        context.moveTo(...screen(segments[0].start));
        for (const segment of segments) {
            if (Math.abs(segment.bulge) < 1e-12) context.lineTo(...screen(segment.end));
            else {
                const arc = G.arc_from_bulge(segment.start, segment.end, segment.bulge);
                context.arc(
                    ...screen(arc.center),
                    arc.radius * viewport.zoom,
                    -arc.start_angle,
                    -(arc.start_angle + arc.sweep),
                    arc.sweep > 0,
                );
            }
        }
        if (entity.closed) context.closePath();
    }

    /**
     * @param {Point2} start
     * @param {Point2} end
     */
    function strokeLine(start: Point2, end: Point2) {
        context.beginPath();
        context.moveTo(...screen(start));
        context.lineTo(...screen(end));
        context.stroke();
    }

    /** @param {Point2[]} triangle */
    function fillTriangle(triangle: Point2[]) {
        const [a, b, c] = triangle;
        context.beginPath();
        context.moveTo(...screen(a));
        context.lineTo(...screen(b));
        context.lineTo(...screen(c));
        context.closePath();
        context.fill();
    }

    /** @param {DrawableText} entity */
    function textDraw(entity: DrawableText) {
        const lines = entities.textLines(entity);
        const offset = (entity.width || 0) * (entity.align === 'center' ? 0.5 : entity.align === 'right' ? 1 : 0);
        const row = entity.attachment === undefined ? undefined : Math.floor((entity.attachment - 1) / 3);
        const native = entity.nativeText;
        const height = entity.height;
        const top = row !== undefined ? (-(height + (lines.length - 1) * height * 1.25) * row) / 2 : undefined;
        const baseline =
            top !== undefined
                ? top + height
                : native
                  ? native.horizontal === 4 || native.vertical === 2
                      ? height / 2
                      : native.vertical === 3
                        ? height
                        : 0
                  : entity.top
                    ? height
                    : 0;
        context.save();
        context.translate(...screen(entity.p));
        context.rotate(-(entity.angle || 0));
        if (entity.gostFont && entity.stack) {
            context.fillStyle = context.strokeStyle;
            if (entity.attachment !== 5) context.translate(0, (-entity.height * viewport.zoom) / 2);
            drawInscription(context, entity, entity.gostFont, entity.height * viewport.zoom, 'center');
            context.restore();
            return;
        }
        if (entity.italic) context.transform(1, 0, -0.22, 1, 0, 0);
        if (entity.bold) context.lineWidth *= 1.8;
        if (entity.underline) {
            const size = entity.height * viewport.zoom;
            context.font = size + 'px Arial';
            const align = entity.align === 'center' ? 0.5 : entity.align === 'right' ? 1 : 0;
            context.beginPath();
            lines.forEach((line, index) => {
                const width =
                    (gostText({ ...entity, text: line })?.width ?? 0) * viewport.zoom ||
                    context.measureText(line).width;
                const x = offset * viewport.zoom - align * width;
                const y = (baseline + height * (0.15 + index * 1.25)) * viewport.zoom;
                context.moveTo(x, y);
                context.lineTo(x + width, y);
            });
            context.stroke();
        }
        const runs = entity.gostFont ? lines.map((text) => gostText({ ...entity, text })) : undefined;
        if (runs && runs.every(Boolean)) {
            const align = entity.align === 'center' ? 0.5 : entity.align === 'right' ? 1 : 0;
            const first = baseline;
            context.beginPath();
            for (const [line, run] of runs.entries()) {
                if (!run) continue;
                strokeRun(context, run, viewport.zoom, offset - align * run.width, first + line * entity.height * 1.25);
            }
            context.stroke();
            context.restore();
            return;
        }
        context.font = `${entity.bold ? 'bold ' : ''}${Math.max(0.5, entity.height * viewport.zoom)}px Arial`;
        context.fillStyle = context.strokeStyle;
        context.textAlign = canvasTextAlign(entity.align);
        context.textBaseline =
            top !== undefined
                ? 'top'
                : native
                  ? native.horizontal === 4 || native.vertical === 2
                      ? 'middle'
                      : native.vertical === 3
                        ? 'top'
                        : native.vertical === 1
                          ? 'bottom'
                          : 'alphabetic'
                  : entity.top
                    ? 'top'
                    : 'alphabetic';
        if (native && !entity.gostFont && (entity.widthFactor !== undefined || entity.oblique !== undefined)) {
            const fit = native.horizontal === 3 || native.horizontal === 5;
            const alignment = native.alignment;
            const target = alignment
                ? Math.hypot(alignment[0] - native.insertion[0], alignment[1] - native.insertion[1]) * viewport.zoom
                : 0;
            const actual = context.measureText(lines[0] ?? '').width;
            const sx = fit && target && actual ? target / actual : (entity.widthFactor ?? 1);
            const flags = native.generation ?? 0;
            const xScale = sx * (flags & 2 ? -1 : 1),
                yScale = (native.horizontal === 3 ? sx : 1) * (flags & 4 ? -1 : 1),
                shear = -Math.tan(entity.oblique ?? 0);
            if (xScale !== 1 || yScale !== 1 || shear !== 0) context.transform(xScale, 0, shear, yScale, 0, 0);
        }
        const stack = entity.stack;
        if (stack) {
            const base = context.font;
            const side = context.measureText(stack.end).width;
            const body = context.measureText(lines[0]).width;
            const height = Math.max(0.5, entity.height * stack.scale * viewport.zoom);
            context.font = height + 'px Arial';
            const column = Math.max(context.measureText(stack.top).width, context.measureText(stack.bottom).width);
            const x = -(body + column + side) / 2;
            context.textAlign = 'left';
            context.textBaseline = 'middle';
            const dy = entity.attachment === 5 ? 0 : (-entity.height * viewport.zoom) / 2;
            context.fillText(stack.top, x + body, dy - height * 0.53);
            context.fillText(stack.bottom, x + body, dy + height * 0.53);
            context.font = base;
            context.fillText(lines[0], x, dy);
            context.fillText(stack.end, x + body + column, dy);
            context.textAlign = 'center';
            lines
                .slice(1)
                .forEach((line, index) =>
                    context.fillText(line, 0, dy + (index + 1) * entity.height * 1.25 * viewport.zoom),
                );
        } else
            lines.forEach((line, index) =>
                context.fillText(
                    line,
                    offset * viewport.zoom,
                    ((top ?? 0) + index * entity.height * 1.25) * viewport.zoom,
                ),
            );
        context.restore();
    }

    /**
     * @param {Shape & { layer?: string }} entity
     * @param {boolean} [highlight]
     * @param {boolean} [ghost]
     */
    function draw(entity: Shape & { layer?: string }, highlight: boolean = false, ghost: boolean = false) {
        context.save();
        const layerColor = entity.layer ? store.document.layers[entity.layer]?.color : undefined;
        const attributes =
            entity.attributeSnapshot?.tags ??
            records.get(entity.attributeSourceId ?? ('id' in entity && typeof entity.id === 'number' ? entity.id : -1))
                ?.tags ??
            [];
        const trueColor = Number(tagValue(attributes, 420) ?? -1);
        const aci = Number(tagValue(attributes, 62) ?? 256);
        const normal =
            Number.isInteger(trueColor) && trueColor >= 0 && trueColor <= 0xffffff
                ? '#' + trueColor.toString(16).padStart(6, '0')
                : (aciColor(aci) ?? (!layerColor || layerColor === '#e4e6eb' ? '#ffffff' : layerColor));
        const selected = entity.kind === 'text' ? textSelection : selection;
        context.strokeStyle = ghost ? PREVIEW_COLOR : highlight ? selected : normal;
        context.fillStyle = context.strokeStyle;
        context.lineWidth = ghost ? 1 : highlight && entity.kind !== 'text' ? 2.65 : 1.15;
        const linetype = tagValue(attributes, 6)?.trim().toUpperCase();
        if (linetype === 'DASHED' || linetype === 'DASHDOT') {
            const scale = Number(tagValue(attributes, 48) || 1) * viewport.zoom;
            if (Number.isFinite(scale) && scale > 0)
                context.setLineDash((linetype === 'DASHED' ? [12, 3] : [15, 1.5, 1.5, 1.5]).map((v) => v * scale));
        }
        if (entity.centerline) {
            if (!highlight && !ghost) context.strokeStyle = '#ff8000';
            if (entity.centerline === 'DASHDOT') context.setLineDash([15, 1.5, 1.5, 1.5].map((v) => v * viewport.zoom));
        }
        if (entity.kind === 'block') {
            for (const member of entities.blockMembers(entity)) {
                const layer = member.layer === '0' ? entity.layer : member.layer;
                if (!layer || store.visible({ layer })) draw({ ...member, layer }, highlight, ghost);
            }
        } else if (entity.kind === 'xline') {
            if (!highlight && !ghost) context.strokeStyle = '#ff80c0';
            const center = viewport.world([viewport.width / 2, viewport.height / 2]);
            const along = G.dot(G.sub(center, entity.p), entity.direction);
            const radius = Math.hypot(viewport.width, viewport.height) / (2 * viewport.zoom);
            strokeLine(
                add(entity.p, mul(entity.direction, along - radius)),
                add(entity.p, mul(entity.direction, along + radius)),
            );
        } else if (entity.vertices) {
            context.beginPath();
            path(entity);
            context.stroke();
        } else if (entity.kind === 'ellipse' || entity.kind === 'spline') {
            context.beginPath();
            const points =
                entity.kind === 'ellipse' ? entities.curvePoints(entity) : entities.splinePoints(entity.points);
            context.moveTo(...screen(points[0]));
            points.slice(1).forEach((point) => context.lineTo(...screen(point)));
            context.stroke();
        } else if (entity.kind === 'point') {
            const [x, y] = screen(entity.p);
            context.beginPath();
            context.arc(x, y, 3, 0, TAU);
            context.fill();
            context.stroke();
        } else if (entity.kind === 'text') textDraw(entity);
        else if (entity.kind === 'dimension') {
            const parts = dimensionParts(entity);
            parts.lines.forEach(([start, end]) => strokeLine(start, end));
            if ('arc' in parts && parts.arc) {
                const { center, radius, start, sweep } = parts.arc;
                context.beginPath();
                context.arc(...screen(center), radius * viewport.zoom, -start, -start - sweep, true);
                context.stroke();
            }
            parts.arrows.forEach(fillTriangle);
            if (highlight) {
                context.strokeStyle = context.fillStyle = textSelection;
                context.lineWidth = 1.15;
            }
            textDraw(parts.text);
        } else if (entity.kind === 'leader') {
            const drawing = leaderDrawing(entity);
            const { lines, head, text } = drawing;
            const headStyle = 'headStyle' in drawing ? drawing.headStyle : undefined;
            for (const [start, end] of lines) strokeLine(start, end);
            if (head.length) {
                const [tip, left, right] = head;
                if (headStyle === 'filled') fillTriangle(head);
                else if (headStyle === 'dot') {
                    context.beginPath();
                    context.arc(...screen(tip), ((entity.arrowWidth ?? Number.NaN) * viewport.zoom) / 2, 0, TAU);
                    context.fill();
                } else if (headStyle !== 'none') {
                    strokeLine(tip, left);
                    strokeLine(tip, right);
                    if (headStyle === 'closed') strokeLine(left, right);
                }
            }
            if (highlight) {
                context.strokeStyle = context.fillStyle = textSelection;
                context.lineWidth = 1.15;
            }
            textDraw(text);
        } else if (entity.kind === 'symbol') {
            for (const primitive of symbolDrawing(entity)) {
                context.save();
                if (!ghost && !highlight && entity.family === 'macro') {
                    const p = entity.parameters;
                    const color =
                        primitive.type === 'line' && primitive.linetype === 'DASHDOT'
                            ? p.centerline_color
                            : p.true_color != null
                              ? '#' + p.true_color.toString(16).padStart(6, '0')
                              : ['', '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffffff'][
                                    p.color ?? 256
                                ];
                    if (color) context.strokeStyle = context.fillStyle = color;
                }
                if (!ghost && !highlight && 'weight' in primitive && primitive.weight)
                    context.lineWidth = Math.max(1, primitive.weight / 25);
                if (primitive.type === 'line' && primitive.linetype === 'DASHDOT')
                    context.setLineDash([15, 1.5, 1.5, 1.5].map((v) => v * viewport.zoom));
                if (primitive.type === 'ellipse') {
                    context.beginPath();
                    context.ellipse(
                        ...screen(primitive.center),
                        primitive.rx * viewport.zoom,
                        primitive.ry * viewport.zoom,
                        -primitive.angle,
                        0,
                        TAU,
                    );
                    context.stroke();
                } else if (primitive.type === 'line') strokeLine(primitive.a, primitive.b);
                else if (primitive.type === 'circle') {
                    context.beginPath();
                    context.arc(...screen(primitive.center), primitive.radius * viewport.zoom, 0, TAU);
                    if (primitive.filled) context.fill();
                    else context.stroke();
                } else if (primitive.type === 'arc') {
                    context.beginPath();
                    context.arc(
                        ...screen(primitive.center),
                        primitive.radius * viewport.zoom,
                        -primitive.start,
                        -primitive.start - primitive.sweep,
                        true,
                    );
                    context.stroke();
                } else if (primitive.type === 'triangle') fillTriangle(primitive.points);
                else
                    textDraw({
                        p: primitive.p,
                        text: primitive.text,
                        gostFont: primitive.gostFont,
                        height: primitive.height,
                        angle: primitive.angle,
                        align: primitive.align,
                        attachment: primitive.attachment,
                        top: false,
                    });
                context.restore();
            }
        } else if (entity.kind === 'hatch') {
            context.beginPath();
            entity.loops.forEach(path);
            if (entity.solid) {
                context.fill('evenodd');
            } else {
                context.save();
                context.clip('evenodd');
                if (entity.pattern === 'gost_wood') {
                    let arcs = woodCache.get(entity);
                    if (!arcs) {
                        arcs = woodArcs(entity);
                        woodCache.set(entity, arcs);
                    }
                    for (const arc of arcs) {
                        context.beginPath();
                        context.arc(
                            ...screen(arc.center),
                            arc.radius * viewport.zoom,
                            -arc.start,
                            -arc.start - arc.sweep,
                            true,
                        );
                        context.stroke();
                    }
                } else
                    drawHatchFamilies(context, hatchFamilies(entity), entities.bounds(entity), screen, viewport.zoom);
                context.restore();
            }
            if (highlight) {
                context.beginPath();
                entity.loops.forEach(path);
                context.stroke();
            }
        }
        if (highlight && getMode() === 'Select') {
            const points = entity.vertices
                ? entity.vertices.map((vertex) => vertex.slice(0, 2))
                : entity.p
                  ? [entity.p]
                  : entity.points || [];
            context.fillStyle = selected;
            for (const point of points) {
                const [x, y] = screen(point);
                context.fillRect(x - 3, y - 3, 6, 6);
            }
        }
        context.restore();
    }

    function grid() {
        let step = getGridStep();
        if (!(step > 0 && Number.isFinite(step))) step = getDefaultGridStep();
        let spacing = step * viewport.zoom;
        if (!(spacing > 0 && Number.isFinite(spacing))) return;
        while (spacing < 8) spacing *= 10;
        context.lineWidth = 1;
        // Anchor every fifth line to the drawing origin, including after a pan.
        for (const major of [false, true]) {
            context.strokeStyle = major ? '#414141' : '#303030';
            context.beginPath();
            const interval = major ? spacing * 5 : spacing;
            for (let x = mod(viewport.ox, interval); x < viewport.width; x += interval) {
                const px = Math.floor(x) + 0.5;
                context.moveTo(px, 0);
                context.lineTo(px, viewport.height);
            }
            for (let y = mod(viewport.oy, interval); y < viewport.height; y += interval) {
                const py = Math.floor(y) + 0.5;
                context.moveTo(0, py);
                context.lineTo(viewport.width, py);
            }
            context.stroke();
        }
    }

    function drawAxes() {
        const [x, y] = screen([0, 0]);
        context.save();
        context.strokeStyle = '#737373';
        context.lineWidth = 1.4;
        context.beginPath();
        context.moveTo(0, y);
        context.lineTo(viewport.width, y);
        context.stroke();
        context.beginPath();
        context.moveTo(x, 0);
        context.lineTo(x, viewport.height);
        context.stroke();

        const length = 36;
        const head = 6;
        const tipX = x + length;
        const tipY = y - length;
        context.strokeStyle = context.fillStyle = '#a0a4ab';
        context.beginPath();
        context.moveTo(tipX, y);
        context.lineTo(x, y);
        context.lineTo(x, tipY);
        context.moveTo(tipX - head, y - 2);
        context.lineTo(tipX, y);
        context.lineTo(tipX - head, y + 2);
        context.moveTo(x - 2, tipY + head);
        context.lineTo(x, tipY);
        context.lineTo(x + 2, tipY + head);
        context.stroke();
        context.font = '11px Arial';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText('X', tipX + 7, y);
        context.fillText('Y', x, tipY - 7);
        context.restore();
    }

    function drawReferences(framesOnly = false, references = store.references()) {
        for (const reference of references) {
            if ((framesOnly && !reference.frame) || !store.visible(reference)) continue;
            context.strokeStyle = context.fillStyle = store.document.layers[reference.layer]?.color ?? '#e4e6eb';
            context.lineWidth = 1;
            context.beginPath();
            for (const points of reference.paths) {
                if (!points.length) continue;
                context.moveTo(...screen(points[0]));
                for (let index = 1; index < points.length; index += 1) context.lineTo(...screen(points[index]));
            }
            context.stroke();
            for (const text of reference.texts) textDraw(text);
        }
    }

    /** @param {DrawingDrag | undefined} drag */
    function drawWindow(drag: DrawingDrag | undefined) {
        if (drag?.type !== 'window') return;
        const [x, y] = drag.start;
        const [a, b] = drag.end;
        context.fillStyle = a >= x ? '#408ad32a' : '#48bc642a';
        context.strokeStyle = a >= x ? '#489eea' : '#6add87';
        context.setLineDash(a >= x ? [] : [5, 3]);
        context.fillRect(x, y, a - x, b - y);
        context.strokeRect(x, y, a - x, b - y);
        context.setLineDash([]);
    }

    /**
     * @param {Point2 | undefined} mouse
     * @param {SnapTarget | undefined} snapPoint
     */
    function drawCursor(mouse: Point2 | undefined, snapPoint: SnapTarget | undefined) {
        if (!mouse) return;
        const [x, y] = screen(mouse);
        if (snapPoint) {
            context.strokeStyle = PREVIEW_COLOR;
            context.lineWidth = 1;
            context.beginPath();
            context.arc(x, y, 5, 0, TAU);
            context.stroke();
            return;
        }
        context.strokeStyle = '#7d8897';
        context.lineWidth = 1;
        context.beginPath();
        context.moveTo(x - 12, y);
        context.lineTo(x + 12, y);
        context.moveTo(x, y - 12);
        context.lineTo(x, y + 12);
        context.stroke();
    }

    /** @type {BoundsIndex | undefined} */
    let viewportIndex: BoundsIndex | undefined;
    /** @type {number[]} */
    let indexedIds: number[] = [];
    /** @type {Set<number>} */
    let alwaysDraw: Set<number> = new Set();
    /** @type {Map<number, import('../../types.js').Bounds2 | undefined>} */
    const updates: Map<number, import('../../types.js').Bounds2 | undefined> = new Map();

    /** @param {import('../types.js').DrawingEntity} entity @returns {import('../../types.js').Bounds2 | undefined} */
    function renderBounds(entity: import('../types.js').DrawingEntity): import('../../types.js').Bounds2 | undefined {
        // Infinite lines and font-dependent annotations must remain visible.
        if (entity.vertices || entity.kind === 'ellipse' || entity.kind === 'point') return entities.bounds(entity);
        if (entity.kind === 'spline') {
            const x = entity.points.map((p) => p[0]),
                y = entity.points.map((p) => p[1]);
            return [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)];
        }
        if (entity.kind === 'hatch') {
            const bounds = entity.loops.map((loop) => entities.bounds(loop));
            return [
                Math.min(...bounds.map((b) => b[0])),
                Math.min(...bounds.map((b) => b[1])),
                Math.max(...bounds.map((b) => b[2])),
                Math.max(...bounds.map((b) => b[3])),
            ];
        }
    }

    function rebuildViewportIndex() {
        indexedIds = [];
        alwaysDraw = new Set();
        /** @type {import('../../types.js').Bounds2[]} */
        const boxes: import('../../types.js').Bounds2[] = [];
        for (const entity of store.entities()) {
            const box = renderBounds(entity);
            if (box) {
                indexedIds.push(entity.id);
                boxes.push(box);
            } else alwaysDraw.add(entity.id);
        }
        viewportIndex = new BoundsIndex(boxes);
        updates.clear();
    }

    store.subscribe((entry) => {
        if (!entry) {
            viewportIndex = undefined;
            updates.clear();
            return;
        }
        if (!viewportIndex) return;
        for (const { id } of entry.changes) {
            const entity = store.find(id);
            updates.set(id, entity ? renderBounds(entity) : undefined);
            if (entity && !updates.get(id)) alwaysDraw.add(id);
            else alwaysDraw.delete(id);
        }
        // Coalesce many small edits and rebuild only when the overlay grows.
        if (updates.size > Math.max(128, indexedIds.length / 16)) viewportIndex = undefined;
    });

    /** @param {Readonly<import('../../types.js').Bounds2>} box */
    function queryEntities(box: Readonly<import('../../types.js').Bounds2>) {
        if (!viewportIndex) rebuildViewportIndex();
        const visible = required(viewportIndex)
            .query(box)
            .map((i) => indexedIds[i])
            .filter((id) => !updates.has(id));
        for (const [id, bounds] of updates) {
            if (bounds && bounds[0] <= box[2] && bounds[2] >= box[0] && bounds[1] <= box[3] && bounds[3] >= box[1])
                visible.push(id);
        }
        return [...visible, ...alwaysDraw]
            .sort((a, b) => store.position(a) - store.position(b))
            .flatMap((id) => {
                const entity = store.find(id);
                return entity ? [entity] : [];
            });
    }

    function visibleCandidates() {
        const [left, top] = viewport.world([0, 0]);
        const [right, bottom] = viewport.world([viewport.width, viewport.height]);
        return queryEntities(expandedBounds([left, bottom, right, top], 4 / viewport.zoom));
    }

    /**
     * @param {RenderInput} [options]
     */
    function render({ drag, mouse, snapPoint }: RenderInput = {}) {
        if (!viewport.width) return;
        const drawn = nativeView.sync(
            store.document,
            store.selection,
            {
                width: viewport.width,
                height: viewport.height,
                ox: viewport.ox,
                oy: viewport.oy,
                zoom: viewport.zoom,
            },
            store.entitySnapshot,
        );
        context.clearRect(0, 0, viewport.width, viewport.height);
        if (!drawn) {
            context.fillStyle = '#181a1d';
            context.fillRect(0, 0, viewport.width, viewport.height);
        }
        if (getGridVisible()) {
            context.save();
            if (drawn) context.globalAlpha = 0.35;
            grid();
            context.restore();
        }
        if (!store.document.drawOrder) drawReferences(Boolean(drawn));
        const textDrag = drag?.type === 'text' && drag.active ? drag : undefined;
        const dragged = textDrag ? new Set(textDrag.ids) : undefined;
        const draftId = getDraftTarget?.();
        const candidates = visibleCandidates();
        if (store.document.drawOrder) {
            const byId = new Map(candidates.map((entity) => [entity.id, entity]));
            const refs = new Map(store.references().map((reference) => [reference.id, reference]));
            drawReferences(
                false,
                store.references().filter((reference) => reference.id === undefined),
            );
            for (const id of store.document.drawOrder) {
                const entity = byId.get(id);
                const reference = refs.get(id);
                if (entity && draftId !== id && !dragged?.has(id) && store.visible(entity))
                    draw(entity, store.selection.has(id));
                else if (reference) drawReferences(false, [reference]);
            }
        } else
            for (const entity of candidates)
                if (
                    draftId !== entity.id &&
                    !dragged?.has(entity.id) &&
                    store.visible(entity) &&
                    !drawn?.has(entity.id)
                )
                    draw(entity, store.selection.has(entity.id));
        if (textDrag) {
            for (const id of textDrag.ids) {
                const entity = store.find(id);
                if (!entity || !store.visible(entity)) continue;
                draw(
                    entities.transform(entity, (point) => add(point, textDrag.offset)),
                    false,
                    true,
                );
            }
        }
        drawAxes();
        if (previewPainter) {
            context.save();
            context.strokeStyle = PREVIEW_COLOR;
            context.lineWidth = 1;
            context.setLineDash([4, 2]);
            previewPainter(renderer);
            context.restore();
        }
        drawWindow(drag);
        drawCursor(mouse, snapPoint);
    }

    /** @param {(renderer: RendererSurface) => void} painter */
    function setPreviewPainter(painter: (renderer: RendererSurface) => void) {
        previewPainter = painter;
    }

    const renderer = {
        context,
        draw,
        fillTriangle,
        path,
        queryEntities,
        render,
        screen,
        setPreviewPainter,
        strokeLine,
        textDraw,
    };
    return renderer;
}
