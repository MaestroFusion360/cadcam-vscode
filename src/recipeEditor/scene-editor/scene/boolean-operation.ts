import type { SceneHistory, SceneModel, SceneState } from '../types.js';
import type { Label, Status } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { booleanLabels } from '../document/scene-model.js';

// Boolean operation panel: body discovery, selection and preview request.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {SceneHistory} deps.history
 * @param {Status} deps.status
 * @param {() => void} deps.renderAll
 */
export function createBooleanOperation({
    state,
    L,
    model,
    history,
    status,
    renderAll,
}: {
    state: SceneState;
    L: Label;
    model: SceneModel;
    history: SceneHistory;
    status: Status;
    renderAll: () => void;
}) {
    /**
     * @param {'boolean-operation' | 'boolean-base' | 'boolean-tool'} id
     * @param {readonly (readonly string[])[]} choices
     * @param {string} value
     */
    function setSelectOptions(
        id: 'boolean-operation' | 'boolean-base' | 'boolean-tool',
        choices: readonly (readonly string[])[],
        value: string,
    ) {
        const select = element(id);
        select.replaceChildren(...choices.map(([key, text]) => new Option(text, key)));
        select.value = value;
    }

    function renderBooleanPanel() {
        const edit = state.booleanEdit;
        element('boolean-panel').hidden = !edit;
        for (const button of document.querySelectorAll('[data-boolean]') as NodeListOf<HTMLButtonElement>) {
            const active = edit?.operation === button.dataset.boolean;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        if (!edit) return;
        const bodies = model.booleanBodies();
        if (!bodies.includes(edit.base)) edit.base = bodies[0] ?? '';
        const tools = bodies.filter((name) => name !== edit.base);
        if (!tools.includes(edit.tool)) edit.tool = tools[0] ?? '';
        setSelectOptions(
            'boolean-operation',
            Object.entries(booleanLabels).map(([key, label]) => [key, L(label)]),
            edit.operation,
        );
        setSelectOptions(
            'boolean-base',
            bodies.map((name) => [name, name]),
            edit.base,
        );
        setSelectOptions(
            'boolean-tool',
            tools.map((name) => [name, name]),
            edit.tool,
        );
    }

    function openBoolean(operation = 'union') {
        if (state.nativePreviewRequest || state.applyRequest) return;
        history.flushEdit();
        state.operation = 'boolean';
        const selected = model.currentList()[state.selected];
        state.booleanEdit = {
            ...state.booleanEdit,
            operation,
            base:
                state.booleanEdit?.base ??
                (model.isBodyList() ? model.bodyName(selected) : state.actions[state.selected]?.object) ??
                '',
            tool: state.booleanEdit?.tool ?? '',
        };
        state.tab = 'params';
        renderAll();
        if (model.booleanBodies().length < 2) status(L('Add at least two STEP or primitive solids.'), 'error');
        element('boolean-tool').focus();
    }

    function closeBoolean() {
        if (!state.booleanEdit || state.nativePreviewRequest) return;
        state.booleanEdit = null;
        state.operation = 'primitives';
        renderAll();
    }

    return { closeBoolean, openBoolean, renderBooleanPanel };
}
