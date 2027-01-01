import type {
    FormPanel,
    ListPanel,
    SceneHistory,
    SceneModel,
    SceneState,
    SelectionModifiers,
    ThreeView,
} from '../types.js';
import type { Label, Status } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { createRequestWatchdog } from '../../shared/core/request-watchdog.js';
import { documentSnapshot } from '../document/scene-document.js';

// Coordinates the scene panels and owns selection and busy-state presentation.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneModel} deps.model
 * @param {ListPanel} deps.listPanel
 * @param {FormPanel} deps.formPanel
 * @param {SceneHistory} deps.history
 * @param {ThreeView} deps.threeView
 * @param {() => void} deps.renderOperation
 * @param {Label} deps.L
 * @param {Status} deps.status
 */
export function createSceneView({
    state,
    model,
    listPanel,
    formPanel,
    history,
    threeView,
    renderOperation,
    L,
    status,
}: {
    state: SceneState;
    model: SceneModel;
    listPanel: ListPanel;
    formPanel: FormPanel;
    history: SceneHistory;
    threeView: ThreeView;
    renderOperation: () => void;
    L: Label;
    status: Status;
}) {
    const watch = createRequestWatchdog(() =>
        status(L('The operation is still pending. Cancel it in VS Code or close the editor.'), 'error'),
    );
    function updateButtons() {
        const frozen = Boolean(state.fileRequest || state.applyRequest);
        element('recipe-header').inert = frozen;
        element('recipe-workspace').inert = frozen;
        const busy = frozen || Boolean(state.nativePreviewRequest);
        watch(busy);
        element('delete').disabled = frozen || !state.selection.size;
        element('export-step').disabled = state.loading || busy || !state.objects.length;
        element('apply').disabled = state.loading || busy;
        element('new').disabled = element('open').disabled = element('save').disabled = busy;
        element('import-model').disabled = busy;
        element('measure').disabled = busy;
        element('boolean-apply').disabled = busy || !state.booleanEdit?.tool || !state.booleanEdit?.base;
        for (const id of ['solid-tools', 'transform-tools']) {
            for (const button of element(id).children) {
                if ('disabled' in button) button.disabled = busy;
            }
        }
        const operation = element('run-operation');
        if (operation) operation.disabled = busy;
        element('operation-kind').disabled = busy;
        for (const id of ['boolean-operation', 'boolean-base', 'boolean-tool', 'boolean-cancel'] as const)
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
        const selecting = !state.booleanEdit && (state.operation !== 'measure' || state.showProperties);
        element('select').classList.toggle('active', selecting);
        element('select').setAttribute('aria-pressed', String(selecting));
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
        updateButtons();
        threeView.sync3d();
    }

    function renderEditViews() {
        listPanel.renderList();
        updateButtons();
        threeView.sync3d();
    }

    /**
     * @param {number} index
     * @param {SelectionModifiers} [modifiers]
     */
    function select(index: number, modifiers?: SelectionModifiers) {
        history.flushEdit();
        state.showProperties = index >= 0 && (state.sceneList === 'actions' || state.operation === 'primitives');
        const extend =
            !state.inspecting && (modifiers?.altKey || modifiers?.shiftKey || modifiers?.ctrlKey || modifiers?.metaKey);
        if (extend) {
            if (index < 0 || !modifiers) return;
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

    return {
        refreshDirty,
        renderAll,
        renderEditViews,
        select,
        sync3d: threeView.sync3d,
        updateButtons,
    };
}
