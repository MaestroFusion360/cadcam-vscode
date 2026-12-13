// Native MiniCAD preview bookkeeping shared by history and the bridge.
export function createNativePreview({
    state,
    post,
    L,
    documentValue,
    documentSnapshot,
    status,
    flushEdit,
    updateButtons,
}) {
    function clearSceneResult() {
        state.nativePreview = null;
        state.topologyReport = null;
    }

    function cacheNativePreview(preview) {
        return {
            ...preview,
            scene: {
                objects: state.objects.map((object) => JSON.stringify(object)),
                actions: state.actions.map((action) => JSON.stringify(action)),
            },
        };
    }

    function compatiblePreview(preview) {
        const scene = preview?.scene;
        if (
            !scene ||
            state.objects.length < scene.objects.length ||
            state.actions.length < scene.actions.length ||
            !scene.objects.every((object, index) => object === JSON.stringify(state.objects[index])) ||
            !scene.actions.every((action, index) => action === JSON.stringify(state.actions[index])) ||
            !state.actions.slice(scene.actions.length).every((action) => action?.op === 'group_transform')
        )
            return null;
        return preview;
    }

    function requestNativePreview({ action, history } = {}) {
        if (state.nativePreviewRequest || state.applyRequest || !state.objects.length) return;
        flushEdit();
        const id = ++state.requestId;
        const snapshot = documentSnapshot();
        const document = documentValue();
        state.nativePreviewRequest = { id, snapshot, base: state.recipeBase, action, history };
        updateButtons();
        status(L('Building MiniCAD preview…'));
        post({
            type: 'native-preview',
            id,
            base: state.recipeBase,
            document: action ? { ...document, actions: [...state.actions, action] } : document,
        });
    }

    return { cacheNativePreview, clearSceneResult, compatiblePreview, requestNativePreview };
}
