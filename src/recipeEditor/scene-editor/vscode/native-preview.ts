import type { SceneAction, SceneDocument, SceneState } from '../types.js';
import type { Label, Status } from '../../types.js';
import type { SceneBridge } from '../../shared/core/messages.js';
import { errorMessage } from '../../shared/core/errors.js';
import { clone } from '../../shared/core/math.js';
// Native MiniCAD preview bookkeeping shared by history and the bridge.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneBridge["post"]} deps.post
 * @param {Label} deps.L
 * @param {() => SceneDocument} deps.documentValue
 * @param {() => string} deps.documentSnapshot
 * @param {Status} deps.status
 * @param {(refreshNative?: boolean) => void} deps.flushEdit
 * @param {() => void} deps.updateButtons
 */
export function createNativePreview({
    state,
    post,
    L,
    documentValue,
    documentSnapshot,
    status,
    flushEdit,
    updateButtons,
}: {
    state: SceneState;
    post: SceneBridge['post'];
    L: Label;
    documentValue: () => SceneDocument;
    documentSnapshot: () => string;
    status: Status;
    flushEdit: (refreshNative?: boolean) => void;
    updateButtons: () => void;
}) {
    // Display cuts belong to the current preview, never to the recipe or undo stack.
    const sections = new Map<string, SceneAction>();
    function displaySection(action: SceneAction, preview: import('../types.js').NativePreview) {
        if (action.op !== 'section' && action.op !== 'clear_section') return false;
        if (action.object) {
            if (action.op === 'section') sections.set(action.object, action);
            else sections.delete(action.object);
        }
        state.nativePreview = cacheNativePreview(preview);
        return true;
    }

    function clearSceneResult() {
        sections.clear();
        state.nativePreview = null;
        state.topologyReport = null;
    }

    /**
     * @param {import("../types.js").NativePreview} preview
     */
    function cacheNativePreview(preview: import('../types.js').NativePreview) {
        return {
            ...preview,
            scene: {
                objects: state.objects.map((object) => JSON.stringify(object)),
                actions: state.actions.map((action) => JSON.stringify(action)),
            },
        };
    }

    /**
     * @param {import("../types.js").NativePreview | null} preview
     */
    function compatiblePreview(preview: import('../types.js').NativePreview | null) {
        const scene = preview?.scene;
        if (
            !scene ||
            state.objects.length !== scene.objects.length ||
            state.actions.length !== scene.actions.length ||
            !scene.objects.every((object, index) => object === JSON.stringify(state.objects[index])) ||
            !scene.actions.every((action, index) => action === JSON.stringify(state.actions[index]))
        )
            return null;
        return preview;
    }

    /**
     * @param {import("../types.js").PreviewRequestOptions} [options]
     */
    function requestNativePreview({
        action,
        history,
        selection,
        worldPivot,
    }: import('../types.js').PreviewRequestOptions = {}) {
        if (state.nativePreviewRequest || state.applyRequest || state.fileRequest || !state.objects.length) return;
        flushEdit(false);
        const id = ++state.requestId;
        const snapshot = documentSnapshot();
        const document = documentValue();
        const candidate = action && clone(action);
        const otherSections =
            candidate?.op === 'section' || candidate?.op === 'clear_section'
                ? [...sections.values()].filter((section) => section.object !== candidate.object)
                : [];
        state.nativePreviewRequest = {
            id,
            snapshot,
            base: state.recipeBase,
            action: candidate,
            history,
            selection,
            worldPivot,
        };
        updateButtons();
        status(L('Building MiniCAD preview…'));
        try {
            post({
                type: 'native-preview',
                id,
                base: state.recipeBase,
                document: candidate
                    ? { ...document, actions: [...state.actions, ...otherSections, candidate] }
                    : document,
                ...(selection && { selection }),
                ...(worldPivot && { worldPivot }),
            });
        } catch (error) {
            state.nativePreviewRequest = null;
            updateButtons();
            status(errorMessage(error), 'error');
        }
    }

    function needsNativePreview() {
        return state.actions.length > 0 || state.objects.some((body) => body?.source || body?.boolean);
    }

    function refreshIfNeeded() {
        if (!state.nativePreview && needsNativePreview()) requestNativePreview({ history: true });
    }

    return {
        cacheNativePreview,
        displaySection,
        clearSceneResult,
        compatiblePreview,
        requestNativePreview,
        needsNativePreview,
        refreshIfNeeded,
    };
}
