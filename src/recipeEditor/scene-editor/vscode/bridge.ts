import '../../../preview/webview/ui/operation-diagnostics.js';
import { showMeasurement } from '../ui/measurement.js';
import type {
    DraftStore,
    NativePreviewController,
    SceneHistory,
    SceneModel,
    SceneState,
    SceneView,
    ThreeView,
} from '../types.js';
import type { Label, Status, Template } from '../../types.js';
import type { SceneBridge } from '../../shared/core/messages.js';
import { element } from '../../shared/core/dom.js';
import { performDebugAction } from '../../shared/core/test-probe.js';
import { documentSnapshot, setDocument } from '../document/scene-document.js';

// Webview protocol: initial scene, recipe loads, native previews, topology
// requests, saves and apply validation.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneBridge["post"]} deps.post
 * @param {SceneBridge["onMessage"]} deps.onMessage
 * @param {Label} deps.L
 * @param {Template} deps.template
 * @param {SceneModel} deps.model
 * @param {SceneHistory} deps.history
 * @param {NativePreviewController} deps.nativePreview
 * @param {ThreeView} deps.threeView
 * @param {SceneView} deps.view
 * @param {DraftStore} deps.draftStore
 * @param {() => void} deps.applyLabels
 * @param {() => void} deps.initOperationPanel
 * @param {(source: string) => void} deps.importModel
 * @param {() => void} deps.bindEvents
 * @param {Status} deps.status
 */
