// @ts-check
/** @import { SceneState } from '../types.js' */
/** @import { SceneBridge } from '../../js/core/messages.js' */
import { documentValue } from '../document/scene-document.js';

// Persists the unsaved scene so a webview reload can resume the draft.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneBridge["getState"]} deps.getState
 * @param {SceneBridge["setState"]} deps.setState
 * @param {typeof import("../document/scene-document.js").setDocument} deps.setDocument
 */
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
