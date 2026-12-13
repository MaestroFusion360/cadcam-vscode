import { documentValue } from '../document/scene-document.js';

// Persists the unsaved scene so a webview reload can resume the draft.
export function createDraftStore({ state, getState, setState, setDocument }) {
    function persistDraft() {
        if (state.loading) return;
        try {
            setState({
                version: 1,
                mode: 'scene',
                source: '',
                document: documentValue(state),
                recipeBase: state.recipeBase,
                savedSnapshot: state.savedSnapshot,
            });
        } catch {
            // Draft persistence is best effort.
        }
    }

    function restoreDraft() {
        let saved;
        try {
            saved = getState();
        } catch {
            return false;
        }
        if (saved?.version !== 1 || saved.mode !== 'scene' || saved.source !== '') return false;
        if (saved.document?.version !== 1 || !Array.isArray(saved.document.objects)) return false;
        setDocument(state, saved.document);
        if (typeof saved.recipeBase === 'string') state.recipeBase = saved.recipeBase;
        if (typeof saved.savedSnapshot === 'string') state.savedSnapshot = saved.savedSnapshot;
        return true;
    }

    return { persistDraft, restoreDraft };
}
