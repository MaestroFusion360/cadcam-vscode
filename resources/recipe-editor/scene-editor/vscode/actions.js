import { documentSnapshot, documentValue } from '../document/scene-document.js';

// Webview file operations: validate/apply, save, open and reset the scene.
export function createSceneActions({ state, post, L, history, dialogs, receiveRecipe, status, updateButtons }) {
    function apply() {
        if (state.loading || state.applyRequest || state.nativePreviewRequest) return;
        history.flushEdit();
        const id = ++state.requestId;
        state.applyRequest = { id, snapshot: documentSnapshot(state), base: state.recipeBase };
        updateButtons();
        status(L('Applying…'));
        post({ type: 'apply', id, document: documentValue(state), base: state.recipeBase });
    }

    function save() {
        if (state.inspecting) {
            post({ type: 'save' });
            return;
        }
        history.flushEdit();
        post({ type: 'save', document: documentValue(state), base: state.recipeBase });
    }

    function openRecipe() {
        if (state.applyRequest || state.nativePreviewRequest) return;
        const open = () => post({ type: 'open' });
        if (state.dirty) dialogs.confirmDialog(L('Discard unsaved changes?'), open);
        else open();
    }

    function newScene() {
        if (state.applyRequest || state.nativePreviewRequest) return;
        const reset = () => {
            receiveRecipe({ kind: 'scene', document: { version: 1, objects: [] } });
            status('');
        };
        if (state.dirty) dialogs.confirmDialog(L('Discard unsaved changes?'), reset);
        else reset();
    }

    return { apply, newScene, openRecipe, save };
}
