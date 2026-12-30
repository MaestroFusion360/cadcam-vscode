import type { Point2 } from '../../types.js';
import type { DraftSymbol, CommandSession, Measurements } from '../types.js';
import { diameters, variants } from '../geometry/threads.js';
import { rotate } from '../../shared/core/math.js';
import { L } from '../i18n.js';
import { element } from '../../shared/core/dom.js';
import { Geometry as G } from '../geometry/geometry.js';
import { draftGeometry } from '../geometry/drafting.js';
export const draftModes = new Map([
    ['Detail', 3],
    ['View', 2],
    ['Section', 3],
    ['Thread', 1],
    ['Position', 3],
]);
/** @param {Measurements} m @param {string} mode @param {DraftSymbol} [target] */
export function initDraft(m: Measurements, mode: string, target?: DraftSymbol) {
    const p = target?.parameters;
    if (mode === 'Thread') initThread(m, p);
    element('macro-draftColor').value =
        p?.true_color != null ? '#' + p.true_color.toString(16).padStart(6, '0') : String(p?.color ?? 256);
    element('macro-draftWeight').value = String((p?.lineweight ?? 25) / 100);
    element('macro-draftAngle').value = target ? String(G.degrees(target.angle ?? 0)) : '';
    element('macro-verticesInput').value = p?.section_points?.map((v) => v.join(' ')).join('; ') ?? '';
    element('macro-anchorX').value = p?.anchor ? String(p.anchor[0] * m.factor()) : '';
    element('macro-anchorY').value = p?.anchor ? String(p.anchor[1] * m.factor()) : '';
    element('macro-elbowX').value = p?.elbow ? String(p.elbow[0] * m.factor()) : '';
    element('macro-elbowY').value = p?.elbow ? String(p.elbow[1] * m.factor()) : '';
    element('macro-broken').checked = (p?.section_points?.length ?? 0) > 2;
    element('macro-connectors').checked = p?.section_connectors ?? false;
    element('macro-caption').checked = p?.section_caption ?? true;
    element('macro-reverseView').checked = p?.reverse ?? false;
    element('macro-endStroke').value = String(p?.stroke_length ?? 10);
    element('macro-tipOffset').value = String(p?.arrow_offset ?? 2.5);
    element('macro-captionX').value = p?.caption_point ? String(p.caption_point[0] * m.factor()) : '';
    element('macro-captionY').value = p?.caption_point ? String(p.caption_point[1] * m.factor()) : '';
    element('macro-outline').value = p?.detail_shape ?? 'circle';
    element('macro-rx').value = p?.radius_x ? String(p.radius_x * m.factor()) : '';
    element('macro-ry').value = p?.radius_y ? String(p.radius_y * m.factor()) : '';
    const h = target?.height ?? m.mmToModel(3.5);
    element('macro-shelfSize').value = p
        ? String((p.shelf_length ?? G.dist(p.elbow ?? [10, 10], p.shelf_end ?? [25, 10])) * m.factor())
        : '';
    element('macro-shelfSide').value = p
        ? (p.shelf_side ?? ((p.shelf_end?.[0] ?? 25) < (p.elbow?.[0] ?? 10) ? -1 : 1)) < 0
            ? 'left'
            : 'right'
        : 'auto';
    element('macro-mark').value = p?.label ?? (mode === 'Position' ? '1' : 'A');
    element('macro-markHeight').value = String(h * m.factor());
    element('macro-tipLength').value = String((p?.arrow_length ?? m.mmToModel(3)) * m.factor());
    element('macro-tipWidth').value = String((p?.arrow_width ?? m.mmToModel(1)) * m.factor());
    element('macro-tipScale').value = String(p?.arrow_scale ?? 1);
    element('macro-headStyle').value = p?.head ?? (mode === 'Detail' ? 'none' : 'filled');
}
/** @param {CommandSession} session @param {Measurements} m @param {Point2[]} points @returns {DraftSymbol} */
export function buildDraft(session: CommandSession, m: Measurements, points: Point2[]): DraftSymbol {
    const target = session.draftTarget;
    const origin = target?.p ?? points[0];
    const factor = m.factor();
    /** @type {DraftSymbol} */
    const shape: DraftSymbol = {
        kind: 'symbol',
        family: 'macro',
        p: origin,
        angle: target?.angle ?? 0,
        scale: target?.scale ?? 1,
        height: Number(element('macro-markHeight').value) / factor,
        parameters: {
            tool: 'position',
            length: 20,
            ...target?.parameters,
            label: element('macro-mark').value.trim(),
            head: element('macro-headStyle').value,
            arrow_length: Number(element('macro-tipLength').value) / factor,
            arrow_width: Number(element('macro-tipWidth').value) / factor,
            arrow_scale: Number(element('macro-tipScale').value),
        },
    };
    if (target) {
        const x = element('coordinate').value.trim(),
            y = element('coordinate-y').value.trim();
        if (!x || !y) throw Error(L('Complete the numeric value before applying'));
        shape.p = [Number(x) / factor, Number(y) / factor];
    }
    const p = shape.parameters;
    const angle = element('macro-draftAngle').value;
    if (angle) shape.angle = (Number(angle) * Math.PI) / 180;
    if (session.mode !== 'Thread') {
        const color = element('macro-draftColor').value.trim();
        if (/^#[\da-f]{6}$/i.test(color)) {
            p.color = 256;
            p.true_color = parseInt(color.slice(1), 16);
        } else if (/^\d+$/.test(color) && Number(color) <= 256) {
            p.color = Number(color);
            p.true_color = null;
        } else throw Error(L('Use an ACI index or #RRGGBB'));
        p.lineweight = Math.round(Number(element('macro-draftWeight').value) * 100);
        if (
            ![
                -3, -2, -1, 0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158,
                200, 211,
            ].includes(p.lineweight)
        )
            throw Error(L('Complete the numeric value before applying'));
    }
    if (session.mode === 'Thread') {
        const kind = element('macro-threadKind').value;
        const unit = m.mmToModel(1);
        p.tool = 'thread';
        p.diameter = Number(element('macro-diameter').value) * unit;
        p.pitch = Number(element('macro-pitch').value) * unit;
        p.internal = kind !== 'external';
        p.blind = kind === 'blind';
        p.length = Number(element('macro-threadLength').value) / factor;
        p.representation = element('macro-representation').value;
        p.hole_diameter = Number(element('macro-drill').value) / factor;
        p.hole_depth = Number(element('macro-depth').value) / factor;
        p.chamfer_depth = Number(element('macro-chamfer').value) / factor;
        p.dimensions = element('macro-showSizes').checked;
        p.unit_factor = unit;
        p.centerline_color ??= '#ff8000';
        draftGeometry(shape);
        return shape;
    }
    if (session.mode === 'View' || session.mode === 'Section') {
        p.tool = session.mode === 'View' ? 'view' : 'section';
        p.label = p.label.toUpperCase();
        p.reverse = element('macro-reverseView').checked;
        if (p.tool === 'section') {
            p.label = p.label.replace(/^(\p{Lu}+)\s*-\s*\1$/u, '$1');
            p.section_text_version = 2;
            p.section_connectors = element('macro-connectors').checked;
            p.section_caption = element('macro-caption').checked;
            p.stroke_length = Number(element('macro-endStroke').value);
            p.arrow_offset = Number(element('macro-tipOffset').value);
        }
        if (!target) {
            const [dx, dy] = G.sub(points[1], origin);
            if (Math.hypot(dx, dy) < 1e-9) throw Error(L('Points must differ'));
            if (!angle) shape.angle = Math.atan2(dy, dx) + (p.tool === 'view' ? Math.PI : -Math.PI / 2);
            if (p.tool === 'section') {
                const [x, y] = G.sub(points[points.length - 1], origin),
                    cross = dx * y - dy * x;
                if (Math.abs(cross) < 1e-9) throw Error(L('Pick a point away from the section line'));
                if (cross < 0) p.reverse = !p.reverse;
                p.length = Math.hypot(dx, dy);
                p.section_points = points.slice(0, -1).map((v) => rotate(G.sub(v, origin), -(shape.angle ?? 0)));
            }
        }
        const raw = element('macro-verticesInput').value.trim();
        if (p.tool === 'section' && target && !raw) delete p.section_points;
        if (p.tool === 'section' && raw) {
            p.section_points = raw.split(';').map((row) => {
                const values = row
                    .trim()
                    .split(/\s+/)
                    .map((v) => Number(v.replace(',', '.')));
                if (values.length !== 2 || !values.every(Number.isFinite))
                    throw Error(L('Enter two coordinates per section vertex'));
                return [values[0], values[1]];
            });
        }
        if (p.tool === 'section')
            p.caption_point = [
                element('macro-captionX').value ? Number(element('macro-captionX').value) / factor : 6 * shape.height,
                element('macro-captionY').value ? Number(element('macro-captionY').value) / factor : p.length / 2,
            ];
        draftGeometry(shape);
        return shape;
    }
    if (session.mode === 'Detail') {
        p.tool = 'detail';
        p.detail_mode = 'annotation';
        p.detail_shape = element('macro-outline').value === 'oval' ? 'oval' : 'circle';
        p.radius_x = element('macro-rx').value
            ? Number(element('macro-rx').value) / factor
            : target
              ? 10
              : G.dist(origin, points[1]);
        if (p.radius_x < 1e-9) throw Error(L('Points must differ'));
        p.radius_y =
            p.detail_shape === 'oval' && element('macro-ry').value
                ? Number(element('macro-ry').value) / factor
                : p.radius_x;
        if (!target) p.elbow = G.sub(points[2], origin);
        p.shelf_side = (p.elbow?.[0] ?? 1) < 0 ? -1 : 1;
        p.shelf_length = 4 * shape.height;
    } else if (!target) {
        p.anchor = [0, 0];
        p.elbow = G.sub(points[1], origin);
        p.shelf_end = [points[2][0] - origin[0], p.elbow[1]];
    }
    if (p.elbow && (element('macro-elbowX').value || element('macro-elbowY').value)) {
        p.elbow = [
            element('macro-elbowX').value ? Number(element('macro-elbowX').value) / factor : p.elbow[0],
            element('macro-elbowY').value ? Number(element('macro-elbowY').value) / factor : p.elbow[1],
        ];
    }
    if (p.anchor)
        p.anchor = [Number(element('macro-anchorX').value) / factor, Number(element('macro-anchorY').value) / factor];
    if (element('macro-shelfSize').value) p.shelf_length = Number(element('macro-shelfSize').value) / factor;
    const side = element('macro-shelfSide').value;
    if (side !== 'auto') p.shelf_side = side === 'left' ? -1 : 1;
    draftGeometry(shape);
    return shape;
}

