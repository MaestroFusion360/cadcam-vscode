import { element } from '../../shared/core/dom.js';
import { errorMessage } from '../../shared/core/errors.js';
import { L } from '../i18n.js';
import { hatchPatterns, hatchFamilies, drawHatchFamilies, patternFamilies } from '../geometry/hatch-patterns.js';
import { woodArcs } from '../geometry/hatch-wood.js';
import { rotate } from '../../shared/core/math.js';
import { Geometry as G } from '../geometry/geometry.js';
import type { DrawingStore, HatchShape, Measurements } from '../types.js';

/** @param {{store:DrawingStore, measurements:Measurements, getActiveLayer:()=>string, finish:(text?:string)=>void, cancel:()=>void}} deps */
export function createHatchDialog({
    store,
    measurements,
    getActiveLayer,
    finish,
    cancel,
}: {
    store: DrawingStore;
    measurements: Measurements;
    getActiveLayer: () => string;
    finish: (text?: string) => void;
    cancel: () => void;
}) {
    const dialog = element('hatch-dialog') as HTMLDialogElement;
    const pattern = element('hatch-pattern') as HTMLSelectElement;
    const solid = element('hatch-solid') as HTMLInputElement;
    const scale = element('hatch-scale') as HTMLInputElement;
    const angle = element('hatch-angle') as HTMLInputElement;
    /** @type {HatchShape | undefined} */ let draft: HatchShape | undefined;
    /** @type {number | undefined} */ let target: number | undefined;
    /** @type {object | undefined} */ let revision: object | undefined;
    const defaults = { pattern: 'gost_metal', scale: 1, angle: 0, solid: false };
    const options = Object.entries(hatchPatterns);
    for (const [value, label] of options) pattern.append(new Option(L(label), value));
    function candidate() {
        if (!draft) throw Error(L('Select a closed contour first'));
        const factor = Number(scale.value),
            degrees = Number(angle.value);
        if (
            !solid.checked &&
            (!scale.value.trim() ||
                !angle.value.trim() ||
                !(factor >= 0.0001 && factor <= 1000000) ||
                !(degrees >= -360 && degrees <= 360))
        )
            throw Error(L('Choose a supported pattern, a positive scale and a finite angle'));
        const result = {
            ...draft,
            solid: solid.checked,
            pattern: pattern.value,
            patternScale: factor > 0 ? factor : 1,
            angle: G.radians(Number.isFinite(degrees) ? degrees : 0),
            spacing: 5 * (factor > 0 ? factor : 1),
        };
        if (!result.solid) delete result.nativeSolid;
        if (result.solid || result.pattern === 'gost_wood') result.patternLines = undefined;
        else if (result.pattern === draft.pattern && draft.patternLines?.length) {
            const ratio = result.patternScale / (draft.patternScale ?? 1),
                delta = result.angle - (draft.angle ?? 0);
            result.patternLines = draft.patternLines.map((f) => ({
                angle: f.angle + delta,
                base: rotate(G.mul(f.base, ratio), delta),
                offset: rotate(G.mul(f.offset, ratio), delta),
                dashes: f.dashes.map((v) => v * ratio),
            }));
        } else
            result.patternLines = patternFamilies(
                result.pattern,
                measurements.mmToModel(result.patternScale),
                result.angle,
            );
        if (!result.solid && result.pattern === 'gost_wood') {
            result.woodScale = measurements.mmToModel(result.patternScale);
            result.woodName = draft.woodName;
            woodArcs({ ...result, patternScale: result.woodScale });
        } else {
            delete result.woodScale;
            delete result.woodName;
        }
        if (!result.solid && result.patternLines) {
            let lines = 0,
                strokes = 0;
            const boxes = result.loops.map((loop) => new G.Contour(loop.vertices, true).bounds());
            const span =
                Math.max(...boxes.map((b) => b[2])) -
                Math.min(...boxes.map((b) => b[0])) +
                Math.max(...boxes.map((b) => b[3])) -
                Math.min(...boxes.map((b) => b[1]));
            for (const f of result.patternLines) {
                const pitch = Math.abs(G.cross(rotate([1, 0], f.angle), f.offset));
                const count = span / pitch;
                lines += count;
                if (f.dashes.length)
                    strokes +=
                        (1 + count) * (1 + span / f.dashes.reduce((sum, v) => sum + Math.abs(v), 0)) * f.dashes.length;
            }
            if (!Number.isFinite(lines + strokes) || lines > 10000 || strokes > 100000)
                throw Error(L('The hatch is too dense; increase the scale'));
        }
        return result;
    }
    const canvas = element('hatch-preview') as HTMLCanvasElement;
    let magnification = 1,
        panX = 0,
        panY = 0;
    function preview() {
        pattern.disabled = scale.disabled = angle.disabled = solid.checked;
        const error = element('hatch-error');
        try {
            const shape = candidate();
            const ctx = canvas.getContext('2d');
            const width = canvas.clientWidth || canvas.width;
            const height = canvas.clientHeight || canvas.height;
            if (ctx && width && height) {
                const dpr = globalThis.devicePixelRatio || 1;
                canvas.width = Math.round(width * dpr);
                canvas.height = Math.round(height * dpr);
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                ctx.fillStyle = '#000';
                ctx.fillRect(0, 0, width, height);
                ctx.strokeStyle = ctx.fillStyle = '#e0e0e0';
                ctx.lineWidth = 0.8;
                const contours = shape.loops.map((loop) => new G.Contour(loop.vertices, true));
                const boxes = contours.map((contour) => contour.bounds());
                const bounds = [
                    Math.min(...boxes.map((b) => b[0])),
                    Math.min(...boxes.map((b) => b[1])),
                    Math.max(...boxes.map((b) => b[2])),
                    Math.max(...boxes.map((b) => b[3])),
                ] as import('../../types.js').Bounds2;
                const [x0, y0, x1, y1] = bounds;
                const zoom = 0.88 * Math.min(width / (x1 - x0), height / (y1 - y0)) * magnification;
                /** @param {readonly number[]} point @returns {import('../../types.js').Point2} */
                const screen = ([x, y]: readonly number[]): import('../../types.js').Point2 => [
                    width / 2 + panX + (x - (x0 + x1) / 2) * zoom,
                    height / 2 + panY - (y - (y0 + y1) / 2) * zoom,
                ];
                ctx.beginPath();
                for (const contour of contours) {
                    const segments = [...contour.segments()];
                    if (!segments.length) continue;
                    ctx.moveTo(...screen(segments[0].start));
                    for (const segment of segments) {
                        if (Math.abs(segment.bulge) < 1e-12) ctx.lineTo(...screen(segment.end));
                        else {
                            const arc = G.arc_from_bulge(segment.start, segment.end, segment.bulge);
                            ctx.arc(
                                ...screen(arc.center),
                                arc.radius * zoom,
                                -arc.start_angle,
                                -arc.start_angle - arc.sweep,
                                arc.sweep > 0,
                            );
                        }
                    }
                    ctx.closePath();
                }
                if (shape.solid) ctx.fill('evenodd');
                else {
                    ctx.save();
                    ctx.clip('evenodd');
                    if (shape.pattern === 'gost_wood') {
                        for (const arc of woodArcs(shape)) {
                            ctx.beginPath();
                            ctx.arc(...screen(arc.center), arc.radius * zoom, -arc.start, -arc.start - arc.sweep, true);
                            ctx.stroke();
                        }
                    } else drawHatchFamilies(ctx, hatchFamilies(shape), bounds, screen, zoom);
                    ctx.restore();
                }
            }
            error.textContent = '';
            (element('hatch-apply') as HTMLButtonElement).disabled = false;
        } catch (e) {
            error.textContent = errorMessage(e);
            (element('hatch-apply') as HTMLButtonElement).disabled = true;
        }
    }
    function resetPreview() {
        magnification = 1;
        panX = panY = 0;
        preview();
    }
    canvas.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault();
            const rect = canvas.getBoundingClientRect();
            const x = event.clientX - rect.left - rect.width / 2;
            const y = event.clientY - rect.top - rect.height / 2;
            const next = Math.max(0.25, Math.min(16, magnification * Math.exp(-event.deltaY * 0.0015)));
            const ratio = next / magnification;
            panX = x + (panX - x) * ratio;
            panY = y + (panY - y) * ratio;
            magnification = next;
            preview();
        },
        { passive: false },
    );
    canvas.addEventListener('pointerdown', (event) => canvas.setPointerCapture(event.pointerId));
    canvas.addEventListener('pointermove', (event) => {
        if (!canvas.hasPointerCapture(event.pointerId)) return;
        panX += event.movementX;
        panY += event.movementY;
        preview();
    });
    canvas.addEventListener('dblclick', resetPreview);
    /** @param {HatchShape} shape @param {number} [id] */
    function open(shape: HatchShape, id?: number) {
        draft = shape;
        target = id;
        revision = store.revision;
        pattern.replaceChildren(...options.map(([value, label]) => new Option(L(label), value)));
        if (shape.pattern && !Object.hasOwn(hatchPatterns, shape.pattern) && shape.patternLines?.length)
            pattern.append(new Option(shape.pattern, shape.pattern));
        pattern.value =
            shape.pattern && (Object.hasOwn(hatchPatterns, shape.pattern) || shape.patternLines?.length)
                ? shape.pattern
                : defaults.pattern;
        solid.checked = shape.solid ?? defaults.solid;
        scale.value = String(shape.patternScale ?? defaults.scale);
        angle.value = String(G.degrees(shape.angle ?? 0));
        dialog.showModal();
        resetPreview();
    }
    function close() {
        draft = undefined;
        target = undefined;
        if (dialog.open) dialog.close();
    }
    for (const control of [pattern, solid, scale, angle]) control.addEventListener('change', preview);
    for (const control of [scale, angle]) control.addEventListener('input', preview);
    function dismiss() {
        close();
        cancel();
    }
    element('hatch-cancel').onclick = dismiss;
    element('hatch-close').onclick = dismiss;
    dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        dismiss();
    });
    function apply() {
        try {
            if (revision !== store.revision) throw Error(L('Geometry changed; repeat the command'));
            const shape = candidate();
            if (shape.pattern === 'gost_wood' && !shape.solid)
                shape.woodName = 'MC_HATCH_' + crypto.randomUUID().replaceAll('-', '');
            store.change(
                () => {
                    if (target !== undefined) {
                        const entity = store.find(target);
                        if (!entity || entity.kind !== 'hatch' || !store.editable(entity))
                            throw Error(L('Layer is locked'));
                        Object.assign(entity, shape);
                    } else store.put(shape, getActiveLayer());
                },
                target === undefined ? [] : [target],
            );
            close();
            finish(L('Hatch created'));
        } catch (e) {
            element('hatch-error').textContent = errorMessage(e);
        }
    }
    element('hatch-apply').onclick = (event) => {
        event?.preventDefault();
        apply();
    };
    (element('hatch-form') as HTMLFormElement).onsubmit = (event) => {
        event.preventDefault();
        apply();
    };
    return { open, close };
}
