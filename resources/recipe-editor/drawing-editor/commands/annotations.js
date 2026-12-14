// @ts-check
/** @import { CommandSession, DrawingStore, Measurements } from '../types.js' */
import { errorMessage } from '../../js/core/errors.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { dimensionTolerance } from '../geometry/dimension.js';
import { leaderDefaults, leaderParts } from '../geometry/leader.js';
import { dimensionFactor } from '../document/units.js';
import { L, template } from '../i18n.js';

const { degrees, radians } = G;

// Text, leader and dimension-tolerance dialogs. The module owns the dialog DOM
// and commits edits through the drawing store.
/**
 * @param {object} deps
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
    session,
    measurements,
    getActiveLayer,
    cancel,
    render,
    tell,
    focusCanvas,
}) {
    function openText(draft) {
        session.textDraft = draft;
        const leader = draft.kind === 'leader';
        const title = L(leader ? 'Leader' : 'Text');
        element('text-title').textContent = draft.id ? template('Edit {0}', title) : title;
        element('text-insert').textContent = L(draft.id ? 'Apply' : 'Insert');
        element('text-dialog-error').textContent = '';
        element('text-content').value = draft.text ?? '';
        element('text-content').setCustomValidity('');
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

    function openTolerance(entity) {
        session.toleranceTarget = entity?.id;
        const { format, upper, lower } =
            (entity ? entity.tolerance : session.dimensionOptions) ?? dimensionTolerance('none');
        element('tolerance-format').value = format;
        measurements.setLengthField('tolerance-upper', upper / dimensionFactor(entity));
        measurements.setLengthField('tolerance-lower', lower / dimensionFactor(entity));
        updateToleranceFields();
        element('tolerance-dialog').showModal();
        element('tolerance-format').focus();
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
            const tolerance = dimensionTolerance(
                element('tolerance-format').value,
                measurements.lengthField('tolerance-upper') * factor,
                measurements.lengthField('tolerance-lower') * factor,
            );
            if (session.toleranceTarget) {
                if (!entity || !store.editable(entity)) throw Error(L('Layer is locked'));
                store.change(() => (entity.tolerance = tolerance));
            } else {
                session.dimensionOptions = tolerance;
                render();
            }
            element('tolerance-dialog').close();
            tell(L(session.toleranceTarget ? 'Dimension tolerance updated' : 'Dimension tolerance set'));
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
                        Object.assign(entity, { height, angle, align });
                        if (entity.text !== text) Object.assign(entity, { text, rawText: undefined });
                    }
                } else if (leader) {
                    store.put({ kind, points: session.textDraft.points, height, text, ...arrow }, getActiveLayer());
                } else {
                    store.put({ kind: 'text', p, width, text, height, angle, align, top: true }, getActiveLayer());
                }
            });
            closeText();
            tell(template(id ? '{0} updated' : '{0} created', L(leader ? 'Leader' : 'Text')));
        } catch (error) {
            element('text-dialog-error').textContent = errorMessage(error);
        }
    }

    function bindDialogs() {
        element('tolerance-setup').onclick = () => openTolerance();
        element('tolerance-format').onchange = updateToleranceFields;
        element('tolerance-cancel').onclick = () => element('tolerance-dialog').close();
        element('tolerance-form').onsubmit = submitTolerance;
        element('text-cancel').onclick = closeText;
        element('text-dialog').addEventListener('cancel', (event) => {
            event.preventDefault();
            closeText();
        });
        element('text-content').addEventListener('input', () => element('text-content').setCustomValidity(''));
        element('text-form').addEventListener('input', () => {
            if (session.textDraft?.kind === 'leader') render();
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
