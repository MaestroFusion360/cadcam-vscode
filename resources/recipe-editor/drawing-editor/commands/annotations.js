// @ts-check
/** @import { CommandSession, DrawingStore, Measurements } from '../types.js' */
import { errorMessage } from '../../js/core/errors.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { addDimensionStyle } from '../ui/editor-view.js';
import { dimensionLabel, dimensionParts, dimensionStyleValues, dimensionTolerance } from '../geometry/dimension.js';
import { leaderDefaults, leaderParts } from '../geometry/leader.js';
import { angularGeometry, angularMode, radialSource } from './dimension-input.js';
import { dimensionFactor } from '../document/units.js';
import { L, template } from '../i18n.js';

import { fields, lookupFit } from '../geometry/fits.js';
import { defaultDrawingFont, drawingFontFiles } from '../geometry/font-programs.js';
import { loadFonts, drawInscription } from '../rendering/fonts.js';

const fontKey = 'cadcam.drawing.textFont';
/** @type {readonly ['bold', 'italic', 'underline']} */
const styles = ['bold', 'italic', 'underline'];

// Text, leader and dimension-tolerance dialogs. The module owns the dialog DOM
// and commits edits through the drawing store.
/**
 * @param {object} deps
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
}) {
    /**
     * @type {string | undefined}
     */
    let remembered;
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
    function fontStyle(file) {
        if (!file) return { gostFont: undefined, textStyle: undefined };
        const base = 'MC-' + file.replace(/\.(shx|lff)$/i, '').replace(/[^\w-]/g, '_');
        let textStyle = base;
        const styles = store.imported?.source.textStyles;
        let suffix = 1;
        /** @param {string} name */
        const key = (name) => name.toLowerCase().replace(/\.shx$/, '');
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
    function openText(draft) {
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

    /** @type {(ReturnType<typeof dimensionStyleValues> & { id: string }) | undefined} */
    let draftStyle;
    /**
     * @type {number | undefined}
     */
    let measured;
    let angular = false;
    /** @type {import('../types.js').Annotation | undefined} */
    let source;
    /**
     * @returns {{ override: string; annotation: import('../types.js').Annotation }}
     */
    function inscription() {
        const override = element('dim-value').value.trim();
        const prefix = element('dim-before').value;
        const suffix = element('dim-after').value;
        const below = element('dim-below').value;
        const automatic = element('dim-auto').checked;
        const nominal = element('dim-nominal').value;
        if (!automatic && !(Number(nominal) > 0)) throw Error(L('Use a positive dimension value'));
        const unit = angular ? '\u00b0' : element('dim-unit').value;
        const annotation = {
            ...source,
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
        delete annotation.before;
        delete annotation.after;
        if (annotation.numeric_override && Number(override.replace(',', '.')) <= 0)
            throw Error(L('Use a positive dimension value'));
        return { override: annotation.numeric_override ? override.replace(',', '.') : override, annotation };
    }

    /**
     * @param {number} factor
     */
    function readTolerance(factor) {
        /** @param {Parameters<typeof measurements.lengthField>[0]} id */
        const read = (id) => (angular ? Number(element(id).value.replace(',', '.')) : measurements.lengthField(id));
        return dimensionTolerance(
            element('tolerance-format').value,
            read('tolerance-upper') * factor,
            read('tolerance-lower') * factor,
        );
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
    function syncFit(values) {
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
        measurements.setLengthField('tolerance-upper', measurements.mmToModel(fit.upper));
        measurements.setLengthField('tolerance-lower', measurements.mmToModel(fit.lower));
    }

    function previewDimension() {
        const preview = element('dimension-preview');
        try {
            if (!draftStyle) throw Error(L('Dimension style is unavailable'));
            const values = inscription();
            syncFit(values);
            draftStyle.decimals = Number(element('dim-decimals').value);
            const tolerance = readTolerance(dimensionFactor(values));
            const label = dimensionLabel(
                { ...draftStyle, ...values, tolerance },
                measured ?? 30 / dimensionFactor(values),
            );
            if (preview.width) {
                const ctx = preview.getContext('2d');
                if (ctx) {
                    ctx.clearRect(0, 0, preview.width, preview.height);
                    ctx.save();
                    ctx.strokeStyle = ctx.fillStyle = '#f4f6fb';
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
    function openTolerance(entity) {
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
        for (const control of [
            element('dim-unit'),
            element('dim-symbol'),
            element('dim-fit'),
            element('dim-grade'),
            element('dim-it'),
            element('dim-element'),
        ])
            control.disabled = angular;
        const current = entity ?? inputs.dimensionFields(undefined, dim);
        source = current.annotation;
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
        element('dimension-example').hidden = measured !== undefined;
        draftStyle = { ...dimensionStyleValues(current), id: 'dialog' };
        const panel = element('dim-style');
        panel.replaceChildren();
        addDimensionStyle(
            panel,
            draftStyle,
            false,
            measurements,
            (/** @type {(() => void) | undefined} */ change) => {
                change?.();
                previewDimension();
            },
            (/** @type {string} */ message) => (element('tolerance-error').textContent = message),
        );
        element('dim-decimals').value = String(draftStyle.decimals);
        element('dim-auto').checked = source?.automatic !== false;
        element('dim-nominal').value = element('dim-auto').checked
            ? String((measured ?? 30 / dimensionFactor(current)) * dimensionFactor(current))
            : (source?.nominal ?? '');
        element('dim-unit').value = source?.unit ?? '';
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
        if (angular) {
            element('tolerance-upper').value = String(upper);
            element('tolerance-lower').value = String(lower);
        } else {
            measurements.setLengthField('tolerance-upper', upper / dimensionFactor(entity));
            measurements.setLengthField('tolerance-lower', lower / dimensionFactor(entity));
        }
        updateToleranceFields();
        previewDimension();
        element('tolerance-dialog').showModal();
        element('dim-before').focus();
        const font = source?.gostFont || defaultDrawingFont();
        if (font)
            void loadFonts(font).then(() => {
                if (element('tolerance-dialog').open) previewDimension();
            });
    }

    function closeText() {
        cancel();
        focusCanvas();
    }

    /** @param {SubmitEvent} event */
    function submitTolerance(event) {
        event.preventDefault();
        try {
            const entity = session.toleranceTarget ? store.find(session.toleranceTarget) : undefined;
            const values = inscription();
            syncFit(values);
            if (!draftStyle) throw Error(L('Dimension style is unavailable'));
            draftStyle.decimals = Number(element('dim-decimals').value);
            const factor = dimensionFactor(entity);
            const tolerance = readTolerance(factor);
            const style = dimensionStyleValues(draftStyle);
            const check = dimensionLabel(
                { ...style, ...values, tolerance: readTolerance(dimensionFactor(values)) },
                measured ?? 30 / dimensionFactor(values),
            );
            if (
                (measured !== undefined || values.annotation.numeric_override) &&
                tolerance.format === 'limits' &&
                tolerance.upper !== tolerance.lower &&
                check.stack?.top === check.stack?.bottom
            )
                throw Error(L('Increase precision to distinguish the limits'));
            if (session.toleranceTarget) {
                if (!entity || !store.editable(entity)) throw Error(L('Layer is locked'));
                store.change(() => Object.assign(entity, style, values, { tolerance }));
            } else {
                inputs.setDimensionStyle(style);
                delete values.annotation.dimlfac;
                delete values.annotation.tolerance_decimals;
                session.dimensionOptions = { ...tolerance, ...values };
                render();
            }
            if (element('dim-default').checked) {
                session.dimensionStyle = style;
                session.dimensionDefaults = {
                    ...readTolerance(1),
                    annotation: {
                        unit: angular ? '' : values.annotation.unit,
                        parentheses: values.annotation.parentheses,
                    },
                };
            }
            element('tolerance-dialog').close();
            tell(template('{0} updated', L('Dimension')));
        } catch (error) {
            element('tolerance-error').textContent = errorMessage(error);
        }
    }

    /** @param {SubmitEvent} event */
    function submitText(event) {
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
            store.change(() => {
                if (id) {
                    const entity = store.find(id);
                    if (!entity || !store.editable(entity)) throw Error(L('Layer is locked'));
                    if (leader) Object.assign(entity, { height, text, ...arrow });
                    else {
                        if (file !== initialFont) {
                            Object.assign(entity, fontStyle(file));
                            if (entity.bold || entity.italic || entity.underline) entity.rawText = undefined;
                            else if (entity.rawText !== undefined)
                                entity.rawText = entity.rawText.replace(/\\[fF][^;]*;/g, '');
                        }
                        if (entity.attachment !== undefined || (file && entity.top))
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
            });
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
    function symbolBar(id, fields) {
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
        element('dim-auto').onchange = () => {
            if (element('dim-auto').checked)
                element('dim-nominal').value = String(
                    measured === undefined ? 30 : measured * dimensionFactor({ annotation: source }),
                );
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

    return { bindDialogs, openText, openTolerance, updateToleranceFields };
}
