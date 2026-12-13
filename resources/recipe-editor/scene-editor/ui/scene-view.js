import { element } from '../../js/core/dom.js';
import { documentSnapshot } from '../document/scene-document.js';

// Coordinates the scene panels and owns selection and busy-state presentation.
export function createSceneView({ state, model, listPanel, formPanel, history, threeView, renderOperation }) {
    function updateButtons() {
        element('delete').disabled = !state.selection.size;
        const busy = Boolean(state.applyRequest || state.nativePreviewRequest);
        element('apply').disabled = state.loading || busy;
        element('new').disabled = element('open').disabled = element('save').disabled = busy;
        element('import-model').disabled = busy;
        element('boolean-apply').disabled = busy || !state.booleanEdit?.tool || !state.booleanEdit?.base;
        for (const button of element('transform-tools').children) button.disabled = busy;
        const operation = element('run-operation');
        if (operation) operation.disabled = busy;
        element('operation-kind').disabled = busy;
        for (const id of ['boolean-operation', 'boolean-base', 'boolean-tool', 'boolean-cancel'])
            element(id).disabled = busy;
        const nativeReport =
            state.nativePreview?.scene &&
            (state.actions.length !== state.nativePreview.scene.actions.length ||
                state.objects.length !== state.nativePreview.scene.objects.length)
                ? null
                : state.nativePreview?.report;
        const report = state.topologyReport ?? nativeReport ?? state.inspectionReport;
        element('native-report').hidden = !report;
        element('native-report-json').textContent = report ? JSON.stringify(report, null, 2) : '';
        element('select').classList.toggle('active', !state.booleanEdit);
        element('select').setAttribute('aria-pressed', String(!state.booleanEdit));
        history.updateHistory();
    }

    function refreshDirty() {
        state.dirty = state.savedSnapshot !== null && documentSnapshot(state) !== state.savedSnapshot;
        element('dirty').hidden = !state.dirty;
    }

    function renderAll() {
        listPanel.renderList();
        renderOperation();
        formPanel.renderForm();
        listPanel.renderSceneNames();
        updateButtons();
        threeView.sync3d();
    }

    function renderEditViews() {
        listPanel.renderList();
        listPanel.renderSceneNames();
        updateButtons();
        threeView.sync3d();
    }

    function select(index, modifiers) {
        history.flushEdit();
        const extend =
            !state.inspecting && (modifiers?.altKey || modifiers?.shiftKey || modifiers?.ctrlKey || modifiers?.metaKey);
        if (extend) {
            if (index < 0) return;
            const indices = new Set(state.selection);
            if (modifiers.altKey || ((modifiers.ctrlKey || modifiers.metaKey) && indices.has(index)))
                indices.delete(index);
            else indices.add(index);
            model.setSelection(index, [...indices]);
        } else {
            model.setSelection(index);
        }
        state.topologyReport = null;
        const name = model.isBodyList() && model.bodyName(state.objects[state.selected]);
        if (name && state.booleanEdit && !state.nativePreviewRequest && model.booleanBodies().includes(name))
            state.booleanEdit.base = name;
        if (index >= 0) state.tab = 'params';
        renderAll();
    }

    return { refreshDirty, renderAll, renderEditViews, select, sync3d: threeView.sync3d, updateButtons };
}
