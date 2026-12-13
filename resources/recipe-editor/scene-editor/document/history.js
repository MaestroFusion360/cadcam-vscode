import { element } from '../../js/core/dom.js';
import { serialize } from './scene-document.js';

const HISTORY_LIMIT = 100;
const EDIT_FLUSH_DELAY = 600;

// Undo/redo and the two mutation paths used by the scene editor:
// `commit` records an atomic history entry, `edit` batches continuous field
// input and flushes it after a short idle period.
export function createHistory({
    state,
    model,
    nativePreview,
    persistDraft,
    renderAll,
    renderEditViews,
    refreshDirty,
    status,
}) {
    function updateHistory() {
        const busy = Boolean(state.nativePreviewRequest || state.applyRequest);
        element('undo').disabled = busy || !state.history.length;
        element('redo').disabled = busy || !state.future.length;
    }

    function pushHistory(previous, refreshNative = false) {
        if (!previous || previous === serialize(state)) return;
        state.history.push({ snapshot: previous, refreshNative });
        if (state.history.length > HISTORY_LIMIT) state.history.shift();
        state.future.length = 0;
        updateHistory();
    }

    function flushEdit() {
        if (state.editTimer) {
            clearTimeout(state.editTimer);
            state.editTimer = 0;
        }
        if (state.editSnapshot) {
            pushHistory(state.editSnapshot);
            state.editSnapshot = null;
        }
    }

    function restoreHistory(from, to) {
        if (state.nativePreviewRequest || state.applyRequest) return;
        flushEdit();
        const entry = from.pop();
        if (!entry) return;
        to.push({ snapshot: serialize(state), refreshNative: entry.refreshNative });
        const previousPreview = state.nativePreview;
        Object.assign(state, JSON.parse(entry.snapshot));
        nativePreview.clearSceneResult();
        state.nativePreview = nativePreview.compatiblePreview(previousPreview);
        model.setSelection(state.selected, model.selectedIndices());
        refreshDirty();
        persistDraft();
        renderAll();
        if (entry.refreshNative) {
            if (
                state.actions.some((action) => action?.op !== 'group_transform') ||
                state.objects.some((body) => body?.source || body?.boolean)
            )
                nativePreview.requestNativePreview({ history: true });
            else status('');
        }
    }

    function commit(mutate, selected, preview = null, selection) {
        flushEdit();
        const previous = serialize(state);
        const previousPreview = state.nativePreview;
        mutate();
        nativePreview.clearSceneResult();
        state.nativePreview = preview
            ? nativePreview.cacheNativePreview(preview)
            : nativePreview.compatiblePreview(previousPreview);
        pushHistory(previous, Boolean(preview));
        model.setSelection(selected, selection);
        refreshDirty();
        persistDraft();
        renderAll();
    }

    function edit(mutate) {
        if (!state.editSnapshot) state.editSnapshot = serialize(state);
        const previousPreview = state.nativePreview;
        mutate();
        nativePreview.clearSceneResult();
        state.nativePreview = nativePreview.compatiblePreview(previousPreview);
        refreshDirty();
        renderEditViews();
        clearTimeout(state.editTimer);
        state.editTimer = setTimeout(() => {
            flushEdit();
            persistDraft();
        }, EDIT_FLUSH_DELAY);
    }

    const undo = () => restoreHistory(state.history, state.future);
    const redo = () => restoreHistory(state.future, state.history);

    return { commit, edit, flushEdit, redo, undo, updateHistory };
}
