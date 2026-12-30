import { createDraftView } from '../../shared/core/draft-view.js';
import type { SceneState } from '../types.js';
import type { SceneBridge } from '../../shared/core/messages.js';
import { documentValue } from '../document/scene-document.js';

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
/** @param {unknown} value @returns {value is number} */
const isSafeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
/** @param {unknown} value @returns {value is number[]} */
const isNumberList = (value: unknown): value is number[] => Array.isArray(value) && value.every(isSafeInteger);
/** @param {unknown} value @returns {value is string[]} */
const isStringList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every((item) => typeof item === 'string');
/** @param {unknown} value @returns {value is number[]} */
const isPoint3 = (value: unknown): value is number[] =>
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item));
/** @param {unknown} value */
const isCamera = (value: unknown) =>
    isRecord(value) &&
    isPoint3(value.position) &&
    isPoint3(value.target) &&
    typeof value.zoom === 'number' &&
    Number.isFinite(value.zoom) &&
    value.zoom > 0 &&
    typeof value.halfSpan === 'number' &&
    Number.isFinite(value.halfSpan) &&
    value.halfSpan > 0;

// Persists the unsaved scene so a webview reload can resume the draft.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneBridge["getState"]} deps.getState
 * @param {SceneBridge["setState"]} deps.setState
 * @param {typeof import("../document/scene-document.js").setDocument} deps.setDocument
 */
export function createDraftStore({
    state,
    getState,
    setState,
    setDocument,
}: {
    state: SceneState;
    getState: SceneBridge['getState'];
    setState: SceneBridge['setState'];
    setDocument: typeof import('../document/scene-document.js').setDocument;
}) {
    const views = createDraftView();
    const getStoredState = () => views.read(getState());
    let changed = false;
    /** @type {number | undefined} */
    let timer: number | undefined;
    function scheduleView() {
        timer ??= setTimeout(() => persistDraft(false), 1000);
    }
    function scheduleDocument() {
        changed = true;
        scheduleView();
    }
    function persistDraft(includeHistory = true) {
        clearTimeout(timer);
        timer = undefined;
        if (state.loading) return;
        try {
            const view = state.view3d;
            /** @type {Partial<import('../types.js').SceneDraft>} */
            const settings: Partial<import('../types.js').SceneDraft> = {
                selection: [...state.selection],
                selected: state.selected,
                sceneList: state.sceneList,
                operation: state.operation,
                tab: state.tab,
                showProperties: state.showProperties,
                primitivePlane: state.primitivePlane,
                showPrimitivePlanes: state.showPrimitivePlanes,
                ...(view && {
                    camera: {
                        position: [view.camera.position.x, view.camera.position.y, view.camera.position.z],
                        target: [view.controls.target.x, view.controls.target.y, view.controls.target.z],
                        zoom: view.camera.zoom,
                        halfSpan: view.halfSpan,
                    },
                }),
            };
            if (!includeHistory && !changed) return views.save(settings);
            const saved = setState({
                version: 1,
                mode: 'scene',
                source: '',
                viewKey: views.key,
                document: documentValue(state),
                recipeBase: state.recipeBase,
                savedSnapshot: state.savedSnapshot,
                ...settings,
                ...(includeHistory && { history: [...state.history], future: [...state.future] }),
            });
            changed = false;
            views.clear();
            if (includeHistory) views.checkpoint(saved);
        } catch {
            // Draft persistence is best effort.
        }
    }

    function restoreDraft() {
        let saved;
        try {
            saved = views.restore(getState());
        } catch {
            return false;
        }
        if (saved?.version !== 1 || saved.mode !== 'scene' || saved.source !== '') return false;
        if (saved.document?.version !== 1 || !Array.isArray(saved.document.objects)) return false;
        setDocument(state, saved.document);
        views.resume(saved.viewKey);
        if (!saved.viewKey) scheduleDocument();
        if (typeof saved.recipeBase === 'string') state.recipeBase = saved.recipeBase;
        if (typeof saved.savedSnapshot === 'string') state.savedSnapshot = saved.savedSnapshot;
        if (saved.sceneList === 'objects' || saved.sceneList === 'actions') state.sceneList = saved.sceneList;
        if (isSafeInteger(saved.selected)) state.selected = saved.selected;
        if (isNumberList(saved.selection)) state.selection = new Set(saved.selection);
        const operations = new Set([
            'primitives',
            'pivot',
            'position',
            'transform',
            'boolean',
            'feature',
            'circular_array',
            'rectangular_array',
            'section',
            'hole',
            'measure',
            ...state.sceneActions.map((sceneAction) => sceneAction.op),
        ]);
        if (typeof saved.operation === 'string' && operations.has(saved.operation)) state.operation = saved.operation;
        if (saved.tab === 'params' || saved.tab === 'json') state.tab = saved.tab;
        if (typeof saved.showProperties === 'boolean') state.showProperties = saved.showProperties;
        if (typeof saved.primitivePlane === 'string') state.primitivePlane = saved.primitivePlane;
        if (typeof saved.showPrimitivePlanes === 'boolean') state.showPrimitivePlanes = saved.showPrimitivePlanes;
        if (isStringList(saved.history)) state.history = saved.history.slice(-100);
        if (isStringList(saved.future)) state.future = saved.future.slice(-100);
        if (isCamera(saved.camera)) state.pendingCamera = saved.camera;
        return true;
    }

    return { getStoredState, scheduleView, scheduleDocument, persistDraft, restoreDraft };
}