/** @param {Measurements} m @param {import('../types.js').DraftParameters} [p] */
function initThread(m: Measurements, p?: import('../types.js').DraftParameters) {
    const diameter = element('macro-diameter'),
        pitch = element('macro-pitch'),
        kind = element('macro-threadKind'),
        unit = m.mmToModel(1);
    /** @param {HTMLSelectElement} select @param {number[]} values @param {number} selected */
    function options(select: HTMLSelectElement, values: number[], selected: number) {
        select.replaceChildren(
            ...Array.from(new Set([...values, selected]), (value) => {
                const option = document.createElement('option');
                option.value = String(value);
                option.textContent = String(value);
                return option;
            }),
        );
        select.value = String(selected);
    }
    function update() {
        const d = Number(diameter.value),
            step = Number(pitch.value);
        const hole = variants(d).find((v) => v.pitch_mm === step)?.hole_mm ?? d - step;
        element('macro-drill').value = String(hole * unit * m.factor());
        element('macro-depth').value = String(
            Number(element('macro-threadLength').value) + 2 * step * unit * m.factor(),
        );
        element('macro-chamfer').value = String(Math.min(0.5, step / 2) * unit * m.factor());
    }
    /** @param {number} [step] */
    function steps(step?: number) {
        const values = variants(Number(diameter.value)).map((v) => v.pitch_mm);
        options(pitch, values, step ?? values[0] ?? 1.5);
        update();
    }
    function dependencies() {
        element('macro-drill').disabled = kind.value === 'external';
        element('macro-depth').disabled = kind.value !== 'blind';
    }
    kind.value = p?.internal ? (p.blind ? 'blind' : 'through') : 'external';
    kind.onchange = dependencies;
    dependencies();
    element('macro-threadLength').value = String((p?.length ?? 20 * unit) * m.factor());
    options(diameter, diameters, p?.diameter ? p.diameter / unit : 10);
    steps(p?.pitch ? p.pitch / unit : undefined);
    diameter.onchange = () => steps();
    pitch.onchange = update;
    element('macro-representation').value = p?.representation ?? 'both';
    element('macro-showSizes').checked = p?.dimensions ?? false;
    if (p) {
        if (p.hole_diameter !== undefined) element('macro-drill').value = String(p.hole_diameter * m.factor());
        if (p.hole_depth !== undefined) element('macro-depth').value = String(p.hole_depth * m.factor());
        element('macro-chamfer').value = String((p.chamfer_depth ?? 0) * m.factor());
    }
}