export function createSceneBridge({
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
    applyLabels,
    initOperationPanel,
    importModel,
    bindEvents,
    status,
}: {
    state: SceneState;
    post: SceneBridge['post'];
    onMessage: SceneBridge['onMessage'];
    L: Label;
    template: Template;
    model: SceneModel;
    history: SceneHistory;
    nativePreview: NativePreviewController;
    threeView: ThreeView;
    view: SceneView;
    draftStore: DraftStore;
    applyLabels: () => void;
    initOperationPanel: () => void;
    importModel: (source: string) => void;
    bindEvents: () => void;
    status: Status;
}) {
    const loadingTimer = setTimeout(() => {
        element('loading').hidden = true;
        status(L('The editor did not receive the scene in time.'), 'error');
    }, 15000);
    let debug = false;

    /**
     * @param {Extract<import("../../shared/core/messages.js").SceneHostMessage, {type: "init"}>} data
     */
    function initScene(data: Extract<import('../../shared/core/messages.js').SceneHostMessage, { type: 'init' }>) {
        state.loading = false;
        state.inspecting = data.mode === 'inspect';
        debug = data.debug === true;
        state.labels = data.labels && typeof data.labels === 'object' ? data.labels : {};
        state.primitives = data.catalog?.primitives ?? [];
        state.sceneActions = data.catalog?.sceneActions ?? [];
        state.topologySelectors = data.catalog?.topologySelectors ?? {};
        state.transform = data.catalog?.transform;
        state.recipeBase = data.recipeBase ?? '';
        state.threeUri = typeof data.three === 'string' ? data.three : '';
        state.cubeUri = typeof data.cube === 'string' ? data.cube : '';

        document.documentElement.lang = data.locale || 'en';
        document.title = data.title;
        document.body.dataset.viewCube = L('View cube');
        applyLabels();
        element('mode-title').textContent = data.title;
        element('viewport3d').hidden = false;
        let restored = false;
        if (state.inspecting) {
            state.inspectionReport = data.report ?? null;
            element('json').value = JSON.stringify(data.report, null, 2);
            state.objects = Array.isArray(data.report?.objects) ? data.report.objects : [];
            model.setSelection(state.objects.length ? 0 : -1);
            for (const id of ['history-tools', 'apply', 'export-step']) element(id).hidden = true;
            element('inspection-source').textContent = data.source ?? '';
            element('inspection-source').hidden = false;
            element('save-report').hidden = data.live === true;
            element('cancel').textContent = L('Close');
        } else {
            initOperationPanel();
            for (const id of ['file-tools', 'selection-tools', 'solid-tools', 'transform-tools', 'boolean-tools'])
                element(id).hidden = false;
            restored = draftStore.restoreDraft();
            if (restored) model.setSelection(state.selected, [...state.selection]);
            else {
                state.savedSnapshot = documentSnapshot(state);
                draftStore.scheduleDocument();
            }
        }
        bindEvents();
        view.renderAll();
        view.refreshDirty();
        threeView.update3dNotice();
        if (restored) {
            status(L('Restored unsaved changes.'), 'ok');
            nativePreview.refreshIfNeeded();
        }
        const setup = threeView.setup3d();
        if (restored) {
            void setup.then(() => {
                const camera = state.pendingCamera;
                state.pendingCamera = undefined;
                if (camera) threeView.restoreCamera(camera);
            });
        }
        if (data.liveFrame !== undefined) void setup.then(() => rendered(data.liveFrame));
    }

    /**
     * @param {import("../../shared/core/messages.js").LoadedScene} data
     */
    function receiveRecipe(data: import('../../shared/core/messages.js').LoadedScene) {
        if (data.kind !== 'scene') return;
        history.flushEdit(false);
        state.applyRequest = null;
        state.nativePreviewRequest = null;
        state.topologyRequest = null;
        setDocument(state, data.document);
        state.booleanEdit = null;
        state.operation = 'primitives';
        state.showProperties = false;
        state.canvasPick = null;
        state.primitivePlane = '';
        state.showPrimitivePlanes = false;
        state.pendingCamera = undefined;
        if (data.base && data.base !== state.recipeBase) state.clipboard = null;
        state.recipeBase = data.base ?? state.recipeBase;
        model.setSelection(-1);
        nativePreview.clearSceneResult();
        state.history.length = 0;
        state.future.length = 0;
        state.savedSnapshot = documentSnapshot(state);
        state.tab = 'params';
        view.renderAll();
        view.refreshDirty();
        threeView.sync3d(true);
        draftStore.scheduleDocument();
        const errors = Array.isArray(data.errors) ? data.errors : [];
        if (state.fileRequest) state.fileRequest.refreshAfter = !errors.length;
        status(errors.length ? errors.join('\n') : L('Recipe loaded.'), errors.length ? 'error' : 'ok');
        if (!errors.length && (state.actions.length || state.objects.some((body) => body?.source || body?.boolean)))
            nativePreview.requestNativePreview();
    }

    /**
     * @param {import("../types.js").SceneRequest} request
     */
    function matchesDocument(request: import('../types.js').SceneRequest) {
        return request.snapshot === documentSnapshot(state) && request.base === state.recipeBase;
    }

    /** @param {number | undefined} id */
    const rendered = (id: number | undefined) => {
        if (id !== undefined)
            requestAnimationFrame(() => requestAnimationFrame(() => post({ type: 'live-rendered', id })));
    };

    /**
     * @param {Extract<import("../../shared/core/messages.js").SceneHostMessage, {type: "debug-request"}>} request
     */
    function debugRequest(
        request: Extract<import('../../shared/core/messages.js').SceneHostMessage, { type: 'debug-request' }>,
    ) {
        if (!debug) return;
        try {
            if (request.action !== 'snapshot') performDebugAction(request);
            const view = state.view3d;
            const draft = draftStore.getStoredState();
            post({
                type: 'debug-response',
                id: request.id,
                state: {
                    loading: state.loading,
                    inspecting: state.inspecting,
                    recipeBase: state.recipeBase,
                    objects: state.objects,
                    actions: state.actions,
                    selected: state.selected,
                    selection: [...state.selection],
                    sceneList: state.sceneList,
                    operation: state.operation,
                    primitivePlane: state.primitivePlane,
                    showPrimitivePlanes: state.showPrimitivePlanes,
                    tab: state.tab,
                    showProperties: state.showProperties,
                    history: [...state.history],
                    future: [...state.future],
                    dirty: state.dirty,
                    savedSnapshot: state.savedSnapshot,
                    draft: draft
                        ? {
                              version: draft.version,
                              mode: draft.mode,
                              source: draft.source,
                              selection: draft.selection,
                              selected: draft.selected,
                              operation: draft.operation,
                              tab: draft.tab,
                              history: draft.history?.length,
                              future: draft.future?.length,
                          }
                        : null,
                    camera: view
                        ? {
                              position: [view.camera.position.x, view.camera.position.y, view.camera.position.z],
                              target: [view.controls.target.x, view.controls.target.y, view.controls.target.z],
                              zoom: view.camera.zoom,
                              halfSpan: view.halfSpan,
                          }
                        : undefined,
                },
            });
        } catch (error) {
            post({
                type: 'debug-response',
                id: request.id,
                error: error instanceof Error ? error.message : String(error),
            });
        }
    }

    /**
     * @param {import("../../shared/core/messages.js").SceneHostMessage} data
     */
    function handleMessage(data: import('../../shared/core/messages.js').SceneHostMessage) {
        if (data.type === 'init') {
            if (!state.loading || (data.mode !== 'scene' && data.mode !== 'inspect')) return;
            clearTimeout(loadingTimer);
            element('loading').hidden = true;
            initScene(data);
            return;
        }
        if (state.loading) return;
        if (data.type === 'debug-request') {
            debugRequest(data);
            return;
        }
        switch (data.type) {
            case 'live-error':
                status(data.message, 'error');
                break;
            case 'inspection-preview':
                if (!state.inspecting) break;
                if (data.error) status(String(data.error), 'error');
                else {
                    const first = !state.nativePreview;
                    if (data.liveStep !== undefined && data.report) {
                        state.inspectionReport = data.report;
                        state.objects = data.report.objects ?? [];
                        element('json').value = JSON.stringify(data.report, null, 2);
                        model.setSelection(state.objects.length ? 0 : -1);
                        view.renderAll();
                        status(data.liveStep);
                    }
                    state.nativePreview = data;
                    threeView.sync3d(data.liveStep === undefined || first);
                    rendered(data.liveFrame);
                    if (!data.meshes?.length) status(L('No visible bodies in the scene.'));
                }
                break;
            case 'report-saved':
                if (state.inspecting) status(template('Saved JSON to {0}', data.path), 'ok');
                break;
            case 'native-preview': {
                const request = state.nativePreviewRequest;
                if (!request || request.id !== data.id) break;
                state.nativePreviewRequest = null;
                view.updateButtons();
                if (!matchesDocument(request)) {
                    status(
                        L(
                            request.action
                                ? 'The recipe changed during validation. Apply again.'
                                : 'The recipe changed; the preview was discarded.',
                        ),
                    );
                    nativePreview.refreshIfNeeded();
                } else if (data.error) {
                    status(String(data.error), 'error');
                } else if (request.action) {
                    const action = request.selection ? data.resolvedAction : request.action;
                    if (!action || action.op !== request.action.op) {
                        status(L('Click inside one face or along one edge.'), 'error');
                        break;
                    }
                    if (request.worldPivot) {
                        if (
                            !data.resolvedPoint ||
                            data.resolvedPoint.length !== 3 ||
                            !data.resolvedPoint.every(Number.isFinite)
                        ) {
                            status(L('Could not resolve the body coordinate system.'), 'error');
                            break;
                        }
                        action.point = data.resolvedPoint;
                    }
                    if (action.op === 'measure') {
                        if (!data.measurementResult) status(L('Measurement unavailable.'), 'error');
                        else {
                            showMeasurement(data.measurementResult, action, L);
                            status('');
                        }
                        break;
                    }
                    if (nativePreview.displaySection(action, data)) {
                        threeView.sync3d();
                        status('');
                        break;
                    }
                    const insertAt =
                        typeof data.insertAt === 'number' &&
                        Number.isSafeInteger(data.insertAt) &&
                        data.insertAt >= 0 &&
                        data.insertAt <= state.actions.length
                            ? data.insertAt
                            : undefined;
                    if (insertAt === undefined)
                        history.commit(() => state.actions.push(action), state.selected, data, model.selectedIndices());
                    else {
                        const bodyList = model.isBodyList();
                        history.commit(
                            () => state.actions.splice(insertAt, 0, action),
                            bodyList ? state.selected : insertAt,
                            data,
                            bodyList ? model.selectedIndices() : [insertAt],
                        );
                    }
                    status(
                        request.action.op === 'boolean'
                            ? template('Boolean applied: {0}', request.action.object)
                            : L('Operation added.'),
                        'ok',
                    );
                } else {
                    state.nativePreview = nativePreview.cacheNativePreview(data);
                    view.renderAll();
                    if (!request.history) threeView.sync3d(true);
                    status(request.history ? '' : L('Recipe loaded.'), request.history ? '' : 'ok');
                }
                break;
            }
            case 'topology': {
                const request = state.topologyRequest;
                if (!request || request.id !== data.id) break;
                state.topologyRequest = null;
                if (
                    !matchesDocument(request) ||
                    request.index !== state.selected ||
                    request.list !== state.sceneList ||
                    request.operation !== state.operation
                ) {
                    status(L('The recipe changed; the preview was discarded.'));
                } else if (data.error) {
                    status(data.error, 'error');
                } else {
                    state.topologyReport = data.report;
                    view.updateButtons();
                    element('native-report').open = true;
                    status('');
                }
                break;
            }
            case 'loaded':
                receiveRecipe(data);
                break;
            case 'model-imported':
                if (!state.inspecting && typeof data.source === 'string') importModel(data.source);
                break;
            case 'invalid':
            case 'error':
                status(String(data.message ?? ''), 'error');
                break;
            case 'apply-checked': {
                const request = state.applyRequest;
                if (!request || request.id !== data.id) break;
                if (!matchesDocument(request) || data.error) {
                    if (!data.error) post({ type: 'reject-apply', id: data.id });
                    state.applyRequest = null;
                    view.updateButtons();
                    status(
                        data.error ? String(data.error) : L('The recipe changed during validation. Apply again.'),
                        data.error ? 'error' : '',
                    );
                    if (!data.error) nativePreview.refreshIfNeeded();
                } else {
                    post({ type: 'confirm-apply', id: data.id });
                }
                break;
            }
            case 'file-finished': {
                if (!state.fileRequest || state.fileRequest.id !== data.id) break;
                const request = state.fileRequest;
                state.fileRequest = null;
                view.updateButtons();
                if (data.error) status(String(data.error), 'error');
                else {
                    if (data.exported) status(template('Saved STEP to {0}', data.exported), 'ok');
                    if (request.type !== 'open' || request.refreshAfter) nativePreview.refreshIfNeeded();
                }
                break;
            }
            case 'saved':
                if (data.id !== undefined && state.fileRequest?.id !== data.id) break;
                state.savedSnapshot = data.snapshot;
                view.refreshDirty();
                draftStore.scheduleDocument();
                status(template('Saved JSON to {0}', data.path), 'ok');
                break;
        }
    }

    return {
        receiveRecipe,
        start: () => onMessage(handleMessage),
    };
}
