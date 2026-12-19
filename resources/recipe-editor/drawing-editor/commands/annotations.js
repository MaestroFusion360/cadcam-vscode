// @ts-check
/** @import { CommandSession, DrawingStore, Measurements } from '../types.js' */
import { errorMessage } from '../../js/core/errors.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { addDimensionStyle } from '../ui/editor-view.js';
import { dimensionLabel, dimensionParts, dimensionStyleValues, dimensionTolerance } from '../geometry/dimension.js';
import { leaderDefaults, leaderParts } from '../geometry/leader.js';
import { dimensionFactor } from '../document/units.js';
import { L, template } from '../i18n.js';

import { drawingFontFiles } from '../geometry/font-programs.js';
import { gostText } from '../geometry/gost.js';
import { loadFonts, strokeRun } from '../rendering/fonts.js';

const fontKey = 'cadcam.drawing.textFont';
const { degrees, radians } = G;

// Text, leader and dimension-tolerance dialogs. The module owns the dialog DOM
// and commits edits through the drawing store.
/**
 * @param {object} deps
 * @param {import("../types.js").CommandInputs} deps.inputs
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
    let remembered = '';
    try {
        remembered = globalThis.localStorage?.getItem(fontKey) || '';
    } catch {
        /* Session only. */
    }
    let initialFont = '';

    function previewFont() {
        const canvas = element('text-font-preview');
        if (!canvas.width || canvas.hidden) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        const text = element('text-content').value || '\u230030 \u00b10,1   R5   \u0410\u0411\u0412';
        const lines = text.split('\n');
        const align = element('text-alignment').value;
        const anchor = align === 'center' ? 0.5 : align === 'right' ? 1 : 0;
        const gostFont = element('text-font').value;
        const angle = radians(Number(element('text-angle').value) || 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.save();
        ctx.strokeStyle = ctx.fillStyle = '#eef1f7';
        ctx.font = '44px Arial';
        const rows = lines.map((line) => {
            const run = gostText({ ...session.textDraft, text: line, height: 36, gostFont });
            return { line, run, width: run?.width ?? ctx.measureText(line).width };
        });
        const width = rows.reduce((max, row) => Math.max(max, row.width), 1);
        const height = rows.length * 52;
        const cos = Math.abs(Math.cos(angle)),
            sin = Math.abs(Math.sin(angle));
        const scale = Math.min(
            1,
            (canvas.width - 32) / (width * cos + height * sin),
            (canvas.height - 16) / (width * sin + height * cos),
        );
        ctx.translate(canvas.width / 2, canvas.height / 2);
        ctx.rotate(-angle);
        ctx.scale(scale, scale);
        for (const [index, row] of rows.entries()) {
            const x = -width / 2 + anchor * (width - row.width);
            const y = index * 52 - height / 2 + 42;
            if (row.run) {
                ctx.beginPath();
                ctx.lineWidth = 2;
                strokeRun(ctx, row.run, 1, x, y);
                ctx.stroke();
            } else ctx.fillText(row.line, x, y);
        }
        ctx.restore();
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

    function fontStyle(file) {
        if (!file) return { gostFont: undefined, textStyle: undefined };
        const base = 'MC-' + file.replace(/\.(shx|lff)$/i, '').replace(/[^\w-]/g, '_');
        let textStyle = base;
        const styles = store.imported?.source.textStyles;
        let suffix = 1;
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

    function openText(draft) {
        session.textDraft = draft;
        const leader = draft.kind === 'leader';
        const title = L(leader ? 'Leader' : 'Text');
        element('text-title').textContent = draft.id ? template('Edit {0}', title) : title;
        element('text-insert').textContent = L(draft.id ? 'Apply' : 'Insert');
        element('text-dialog-error').textContent = '';
        element('text-content').value = draft.text ?? '';
        element('text-content').setCustomValidity('');
        element('text-font-field').hidden = element('text-font-preview').hidden = leader;
        if (!leader) {
            const select = element('text-font');
            const files = drawingFontFiles()
                .map(([file]) => file)
                .sort();
            const wanted = draft.id ? draft.gostFont || '' : remembered;
            initialFont =
                files.find(
                    (file) => file.toLowerCase().replace(/\.shx$/, '') === wanted.toLowerCase().replace(/\.shx$/, ''),
                ) || '';
            if (draft.id && wanted && !initialFont) files.push((initialFont = wanted));
            select.replaceChildren(new Option('Standard (Arial)', ''), ...files.map((file) => new Option(file, file)));
            select.value = initialFont;
            selectFont();
        }
        measurements.setLengthField('text-height', draft.height ?? measurements.mmToModel(5));
        element('text-angle').value = String(degrees(draft.angle ?? 0));
        element('text-alignment').value = draft.align ?? 'left';
        element('text-rotation-field').hidden = element('text-alignment-field').hidden = leader;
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
        element('tolerance-upper-field').hidden = format === 'none';
        element('tolerance-lower-field').hidden = format === 'symmetric' || format === 'none';
        element('tolerance-upper-label').textContent =
            L(format === 'symmetric' ? 'Deviation' : 'Upper deviation') + ' (' + measurements.displayUnit + ')';
        element('tolerance-error').textContent = '';
    }

    let draftStyle;
    let measured;
    let source;
    function inscription() {
        const override = element('dim-value').value.trim();
        const prefix = element('dim-before').value;
        const suffix = element('dim-after').value;
        const below = element('dim-below').value;
        const annotation = {
            ...source,
            prefix,
            suffix_text: suffix,
            below,
            suffix: [source?.unit, suffix].filter(Boolean).join(' '),
            numeric_override: Boolean(override && Number.isFinite(Number(override.replace(',', '.')))),
        };
        delete annotation.before;
        delete annotation.after;
        if (annotation.numeric_override && Number(override.replace(',', '.')) <= 0)
            throw Error(L('Use a positive dimension value'));
        return { override: annotation.numeric_override ? override.replace(',', '.') : override, annotation };
    }

    function readTolerance(factor) {
        return dimensionTolerance(
            element('tolerance-format').value,
            measurements.lengthField('tolerance-upper') * factor,
            measurements.lengthField('tolerance-lower') * factor,
        );
    }

    function previewDimension() {
        const preview = element('dimension-preview');
        try {
            const values = inscription();
            const tolerance = readTolerance(dimensionFactor(values));
            const label = dimensionLabel(
                { ...draftStyle, ...values, tolerance },
                measured ?? 30 / dimensionFactor(values),
            );
            const [main, ...below] = label.text.split('\n');
            const title = document.createElement('span');
            title.textContent = main;
            preview.replaceChildren(title);
            if (label.stack) {
                const stack = document.createElement('span');
                stack.className = 'dimension-stack';
                stack.textContent = label.stack.top + '\n' + label.stack.bottom;
                const end = document.createElement('span');
                end.textContent = label.stack.end;
                preview.append(stack, end);
            }
            if (below.length) {
                const note = document.createElement('small');
                note.textContent = below.join('\n');
                preview.append(note);
            }
            element('tolerance-error').textContent = '';
        } catch (error) {
            preview.replaceChildren();
            element('tolerance-error').textContent = errorMessage(error);
        }
    }

    function openTolerance(entity) {
        const current = entity ?? inputs.dimensionFields();
        source = current.annotation;
        const [start, end] = session.points;
        if (entity) measured = dimensionParts(entity).measured;
        else if (!end) measured = undefined;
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
            (change) => {
                change();
                previewDimension();
            },
            (message) => (element('tolerance-error').textContent = message),
        );
        element('dim-value').value = current.override ?? '';
        element('dim-before').value = source?.before ?? source?.prefix ?? '';
        element('dim-after').value = source?.after ?? source?.suffix_text ?? (source?.unit ? '' : source?.suffix) ?? '';
        element('dim-below').value = source?.below ?? '';

        session.toleranceTarget = entity?.id;
        const { format, upper, lower } =
            (entity ? entity.tolerance : session.dimensionOptions) ?? dimensionTolerance('none');
        element('tolerance-format').value = format;
        measurements.setLengthField('tolerance-upper', upper / dimensionFactor(entity));
        measurements.setLengthField('tolerance-lower', lower / dimensionFactor(entity));
        updateToleranceFields();
        previewDimension();
        element('tolerance-dialog').showModal();
        element('dim-value').focus();
    }

    function closeText() {
        cancel();
        focusCanvas();
    }

    function submitTolerance(event) {
        event.preventDefault();
        try {
            const entity = session.toleranceTarget ? store.find(session.toleranceTarget) : undefined;
            const factor = dimensionFactor(entity);
            const tolerance = readTolerance(factor);
            const style = dimensionStyleValues(draftStyle);
            const values = inscription();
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
                delete values.annotation.unit;
                delete values.annotation.tolerance_decimals;
                session.dimensionOptions = { ...tolerance, ...values };
                render();
            }
            element('tolerance-dialog').close();
            tell(template('{0} updated', L('Dimension')));
        } catch (error) {
            element('tolerance-error').textContent = errorMessage(error);
        }
    }

    function submitText(event) {
        event.preventDefault();
        if (!session.textDraft) return;
        const text = element('text-content').value;
        if (!text.trim()) {
            element('text-content').setCustomValidity(L('Enter text.'));
            element('text-content').reportValidity();
            return;
        }
        const height = measurements.lengthField('text-height');
        const angle = radians(Number(element('text-angle').value));
        const align = element('text-alignment').value;
        const { p, width, id, kind } = session.textDraft;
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
                if (!Number.isFinite(height) || height <= 0) throw Error(L('Use a positive text height'));
                leaderParts(session.textDraft.points, arrow.arrowLength, arrow.arrowWidth);
            }
            store.change(() => {
                if (id) {
                    const entity = store.find(id);
                    if (!store.editable(entity)) throw Error(L('Layer is locked'));
                    if (leader) Object.assign(entity, { height, text, ...arrow });
                    else {
                        if (file !== initialFont) {
                            Object.assign(entity, fontStyle(file));
                            if (entity.rawText !== undefined)
                                entity.rawText = entity.rawText.replace(/\\[fF][^;]*;/g, '');
                        }
                        if (entity.attachment !== undefined || (file && entity.top))
                            entity.attachment = 3 * Math.floor(((entity.attachment ?? 1) - 1) / 3) + attachment;
                        Object.assign(entity, { height, angle, align });
                        if (entity.text !== text) Object.assign(entity, { text, rawText: undefined });
                    }
                } else if (leader) {
                    store.put({ kind, points: session.textDraft.points, height, text, ...arrow }, getActiveLayer());
                } else {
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
                            ...(file ? { ...fontStyle(file), attachment } : {}),
                        },
                        getActiveLayer(),
                    );
                }
            });
            if (!leader && !id) {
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

    function symbolBar(id, fields) {
        let target = fields[0];
        for (const field of fields) field.addEventListener('focus', () => (target = field));
        if (id === 'dimension-symbols') element('dim-value').addEventListener('focus', () => (target = fields[0]));
        for (const symbol of ['\u2300', 'R', 'M', '\u00b1', '\u00b0', '\u25a1', '\u00d7', '\u00b2', '\u00b3']) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = symbol;
            button.onclick = () => {
                target.setRangeText(symbol, target.selectionStart, target.selectionEnd, 'end');
                target.focus();
                target.dispatchEvent(new Event('input', { bubbles: true }));
            };
            element(id).append(button);
        }
    }

    function bindDialogs() {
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
