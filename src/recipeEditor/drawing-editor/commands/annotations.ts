import type { CommandSession, DrawingStore, Measurements } from '../types.js';
import { errorMessage } from '../../shared/core/errors.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../shared/core/dom.js';
import { addDimensionStyle } from '../ui/editor-view.js';
import { dimensionLabel, dimensionParts, dimensionStyleValues, dimensionTolerance } from '../geometry/dimension.js';
import { leaderDefaults, leaderParts } from '../geometry/leader.js';
import {
    moveDimension,
    angularGeometry,
    angularMode,
    radialSource,
    dimensionReady,
    placedDimension,
} from './dimension-input.js';
import { dimensionFactor, fieldValue } from '../document/units.js';
import { L, template } from '../i18n.js';

import { fields, lookupFit } from '../geometry/fits.js';
import { DATUM_FREE_GDT_TYPES, gdtDatums, validateSymbol } from '../geometry/symbols.js';
import { defaultDrawingFont, drawingFontFiles } from '../geometry/font-programs.js';
import { loadFonts, drawInscription } from '../rendering/fonts.js';

const fontKey = 'cadcam.drawing.textFont';
/** @type {readonly ['bold', 'italic', 'underline']} */
const styles: readonly ['bold', 'italic', 'underline'] = ['bold', 'italic', 'underline'];

// Text, leader and dimension-tolerance dialogs. The module owns the dialog DOM
// and commits edits through the drawing store.
/**
 * @param {object} deps
 * @param {(point:import('../../types.js').Point2)=>void} deps.commitDimension
 * @param {(entity:import('../types.js').DrawingEntity)=>void} deps.reposition
 * @param {(entity:import("../types.js").DraftSymbol & {id:number})=>void} deps.editDraft
 * @param {import("../types.js").CommandInputs} deps.inputs
 * @param {ReturnType<typeof import("../input/pointer.js").createPointer>} deps.pointer
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {Measurements} deps.measurements
 * @param {() => string} deps.getActiveLayer
 * @param {() => void} deps.cancel
 * @param {() => void} deps.render
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {() => void} deps.focusCanvas
 */
