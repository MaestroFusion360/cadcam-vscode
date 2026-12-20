// @ts-check

/** @typedef {import('../types.js').SceneState} SceneState */

/**
 * @returns {SceneState}
 */
export function createEditorState() {
    return {
        labels: {},
        primitives: [],
        sceneActions: [],
        topologySelectors: {},
        transform: undefined,
        sceneList: 'objects',
        documentFields: { version: 1 },
        inspecting: false,
        inspectionReport: null,
        booleanEdit: null,
        recipeBase: '',
        actionsPresent: false,
        actions: [],
        objects: [],
        selected: -1,
        selection: new Set(),
        clipboard: null,
        tab: 'params',
        history: [],
        future: [],
        dirty: false,
        savedSnapshot: null,
        applyRequest: null,
        fileRequest: null,
        topologyRequest: null,
        topologyReport: null,
        canvasPick: null,
        showProperties: false,
        threeUri: '',
        cubeUri: '',
        view3d: null,
        threeLoading: false,
        editSnapshot: null,
        editTimer: 0,
        nativePreview: null,
        nativePreviewRequest: null,
        requestId: 0,
        loading: true,
        operation: 'primitives',
        primitivePlane: '',
        showPrimitivePlanes: false,
        pendingCamera: undefined,
    };
}

export function createDomIdGenerator() {
    let uid = 0;
    return (/** @type {string} */ prefix) => `f-${prefix}-${(uid += 1)}`;
}
