// @ts-check
/** @import { Dialogs, SceneHistory, SceneState } from '../types.js' */
/** @import { Label, Status } from '../../types.js' */
/** @import { LoadedScene, SceneBridge } from '../../js/core/messages.js' */
import { errorMessage } from '../../js/core/errors.js';
import { documentSnapshot, documentValue } from '../document/scene-document.js';

// Webview file operations: validate/apply, save, open and reset the scene.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneBridge["post"]} deps.post
 * @param {Label} deps.L
 * @param {SceneHistory} deps.history
 * @param {Dialogs} deps.dialogs
 * @param {(data: LoadedScene) => void} deps.receiveRecipe
 * @param {Status} deps.status
 * @param {() => void} deps.updateButtons
 */
export function createSceneActions({ state, post, L, history, dialogs, receiveRecipe, status, updateButtons }) {
    const busy = () => state.loading || state.applyRequest || state.nativePreviewRequest || state.fileRequest;

    /**
     * @param {import('../types.js').FileOperation} type
     * @param {{ document?: import('../types.js').SceneDocument, base?: string }} [fields]
     */
    function requestFile(type, fields = {}) {
        if (busy()) return;
        const refreshAfter = Boolean(state.editSnapshot);
        history.flushEdit(false);
        const id = ++state.requestId;
        state.fileRequest = { type, id, refreshAfter, snapshot: documentSnapshot(state), base: state.recipeBase };
        updateButtons();
        try {
            if (type === 'save') post({ type, id, ...fields });
            else post({ type, id });
        } catch (error) {
            state.fileRequest = null;
            updateButtons();
            status(errorMessage(error), 'error');
        }
    }

    function apply() {
        if (busy()) return;
        history.flushEdit(false);
        const id = ++state.requestId;
        state.applyRequest = { id, snapshot: documentSnapshot(state), base: state.recipeBase };
        updateButtons();
        status(L('Applying…'));
        try {
            post({ type: 'apply', id, document: documentValue(state), base: state.recipeBase });
        } catch (error) {
            state.applyRequest = null;
            updateButtons();
            status(errorMessage(error), 'error');
        }
    }

    function save() {
        if (state.inspecting) {
            post({ type: 'save' });
            return;
        }
        if (busy()) return;
        requestFile('save', { document: documentValue(state), base: state.recipeBase });
    }

    function openRecipe() {
        if (busy()) return;
        const open = () => requestFile('open');
        if (state.dirty) dialogs.confirmDialog(L('Discard unsaved changes?'), open);
        else open();
    }

    function newScene() {
        if (busy()) return;
        const reset = () => {
            receiveRecipe({ kind: 'scene', document: { version: 1, objects: [] } });
            status('');
        };
        if (state.dirty) dialogs.confirmDialog(L('Discard unsaved changes?'), reset);
        else reset();
    }

    return { apply, newScene, openRecipe, save, importModel: () => requestFile('import-model') };
}
