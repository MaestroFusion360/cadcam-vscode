// @ts-check
import { localizeElements, setStatus } from '../js/core/dom.js';
import { optionalNumber } from '../js/core/math.js';
import { createEditorState, createDomIdGenerator } from './state/editor-state.js';
import { createDraftStore } from './state/draft-store.js';
import { createTranslator } from '../js/core/i18n.js';
import { createSceneModel } from './document/scene-model.js';
import { createHistory } from './document/history.js';
import {
    documentSnapshot as snapshotDocument,
    documentValue as documentOf,
    setDocument,
} from './document/scene-document.js';
import { createDialogs } from './ui/dialogs.js';
import { createFieldRenderer } from './ui/field-renderer.js';
import { createListPanel } from './ui/list-panel.js';
import { setTab } from './ui/tabs.js';
import { createBooleanOperation } from './scene/boolean-operation.js';
import { createGroupTransform } from './scene/group-transform.js';
import { createFormPanel } from './ui/form-panel.js';
import { createThreeView } from './view3d/three-view.js';
import { createSceneView } from './ui/scene-view.js';
import { createSceneCommands } from './scene/commands.js';
import { createOperationPanel } from './ui/operation-panel.js';
import { createJsonPanel } from './ui/json-panel.js';
import { createSceneActions } from './vscode/actions.js';
import { bindSceneEvents } from './ui/scene-events.js';
import { createNativePreview } from './vscode/native-preview.js';
import { createSceneBridge } from './vscode/bridge.js';
import { createCanvasPicking } from './ui/canvas-picking.js';
import { renderSceneHeaderTools } from '../js/ui/header-toolbar.js';

// Composition root: creates the scene editor services, wires them together
// and starts the VS Code message bridge.
/**
 * @param {import("../js/core/messages.js").SceneBridge} bridge
 */
export function startSceneEditor({ post, onMessage, getState, setState }) {
    const state = createEditorState();
    const nextId = createDomIdGenerator();
    const { L, template } = createTranslator((key) =>
        Object.hasOwn(state.labels, key) ? state.labels[key] || undefined : undefined,
    );
    /** @type {import('../types.js').Status} */
    const status = (text, kind = '') => setStatus(text || '', kind);
    const model = createSceneModel({ state, L });
    const fields = createFieldRenderer({ state, L, nextId, num: optionalNumber, model });
    const dialogs = createDialogs();

    /** @type {import('./types.js').SceneHistory} */
    let history;
    /** @type {import('./types.js').SceneView} */
    let view;
    /** @type {ReturnType<typeof import('./vscode/bridge.js').createSceneBridge>} */
    let bridge;

    const draftStore = createDraftStore({
        state,
        getState,
        setState,
        setDocument,
    });
    let stateDraftTimer = 0;
    const scheduleStateDraft = () => {
        if (stateDraftTimer) return;
        stateDraftTimer = setTimeout(() => {
            stateDraftTimer = 0;
            draftStore.persistDraft();
        }, 100);
    };
    for (const event of ['click', 'change', 'input', 'pointerup', 'wheel', 'keydown'])
        document.addEventListener(event, scheduleStateDraft, { passive: true });
    const nativePreview = createNativePreview({
        state,
        post,
        L,
        documentValue: () => documentOf(state),
        documentSnapshot: () => snapshotDocument(state),
        status,
        flushEdit: () => history.flushEdit(false),
        updateButtons: () => view.updateButtons(),
    });
    history = createHistory({
        state,
        model,
        nativePreview,
        persistDraft: draftStore.persistDraft,
        renderAll: () => view.renderAll(),
        renderEditViews: () => view.renderEditViews(),
        refreshDirty: () => view.refreshDirty(),
        status,
    });
    const threeView = createThreeView({
        state,
        L,
        model,
        status,
        select: (index, modifiers) => view.select(index, modifiers),
        pickPivot: (body, point) => operations.pickPivot(body, point),
        selectPlane: (plane) => {
            state.primitivePlane = plane;
            operations.render();
            view.updateButtons();
            threeView.sync3d();
        },
    });
    const listPanel = createListPanel({
        state,
        L,
        model,
        onSelect: (index, modifiers) => view.select(index, modifiers),
    });
    const booleanPanel = createBooleanOperation({
        state,
        L,
        model,
        history,
        status,
        renderAll: () => view.renderAll(),
    });
    const applyGroupTransform = createGroupTransform({ state, L, model, nativePreview, status });
    const formPanel = createFormPanel({
        state,
        L,
        model,
        fields,
        setTab,
        history,
        nextId,
        post,
        status,
        documentValue: () => documentOf(state),
        documentSnapshot: () => snapshotDocument(state),
    });
    view = createSceneView({
        L,
        status,
        state,
        model,
        listPanel,
        formPanel,
        history,
        threeView,
        renderOperation: () => {
            operations.render();
            booleanPanel.renderBooleanPanel();
        },
    });
    const commands = createSceneCommands({
        state,
        L,
        template,
        model,
        history,
        nativePreview,
        status,
        renderAll: () => view.renderAll(),
        updateButtons: () => view.updateButtons(),
    });
    const canvasPicking = createCanvasPicking({
        state,
        L,
        status,
        redraw: threeView.syncPicking,
    });
    const operations = createOperationPanel({
        state,
        L,
        model,
        fields,
        commands,
        booleanPanel,
        formPanel,
        applyGroupTransform,
        canvasPicking,
        view,
        status,
    });
    const actions = createSceneActions({
        state,
        post,
        L,
        history,
        dialogs,
        receiveRecipe: (data) => bridge.receiveRecipe(data),
        status,
        updateButtons: () => view.updateButtons(),
    });
    const jsonPanel = createJsonPanel({ L, status });
    const bindEvents = () =>
        bindSceneEvents({
            state,
            post,
            L,
            history,
            commands,
            view,
            booleanPanel,
            nativePreview,
            dialogs,
            threeView,
            actions,
            jsonPanel,
            persistDraft: draftStore.persistDraft,
            clearCanvasPicking: canvasPicking.clear,
        });
    bridge = createSceneBridge({
        state,
        post,
        onMessage,
        L,
        template,
        model,
        history,
        nativePreview,
        threeView,
        view,
        draftStore,
        applyLabels: () => localizeElements(L),
        initOperationPanel: operations.initOperationPanel,
        importModel: (source) => commands.addSceneItem({ source }),
        bindEvents,
        status,
    });
    renderSceneHeaderTools(L);
    bridge.start();
}