export function createAnnotationDialogs({
    commitDimension,
    reposition,
    editDraft,
    pointer,
    store,
    inputs,
    session,
    measurements,
    getActiveLayer,
    cancel,
    render,
    tell,
    focusCanvas,
}: {
    commitDimension: (point: import('../../types.js').Point2) => void;
    reposition: (entity: import('../types.js').DrawingEntity) => void;
    editDraft: (entity: import('../types.js').DraftSymbol & { id: number }) => void;
    inputs: import('../types.js').CommandInputs;
    pointer: ReturnType<typeof import('../input/pointer.js').createPointer>;
    store: DrawingStore;
    session: CommandSession;
    measurements: Measurements;
    getActiveLayer: () => string;
    cancel: () => void;
    render: () => void;
    tell: (text: string, error?: boolean) => void;
    focusCanvas: () => void;
}) {
    /**
     * @type {string | undefined}
     */
    let remembered: string | undefined;
    try {
        remembered = globalThis.localStorage?.getItem(fontKey) || undefined;
    } catch {
        /* Session only. */
    }
    let initialFont = '';

    function previewFont() {
        const input = element('text-content');
        const style = session.textAppearance;
        for (const key of styles) {
            element('text-' + key).setAttribute('aria-pressed', String(style[key]));
            input.classList.toggle('cad-' + key, style[key]);
        }
        input.classList.toggle('cad-center', element('text-alignment').value === 'center');
        input.classList.toggle('cad-right', element('text-alignment').value === 'right');
    }

    function selectFont() {
        const file = element('text-font').value;
        previewFont();
        if (file)
            void loadFonts(file).then(() => {
                previewFont();
                render();
            });
    }

    /**
     * @param {string} file
     */
    function fontStyle(file: string) {
        if (!file) return { gostFont: undefined, textStyle: undefined };
        const base = 'MC-' + file.replace(/\.(shx|lff)$/i, '').replace(/[^\w-]/g, '_');
        let textStyle = base;
        const styles = store.imported?.source.textStyles;
        let suffix = 1;
        /** @param {string} name */
        const key = (name: string) => name.toLowerCase().replace(/\.shx$/, '');
        while (true) {
            const style = styles?.get(textStyle.toUpperCase());
            const conflict =
                style && (style.font?.toLowerCase() !== file.toLowerCase() || style.width !== 1 || style.oblique !== 0);
            if (
                !conflict &&
                !store.document.entities.some(
                    (e) =>
                        e.textStyle?.toUpperCase() === textStyle.toUpperCase() && key(e.gostFont ?? '') !== key(file),
                )
            )
                break;
            textStyle = base + '-' + ++suffix;
        }
        return { gostFont: file, textStyle };
    }

    /** @param {import('../types.js').TextDraft} draft */
    function openText(draft: import('../types.js').TextDraft) {
        session.textDraft = draft;
        const leader = draft.kind === 'leader';
        const title = L(leader ? 'Leader' : 'Text');
        element('text-title').textContent = title;
        element('text-insert').textContent = L('Apply');
        element('text-dialog-error').textContent = '';
        element('text-content').value = draft.text ?? '';
        element('text-content').setCustomValidity('');
        element('text-font-field').hidden = leader;
        element('text-unit').textContent = measurements.displayUnit;
        session.textAppearance = { bold: !!draft.bold, italic: !!draft.italic, underline: !!draft.underline };
        if (!leader) {
            const select = element('text-font');
            const files = drawingFontFiles()
                .map(([file]) => file)
                .sort();
            const wanted = draft.id ? draft.gostFont || '' : (remembered ?? defaultDrawingFont());
            initialFont =
                files.find(
                    (file) => file.toLowerCase().replace(/\.shx$/, '') === wanted.toLowerCase().replace(/\.shx$/, ''),
                ) || '';
            if (draft.id && wanted && !initialFont) files.push((initialFont = wanted));
            select.replaceChildren(
                new Option(L('Standard (Arial)'), ''),
                ...files.map((file) => new Option(file, file)),
            );
            select.value = initialFont;
            selectFont();
        }
        measurements.setLengthField('text-height', draft.height ?? measurements.mmToModel(5));
        element('text-alignment').value = draft.align ?? 'left';
        element('text-alignment-field').hidden = leader;
        element('leader-fields').hidden = !leader;
        element('leader-head').value = draft.headStyle ?? leaderDefaults.headStyle;
        measurements.setLengthField(
            'leader-length',
            draft.arrowLength ?? measurements.mmToModel(leaderDefaults.arrowLength),
        );
        measurements.setLengthField(
            'leader-width',
            draft.arrowWidth ?? measurements.mmToModel(leaderDefaults.arrowWidth),
        );
        if (!leader) previewFont();
        element('text-dialog').showModal();
        element('text-content').focus();
        if (leader) element('text-content').select();
        render();
    }

    function updateToleranceFields() {
        const format = element('tolerance-format').value;
        const active = format !== 'none';
        element('tolerance-upper').disabled = !active || !!element('dim-fit').value;
        element('tolerance-lower').disabled = !active || format === 'symmetric' || !!element('dim-fit').value;
        element('tolerance-upper').title = element('tolerance-lower').title = angular
            ? '\u00b0'
            : measurements.displayUnit;
        element('dim-nominal').readOnly = element('dim-auto').checked;
        element('tolerance-upper-label').textContent = L(format === 'symmetric' ? 'Deviation' : 'Upper deviation');
        element('tolerance-error').textContent = '';
    }

    /** @type {number | undefined} */
    let symbolTarget: number | undefined;
    /** @type {(ReturnType<typeof dimensionStyleValues> & { id: string }) | undefined} */
    let draftStyle: (ReturnType<typeof dimensionStyleValues> & { id: string }) | undefined;
    /**
     * @type {number | undefined}
     */
    let measured: number | undefined;
    let angular = false;
    let dimensionKind = '',
        scale = 1;
    /** @type {import('../../types.js').Point2|undefined} */
    let originalLocation: import('../../types.js').Point2 | undefined;
    /** @returns {import('../../types.js').Point2} */
    function location(): import('../../types.js').Point2 {
        const x = element('dim-x').value,
            y = element('dim-y').value;
        if (!x || !y || ![Number(x), Number(y)].every(Number.isFinite))
            throw Error(L('Complete the numeric value before applying'));
        return [Number(x) / measurements.factor(), Number(y) / measurements.factor()];
    }
    /** @param {string} symbol */
    function compatible(symbol: string) {
        if (!symbol) return true;
        if (angular) return false;
        if (dimensionKind === 'radius') return symbol === 'R';
        if (dimensionKind === 'diameter') return symbol === '%%c' || symbol === 'M';
        return true;
    }
    function changeUnit() {
        const unit = element('dim-unit').value;
        if (angular) return;
        const next =
            unit === 'in'
                ? 1 / measurements.mmToModel(25.4)
                : unit === 'mm'
                  ? 1 / measurements.mmToModel(1)
                  : measurements.factor();
        for (const id of ['dim-nominal', 'dim-value', 'tolerance-upper', 'tolerance-lower'] as const) {
            const control = element(id),
                text = control.value.trim(),
                n = Number(text.replace(',', '.'));
            if (text && Number.isFinite(n)) control.value = String(fieldValue((n * next) / scale));
        }
        scale = next;
        previewDimension();
    }
    /** @type {import('../types.js').Annotation | undefined} */
    let source: import('../types.js').Annotation | undefined;
    /**
     * @returns {{ override: string; annotation: import('../types.js').Annotation }}
     */
    function inscription(): { override: string; annotation: import('../types.js').Annotation } {
        const override = element('dim-value').value.trim();
        const prefix = element('dim-before').value;
        const suffix = element('dim-after').value;
        const below = element('dim-below').value;
        const automatic = element('dim-auto').checked;
        const nominal = element('dim-nominal').value;
        if (!automatic && !(Number(nominal) > 0)) throw Error(L('Use a positive dimension value'));
        const unit = element('dim-unit').value;
        if (!(angular ? ['', '\u00b0'] : ['', 'mm', 'in']).includes(unit)) throw Error(L('Choose a supported unit'));
        if (!compatible(element('dim-symbol').value)) throw Error(L('The symbol is incompatible with this dimension'));
        if (angular && ((!automatic && Number(nominal) > 360) || Number(override.replace(',', '.')) > 360))
            throw Error(L('Use a positive dimension value; angles must not exceed 360 degrees'));
        const placement = element('dim-placement').value,
            shelf = element('dim-shelf').value;
        /** @type {import('../types.js').Annotation} */
        const annotation: import('../types.js').Annotation = {
            ...source,
            dimlfac: scale,
            placement: placement === 'inside' || placement === 'outside' ? placement : 'auto',
            shelf_direction: shelf === 'left' || shelf === 'right' || shelf === 'up' || shelf === 'down' ? shelf : '',
            extension_lines: element('dim-extensions').checked,
            dimension_lines: element('dim-lines').checked,
            symbol_explicit: !!dimensionKind,
            automatic,
            nominal: automatic ? '' : nominal,
            unit,
            symbol: element('dim-symbol').value,
            parentheses: element('dim-parentheses').checked,
            fit: element('dim-fit').value,
            show_fit: element('dim-grade').checked,
            gostFont: source?.gostFont || defaultDrawingFont(),
            prefix,
            suffix_text: suffix,
            below,
            suffix: [unit, suffix].filter(Boolean).join(' '),
            numeric_override: Boolean(override && Number.isFinite(Number(override.replace(',', '.')))),
        };
        if (annotation.shelf_direction !== source?.shelf_direction) delete annotation.shelf_elbow;
        delete annotation.before;
        delete annotation.after;
        if (annotation.numeric_override && Number(override.replace(',', '.')) <= 0)
            throw Error(L('Use a positive dimension value'));
        return { override: annotation.numeric_override ? override.replace(',', '.') : override, annotation };
    }

    function readTolerance() {
        const read = /** @param {HTMLInputElement} input */ (input: HTMLInputElement) =>
            input.value.trim() ? Number(input.value.replace(',', '.')) : NaN;
        const tolerance = dimensionTolerance(
            element('tolerance-format').value,
            read(element('tolerance-upper')),
            read(element('tolerance-lower')),
        );
        const replacement = Number(element('dim-value').value.replace(',', '.'));
        const nominal =
            replacement > 0
                ? replacement
                : element('dim-auto').checked
                  ? (measured ?? Infinity) * scale
                  : Number(element('dim-nominal').value);
        if (nominal + tolerance.lower < 0) throw Error(L('The lower limit must not be negative'));
        return tolerance;
    }

    function syncGrade() {
        const fit = element('dim-fit').value;
        element('dim-it').value = fit.replace(/^\D+/, '');
    }

    function updateFits(selected = '') {
        const hole = element('dim-element').value === 'Hole';
        const list = fields.filter((field) => (field[0] === field[0].toUpperCase()) === hole);
        const select = element('dim-fit');
        select.replaceChildren(new Option(L('None'), ''), ...list.map((field) => new Option(field, field)));
        select.value = list.includes(selected) ? selected : '';
        const grades = new Set(list.map((field) => field.replace(/^\D+/, '')));
        element('dim-it').replaceChildren(
            new Option(L('None'), ''),
            ...Array.from(grades, (grade) => new Option('IT' + grade, grade)),
        );
        syncGrade();
    }

    /** @param {ReturnType<typeof inscription>} values */
    function syncFit(values: ReturnType<typeof inscription>) {
        const field = values.annotation.fit;
        if (!field || (values.annotation.automatic && measured === undefined && !values.annotation.numeric_override))
            return;
        let value;
        if (values.annotation.numeric_override) value = Number(values.override);
        else if (values.annotation.automatic) {
            if (measured === undefined) return;
            value = measured * dimensionFactor(values);
        } else value = Number(values.annotation.nominal);
        const fit = lookupFit(value / dimensionFactor(values) / measurements.mmToModel(1), field);
        if (!fit) throw Error(L('Select a size between 0 and 500 mm for a fit'));
        element('tolerance-upper').value = String(fieldValue(measurements.mmToModel(fit.upper) * scale));
        element('tolerance-lower').value = String(fieldValue(measurements.mmToModel(fit.lower) * scale));
    }

    function previewDimension() {
        const preview = element('dimension-preview');
        try {
            if (!session.toleranceTarget && originalLocation) {
                measured = dimensionParts(placedDimension(session, inputs, location())).measured;
                if (element('dim-auto').checked) element('dim-nominal').value = String(fieldValue(measured * scale));
            }
            if (!draftStyle) throw Error(L('Dimension style is unavailable'));
            const values = inscription();
            syncFit(values);
            draftStyle.decimals = Number(element('dim-decimals').value);
            const tolerance = readTolerance();
            const label = dimensionLabel(
                { ...draftStyle, ...values, tolerance },
                measured ?? 30 / dimensionFactor(values),
            );
            if (preview.width) {
                const ctx = preview.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, preview.width, preview.height);
                    ctx.save();
                    ctx.strokeStyle = ctx.fillStyle = getComputedStyle(preview).color;
                    const lines = label.text.split('\n').length;
                    const height = Math.min(62, preview.height / (lines * 1.7));
                    ctx.translate(24, preview.height / 2 - (lines - 1) * height * 0.8);
                    drawInscription(ctx, label, values.annotation.gostFont, height, 'left', preview.width - 48);
                    ctx.restore();
                    preview.setAttribute('aria-label', label.text);
                }
            }
            element('tolerance-error').textContent = '';
        } catch (error) {
            const ctx = preview.width ? preview.getContext('2d') : null;
            ctx?.clearRect(0, 0, preview.width, preview.height);
            element('tolerance-error').textContent = errorMessage(error);
        }
    }

    /** @param {import('../types.js').DrawingEntity | undefined} [entity] */
    function openTolerance(entity?: import('../types.js').DrawingEntity | undefined) {
        if (entity && entity.kind !== 'dimension') throw Error(L('Select a dimension'));
        const radial = !entity && !angularMode(session.mode) ? radialSource(session) : undefined;
        const dim =
            entity?.dim ??
            radial?.dim ??
            (angularMode(session.mode)
                ? 'angular'
                : session.mode === 'Radius dimension'
                  ? 'radius'
                  : session.mode === 'Diameter dimension'
                    ? 'diameter'
                    : '');
        angular = dim === 'angular';
        dimensionKind = dim;
        for (const option of element('dim-symbol').options ?? []) option.disabled = !compatible(option.value);
        for (const option of element('dim-unit').options ?? [])
            option.disabled = angular ? option.value !== '' && option.value !== '\u00b0' : option.value === '\u00b0';
        for (const control of [
            element('dim-symbol'),
            element('dim-fit'),
            element('dim-grade'),
            element('dim-it'),
            element('dim-element'),
        ])
            control.disabled = angular;
        const current = entity ?? inputs.dimensionFields(undefined, dim);
        source = current.annotation;
        scale = angular ? 1 : dimensionFactor(current);
        element('dim-placement').value = source?.placement ?? 'auto';
        element('dim-shelf').value = source?.shelf_direction ?? '';
        element('dim-lines').checked = source?.dimension_lines !== false;
        element('dim-extensions').checked = source?.extension_lines !== false;
        element('dim-reposition').hidden = !entity;
        element('dim-reposition').onclick = () => {
            if (entity) {
                element('tolerance-dialog').close();
                reposition(entity);
            }
        };
        originalLocation = entity?.p;
        if (!entity && dimensionReady(session)) {
            const a = radial?.center ?? session.points[0] ?? session.picks[0]?.point ?? [0, 0];
            const b = session.points[1] ?? a;
            const offset = radial ? radial.radius + 10 : 10;
            originalLocation = inputs.dimensionLocation(
                pointer.mouse ?? [
                    (a[0] + b[0]) / 2 +
                        (angular || radial || session.mode === 'Vertical dimension' || a[0] === b[0] ? offset : 0),
                    (a[1] + b[1]) / 2 + (radial || session.mode === 'Vertical dimension' ? 0 : offset),
                ],
            );
        }
        element('dim-location').hidden = !originalLocation;
        element('dim-x').value = originalLocation ? String(originalLocation[0] * measurements.factor()) : '';
        element('dim-y').value = originalLocation ? String(originalLocation[1] * measurements.factor()) : '';
        const [start, end] = session.points;
        if (entity) measured = dimensionParts(entity).measured;
        else if (radial) measured = radial.measured;
        else if (angular) {
            measured = undefined;
            if (session.points.length === 3) measured = angularGeometry(session, session.points[1]).measured;
            else if (session.picks.length === 2 && pointer.mouse) {
                try {
                    measured = angularGeometry(session, pointer.mouse).measured;
                } catch {
                    /* No sector while the pointer is at the vertex. */
                }
            }
        } else if (!end) measured = undefined;
        else if (session.mode === 'Horizontal dimension') measured = Math.abs(end[0] - start[0]);
        else if (session.mode === 'Vertical dimension') measured = Math.abs(end[1] - start[1]);
        else measured = G.dist(start, end);
        if (!entity && originalLocation) {
            try {
                measured = dimensionParts(placedDimension(session, inputs, originalLocation)).measured;
            } catch {
                /* placement is still editable */
            }
        }
        element('dimension-example').hidden = measured !== undefined;
        draftStyle = { ...dimensionStyleValues(current), id: 'dialog' };
        const panel = element('dim-style');
        panel.replaceChildren();
        addDimensionStyle(
            panel,
            draftStyle,
            false,
            measurements,
            (/** @type {(() => void) | undefined} */ change: (() => void) | undefined) => {
                change?.();
                previewDimension();
            },
            (/** @type {string} */ message: string) => (element('tolerance-error').textContent = message),
        );
        element('dim-decimals').value = String(draftStyle.decimals);
        element('dim-auto').checked = source?.automatic !== false;
        element('dim-nominal').value = element('dim-auto').checked
            ? String(fieldValue((measured ?? 30 / dimensionFactor(current)) * dimensionFactor(current)))
            : (source?.nominal ?? '');
        element('dim-unit').value = source?.unit ?? (angular ? '\u00b0' : '');
        element('dim-symbol').value = source?.symbol ?? '';
        element('dim-parentheses').checked = !!source?.parentheses;
        element('dim-grade').checked = !!source?.show_fit;
        element('dim-element').value = source?.fit && /^[a-z]/.test(source.fit) ? 'Shaft' : 'Hole';
        updateFits(source?.fit);
        element('dim-default').checked = false;
        element('dim-value').value = current.override ?? '';
        element('dim-before').value = source?.before ?? source?.prefix ?? '';
        element('dim-after').value = source?.after ?? source?.suffix_text ?? (source?.unit ? '' : source?.suffix) ?? '';
        element('dim-below').value = source?.below ?? '';

        session.toleranceTarget = entity?.id;
        const { format, upper, lower } =
            (entity ? entity.tolerance : session.dimensionOptions) ?? dimensionTolerance('none');
        element('dim-show').checked = format !== 'none';
        element('tol-deviations').checked = format === 'none' || format === 'deviations';
        element('tol-symmetric').checked = format === 'symmetric';
        element('tol-limits').checked = format === 'limits';
        element('tolerance-format').value = format;
        element('tolerance-upper').value = String(fieldValue(entity ? upper : upper * scale));
        element('tolerance-lower').value = String(fieldValue(entity ? lower : lower * scale));
        updateToleranceFields();
        element('tolerance-dialog').showModal();
        previewDimension();
        element('dim-before').focus();
        const font = source?.gostFont || defaultDrawingFont();
        if (font)
            void loadFonts(font).then(() => {
                if (element('tolerance-dialog').open) previewDimension();
            });
    }

    function gdtDatumInputs() {
        return {
            labels: [element('gdt-datum-1'), element('gdt-datum-2'), element('gdt-datum-3')],
            modifiers: [
                element('gdt-datum-modifier-1'),
                element('gdt-datum-modifier-2'),
                element('gdt-datum-modifier-3'),
            ],
        };
    }

    function syncGdtDatums() {
        const free = DATUM_FREE_GDT_TYPES.has(element('gdt-type').value);
        const { labels, modifiers } = gdtDatumInputs();
        for (const field of labels) field.disabled = free;
        for (const field of modifiers) field.disabled = free;
    }

    /**
     * Edit an existing surface-finish, datum or geometric-tolerance annotation.
     * @param {import('../types.js').DrawingEntity} entity
     */
    function openSymbol(entity: import('../types.js').DrawingEntity) {
        if (!entity || entity.kind !== 'symbol') throw Error(L('Select an annotation'));
        if (entity.family === 'macro') {
            editDraft(entity);
            return;
        }
        symbolTarget = entity.id;
        const title =
            entity.family === 'surface'
                ? 'Surface Finish'
                : entity.family === 'datum'
                  ? 'Datum'
                  : 'Geometric Tolerance';
        element('symbol-title').textContent = L(title);
        element('symbol-error').textContent = '';
        measurements.setLengthField('symbol-height', entity.height);
        element('symbol-unit').textContent = measurements.displayUnit;
        element('symbol-scale').value = String(entity.scale);
        element('symbol-rotation').value = String(G.degrees(Number.isFinite(entity.angle) ? Number(entity.angle) : 0));
        const surface = entity.family === 'surface';
        const datum = entity.family === 'datum';
        const gdt = entity.family === 'gdt';
        element('symbol-surface-fields').hidden = !surface;
        element('symbol-datum-fields').hidden = !datum;
        element('symbol-gdt-fields').hidden = !gdt;
        if (surface) {
            element('surface-type').value = entity.surface_type;
            element('surface-parameter').value = entity.parameter;
            element('surface-value').value = entity.value;
            element('surface-extra').value = entity.extra ?? '';
            element('surface-parenthesized').checked = !!entity.parenthesized_sign;
        } else if (datum) {
            element('symbol-datum').value = entity.datum;
        } else {
            element('gdt-type').value = entity.gdt_type;
            element('gdt-tolerance').value = entity.tolerance;
            const { labels, modifiers } = gdtDatumInputs();
            for (let index = 0; index < labels.length; index += 1) {
                const item = entity.datums[index];
                labels[index].value = item?.label ?? '';
                modifiers[index].value = item?.modifier ?? '';
            }
            element('gdt-modifier').value = entity.modifier ?? '';
            element('gdt-prefix').value = entity.tolerance_prefix ?? (entity.diameter ? '\u2300' : '');
            syncGdtDatums();
        }
        element('symbol-dialog').showModal();
        element('symbol-scale').focus?.();
    }

    function closeSymbol() {
        symbolTarget = undefined;
        element('symbol-dialog').close();
        focusCanvas();
    }

    /** @param {SubmitEvent} event */
    function submitSymbol(event: SubmitEvent) {
        event.preventDefault();
        try {
            const target = symbolTarget ? store.find(symbolTarget) : undefined;
            if (!target || target.kind !== 'symbol') throw Error(L('Select an annotation'));
            if (!store.editable(target)) throw Error(L('Layer is locked'));
            const height = measurements.lengthField('symbol-height');
            const scale = Number(element('symbol-scale').value);
            const rotation = Number(element('symbol-rotation').value);
            if (!(scale > 0 && Number.isFinite(scale))) throw Error(L('Symbol scale must be positive'));
            if (!Number.isFinite(rotation)) throw Error(L('Enter a valid number'));
            const updated = {
                ...target,
                height,
                scale,
                angle: (rotation * Math.PI) / 180,
            };
            if (target.family === 'surface') {
                updated.surface_type = element('surface-type').value as import('../types.js').SurfaceFinishType;
                updated.parameter = element('surface-parameter').value.trim();
                updated.value = element('surface-value').value.trim();
                updated.extra = element('surface-extra').value.trim();
                updated.parenthesized_sign = element('surface-parenthesized').checked;
            } else if (target.family === 'datum') {
                updated.datum = element('symbol-datum').value.trim();
            } else {
                const type = element('gdt-type').value;
                /** @type {import('../types.js').GdtDatum[]} */
                const datums: import('../types.js').GdtDatum[] = [];
                const { labels, modifiers } = gdtDatumInputs();
                for (let index = 0; index < labels.length; index += 1) {
                    const label = labels[index].value.trim();
                    const modifier = modifiers[index].value;
                    if (label || modifier) datums.push({ label, modifier });
                }
                updated.gdt_type = type;
                updated.tolerance = element('gdt-tolerance').value.trim();
                updated.datums = gdtDatums({ gdt_type: type, datums });
                updated.modifier = element('gdt-modifier').value;
                updated.tolerance_prefix = element('gdt-prefix').value;
                updated.diameter = updated.tolerance_prefix === '\u2300';
            }
            validateSymbol(updated);
            store.change(() => Object.assign(target, updated), [target.id]);
            closeSymbol();
        } catch (error) {
            element('symbol-error').textContent = errorMessage(error);
        }
    }

    function closeText() {
        cancel();
        focusCanvas();
    }

    /** @param {SubmitEvent} event */
    function submitTolerance(event: SubmitEvent) {
        event.preventDefault();
        try {
            if (!session.toleranceTarget && originalLocation)
                measured = dimensionParts(placedDimension(session, inputs, location())).measured;
            const entity = session.toleranceTarget ? store.find(session.toleranceTarget) : undefined;
            const values = inscription();
            syncFit(values);
            if (!draftStyle) throw Error(L('Dimension style is unavailable'));
            draftStyle.decimals = Number(element('dim-decimals').value);
            const tolerance = readTolerance();
            const style = dimensionStyleValues(draftStyle);
            const check = dimensionLabel({ ...style, ...values, tolerance }, measured ?? 30 / dimensionFactor(values));
            if (
                (measured !== undefined || values.annotation.numeric_override) &&
                tolerance.format === 'limits' &&
                tolerance.upper !== tolerance.lower &&
                check.stack?.top === check.stack?.bottom
            )
                throw Error(L('Increase precision to distinguish the limits'));
            const model = { ...tolerance, upper: tolerance.upper / scale, lower: tolerance.lower / scale };
            const point = originalLocation ? location() : undefined;
            if (session.toleranceTarget) {
                if (!entity || entity.kind !== 'dimension' || !store.editable(entity))
                    throw Error(L('Layer is locked'));
                store.change(() => {
                    const moved = Boolean(point && G.dist(point, entity.p) > 1e-9);
                    if (moved && point) moveDimension(entity, point);
                    if (entity.annotation?.shelf_direction !== values.annotation.shelf_direction) {
                        delete entity.textPosition;
                        delete entity.textAngle;
                    }
                    Object.assign(entity, style, values, { tolerance });
                    if (moved && point && entity.annotation?.shelf_direction)
                        entity.annotation.shelf_elbow = [point[0], point[1]];
                    dimensionParts(entity);
                }, [entity.id]);
            } else {
                const previous = session.dimensionOptions,
                    priorStyle = inputs.dimensionStyle();
                try {
                    inputs.setDimensionStyle(style);
                    session.dimensionOptions = { ...model, ...values };
                    if (point) commitDimension(point);
                } catch (error) {
                    session.dimensionOptions = previous;
                    inputs.setDimensionStyle(priorStyle);
                    throw error;
                }
            }
            if (element('dim-default').checked) {
                session.dimensionStyle = style;
                const { placement, extension_lines, dimension_lines, unit, parentheses, fit, show_fit } =
                    values.annotation;
                session.dimensionDefaults = {
                    ...model,
                    annotation: {
                        placement,
                        extension_lines,
                        dimension_lines,
                        unit: angular ? '' : unit,
                        parentheses,
                        fit,
                        show_fit,
                        dimlfac: angular ? measurements.factor() : scale,
                    },
                };
                if (point && !entity) session.dimensionOptions = session.dimensionDefaults;
            }
            element('tolerance-dialog').close();
            if (entity) tell(template('{0} updated', L('Dimension')));
            else if (!point) tell(L('Dimension settings applied. Pick geometry to create the dimension.'));
        } catch (error) {
            element('tolerance-error').textContent = errorMessage(error);
        }
    }

    /** @param {SubmitEvent} event */
    function submitText(event: SubmitEvent) {
        event.preventDefault();
        const draft = session.textDraft;
        if (!draft) return;
        const text = element('text-content').value;
        if (!text.trim()) {
            element('text-content').setCustomValidity(L('Enter text.'));
            element('text-content').reportValidity();
            return;
        }
        const height = measurements.lengthField('text-height');
        const angle = draft.angle ?? 0;
        const align = element('text-alignment').value;
        const { p, width, id, kind } = draft;
        try {
            const leader = kind === 'leader';
            const file = element('text-font').value;
            const attachment = align === 'center' ? 2 : align === 'right' ? 3 : 1;
            const arrow = {
                arrowLength: measurements.lengthField('leader-length'),
                arrowWidth: measurements.lengthField('leader-width'),
                headStyle: element('leader-head').value,
            };
            if (leader) {
                if (draft.kind !== 'leader') throw Error(L('Leader points are unavailable'));
                if (!Number.isFinite(height) || height <= 0) throw Error(L('Use a positive text height'));
                leaderParts(draft.points, arrow.arrowLength, arrow.arrowWidth);
            }
            store.change(
                () => {
                    if (id) {
                        const entity = store.find(id);
                        if (!entity || !store.editable(entity)) throw Error(L('Layer is locked'));
                        if (leader) Object.assign(entity, { height, text, ...arrow });
                        else {
                            if (file !== initialFont) {
                                Object.assign(entity, fontStyle(file), { textFont: undefined });
                                if (entity.bold || entity.italic || entity.underline) entity.rawText = undefined;
                                else if (entity.rawText !== undefined)
                                    entity.rawText = entity.rawText.replace(/\\[fF][^;]*;/g, '');
                            }
                            if (entity.kind === 'text' && entity.nativeText && entity.align !== align) {
                                entity.nativeText.horizontal = align === 'center' ? 1 : align === 'right' ? 2 : 0;
                                entity.nativeText.insertion = [0, 0];
                                entity.nativeText.alignment = [0, 0];
                            }
                            if (
                                entity.attachment !== undefined ||
                                (file && entity.top && !(entity.kind === 'text' && entity.nativeText))
                            )
                                entity.attachment = 3 * Math.floor(((entity.attachment ?? 1) - 1) / 3) + attachment;
                            if (styles.some((key) => !!entity[key] !== session.textAppearance[key]))
                                entity.rawText = undefined;
                            Object.assign(entity, { height, angle, align, ...session.textAppearance });
                            if (entity.text !== text) Object.assign(entity, { text, rawText: undefined });
                        }
                    } else if (leader) {
                        if (draft.kind !== 'leader') throw Error(L('Leader points are unavailable'));
                        const [start, elbow, end, ...rest] = draft.points;
                        if (!start || !elbow || !end) throw Error(L('Leader points are unavailable'));
                        store.put(
                            { kind: 'leader', points: [start, elbow, end, ...rest], height, text, ...arrow },
                            getActiveLayer(),
                        );
                    } else {
                        if (!p) throw Error(L('Pick two opposite corners of the text area'));
                        store.put(
                            {
                                kind: 'text',
                                p,
                                width,
                                text,
                                height,
                                angle,
                                align,
                                top: true,
                                ...session.textAppearance,
                                ...(file ? { ...fontStyle(file), attachment } : {}),
                            },
                            getActiveLayer(),
                        );
                    }
                },
                id ? [id] : [],
            );
            if (!leader && !id && drawingFontFiles().length) {
                remembered = file;
                try {
                    globalThis.localStorage?.setItem(fontKey, file);
                } catch {
                    /* Session only. */
                }
            }
            closeText();
            tell(template(id ? '{0} updated' : '{0} created', L(leader ? 'Leader' : 'Text')));
        } catch (error) {
            element('text-dialog-error').textContent = errorMessage(error);
        }
    }

    /** @param {string} id @param {(HTMLInputElement | HTMLTextAreaElement)[]} fields */
    function symbolBar(id: string, fields: (HTMLInputElement | HTMLTextAreaElement)[]) {
        let target = fields[0];
        for (const field of fields) field.addEventListener('focus', () => (target = field));
        if (id === 'dimension-symbols') element('dim-value').addEventListener('focus', () => (target = fields[0]));
        for (const symbol of ['\u2300', 'R', 'M', '\u00b1', '\u00b0', '\u25a1', '\u00d7', '\u00b2', '\u00b3']) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = symbol;
            button.onclick = () => {
                target.setRangeText(
                    symbol,
                    target.selectionStart ?? target.value.length,
                    target.selectionEnd ?? target.value.length,
                    'end',
                );
                element(id).parentElement?.removeAttribute('open');
                target.focus();
                target.dispatchEvent(new Event('input', { bubbles: true }));
            };
            element(id).append(button);
        }
    }

    function bindDialogs() {
        element('symbol-close').onclick = closeSymbol;
        element('symbol-cancel').onclick = closeSymbol;
        element('symbol-form').onsubmit = submitSymbol;
        element('gdt-type').onchange = () => syncGdtDatums();
        element('symbol-dialog').addEventListener('cancel', (event) => {
            event.preventDefault();
            closeSymbol();
        });
        element('text-close').onclick = closeText;
        element('tolerance-close').onclick = () => element('tolerance-dialog').close();
        element('dim-chamfer').onclick = () => {
            element('dim-after').value += '\u00d745\u00b0';
            previewDimension();
        };
        for (const key of styles)
            element('text-' + key).onclick = () => {
                session.textAppearance[key] = !session.textAppearance[key];
                previewFont();
                render();
            };
        const syncMode = () => {
            if (element('tol-symmetric').checked) {
                element('dim-fit').value = '';
                element('dim-grade').checked = false;
                syncGrade();
            }
            const format = element('tol-limits').checked
                ? 'limits'
                : element('tol-symmetric').checked
                  ? 'symmetric'
                  : 'deviations';
            element('tolerance-format').value = element('dim-show').checked ? format : 'none';
            updateToleranceFields();
            previewDimension();
        };
        for (const id of ['dim-show', 'tol-limits', 'tol-deviations', 'tol-symmetric']) element(id).onchange = syncMode;
        const applyField = () => {
            syncGrade();
            element('dim-grade').checked = !!element('dim-fit').value;
            if (element('dim-fit').value) {
                element('dim-show').checked = true;
                if (!element('tol-limits').checked) element('tol-deviations').checked = true;
            }
            syncMode();
        };
        element('dim-fit').onchange = applyField;
        const applyGrade = () => {
            const grade = element('dim-it').value;
            const zone = element('dim-fit').value.replace(/\d+$/, '');
            const base = element('dim-element').value === 'Hole' ? 'H' : 'h';
            element('dim-fit').value = grade ? (fields.includes(zone + grade) ? zone : base) + grade : '';
            applyField();
        };
        element('dim-it').onchange = applyGrade;
        element('dim-element').onchange = () => {
            const previous = element('dim-fit').value;
            const hole = element('dim-element').value === 'Hole';
            const equivalent = hole ? previous.toUpperCase() : previous.toLowerCase();
            const grade = element('dim-it').value;
            updateFits(fields.includes(equivalent) ? equivalent : grade ? (hole ? 'H' : 'h') + grade : '');
            applyField();
        };
        element('dim-grade').onchange = () => {
            if (element('dim-grade').checked && !element('dim-fit').value) {
                element('dim-it').value = '7';
                applyGrade();
            } else previewDimension();
        };
        element('dim-unit').onchange = changeUnit;
        element('dim-auto').onchange = () => {
            if (element('dim-auto').checked)
                element('dim-nominal').value = String(fieldValue(measured === undefined ? 30 : measured * scale));
            syncMode();
        };
        symbolBar('text-symbols', [element('text-content')]);
        symbolBar('dimension-symbols', [element('dim-before'), element('dim-after'), element('dim-below')]);
        element('tolerance-form').addEventListener('input', previewDimension);
        element('tolerance-setup').onclick = () => openTolerance();
        element('tolerance-format').onchange = () => {
            updateToleranceFields();
            previewDimension();
        };
        element('tolerance-cancel').onclick = () => element('tolerance-dialog').close();
        element('tolerance-form').onsubmit = submitTolerance;
        element('text-cancel').onclick = closeText;
        element('text-dialog').addEventListener('cancel', (event) => {
            event.preventDefault();
            closeText();
        });
        element('text-content').addEventListener('input', () => element('text-content').setCustomValidity(''));
        element('text-font').onchange = selectFont;
        element('text-form').addEventListener('input', () => {
            if (session.textDraft?.kind !== 'leader') previewFont();
            render();
        });
        element('text-form').addEventListener('keydown', (event) => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
                event.preventDefault();
                element('text-form').requestSubmit();
            }
        });
        element('text-form').onsubmit = submitText;
    }

    return { bindDialogs, openSymbol, openText, openTolerance, updateToleranceFields };
}
