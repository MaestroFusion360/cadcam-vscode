import type { NativePreviewController, SceneModel, SceneState } from '../types.js';
import type { Status } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { serialize } from './scene-document.js';

const HISTORY_LIMIT = 100;
const EDIT_FLUSH_DELAY = 600;

// Undo/redo and the two mutation paths used by the scene editor:
// `commit` records an atomic history entry, `edit` batches continuous field
// input and flushes it after a short idle period.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneModel} deps.model
 * @param {NativePreviewController} deps.nativePreview
 * @param {() => void} deps.persistDraft
 * @param {() => void} deps.renderAll
 * @param {() => void} deps.renderEditViews
 * @param {() => void} deps.refreshDirty
 * @param {Status} deps.status
 */
export function createHistory({
    state,
    model,
    nativePreview,
    persistDraft,
    renderAll,
    renderEditViews,
    refreshDirty,
    status,
}: {
    state: SceneState;
    model: SceneModel;
    nativePreview: NativePreviewController;
    persistDraft: () => void;
    renderAll: () => void;
    renderEditViews: () => void;
    refreshDirty: () => void;
    status: Status;
}) {
    const locked = () => Boolean(state.nativePreviewRequest || state.applyRequest || state.fileRequest);
    function updateHistory() {
        const busy = locked();
        element('undo').disabled = busy || (!state.editSnapshot && !state.history.length);
        element('redo').disabled = busy || Boolean(state.editSnapshot) || !state.future.length;
    }

    /**
     * @param {string | null} previous
     */
    function pushHistory(previous: string | null) {
        if (!previous || previous === serialize(state)) return;
        state.history.push(previous);
        if (state.history.length > HISTORY_LIMIT) state.history.shift();
        state.future.length = 0;
    }

    function flushEdit(refreshNative = true) {
        if (state.editTimer) {
            clearTimeout(state.editTimer);
            state.editTimer = 0;
        }
        if (state.editSnapshot) {
            pushHistory(state.editSnapshot);
            state.editSnapshot = null;
            updateHistory();
            persistDraft();
            if (refreshNative) nativePreview.refreshIfNeeded();
        }
    }

    /**
     * @param {string[]} from
     * @param {string[]} to
     */
    function restoreHistory(from: string[], to: string[]) {
        if (locked()) return;
        const pending = Boolean(state.editSnapshot);
        flushEdit(false);
        const entry = from.pop();
        if (!entry) {
            if (pending) nativePreview.refreshIfNeeded();
            return;
        }
        to.push(serialize(state));
        const previousPreview = state.nativePreview;
        Object.assign(state, JSON.parse(entry));
        nativePreview.clearSceneResult();
        state.nativePreview = nativePreview.compatiblePreview(previousPreview);
        model.setSelection(state.selected, model.selectedIndices());
        refreshDirty();
        persistDraft();
        renderAll();
        nativePreview.refreshIfNeeded();
        if (!nativePreview.needsNativePreview()) status('');
    }

    /**
     * @param {() => void} mutate
     * @param {number} selected
     * @param {import("../types.js").NativePreview | null} [preview]
     * @param {number[]} [selection]
     */
    function commit(
        mutate: () => void,
        selected: number,
        preview: import('../types.js').NativePreview | null = null,
        selection?: number[],
    ) {
        flushEdit(false);
        const previous = serialize(state);
        const previousPreview = state.nativePreview;
        mutate();
        nativePreview.clearSceneResult();
        state.nativePreview = preview
            ? nativePreview.cacheNativePreview(preview)
            : nativePreview.compatiblePreview(previousPreview);
        pushHistory(previous);
        model.setSelection(selected, selection);
        refreshDirty();
        persistDraft();
        renderAll();
        nativePreview.refreshIfNeeded();
    }

    /**
     * @param {() => void} mutate
     */
    function edit(mutate: () => void) {
        if (!state.editSnapshot) state.editSnapshot = serialize(state);
        const previousPreview = state.nativePreview;
        mutate();
        nativePreview.clearSceneResult();
        state.nativePreview = nativePreview.compatiblePreview(previousPreview);
        refreshDirty();
        renderEditViews();
        clearTimeout(state.editTimer);
        state.editTimer = setTimeout(flushEdit, EDIT_FLUSH_DELAY);
    }

    const undo = () => restoreHistory(state.history, state.future);
    const redo = () => restoreHistory(state.future, state.history);

    return { commit, edit, flushEdit, redo, undo, updateHistory };
}
