// Scene document shape: unknown fields stay in documentFields so opening and
// saving an existing recipe never drops data.
/**
 * @param {import("../types.js").SceneState} state
 * @returns {import("../types.js").SceneDocument}
 */
export function documentValue(state: import('../types.js').SceneState): import('../types.js').SceneDocument {
    return {
        ...state.documentFields,
        objects: state.objects,
        ...(state.actionsPresent || state.actions.length ? { actions: state.actions } : {}),
    };
}

/**
 * @param {import("../types.js").SceneState} state
 * @param {import("../types.js").SceneDocument} document
 */
export function setDocument(state: import('../types.js').SceneState, document: import('../types.js').SceneDocument) {
    const { objects, actions, ...fields } = document;
    state.documentFields = fields;
    state.objects = Array.isArray(objects) ? objects : [];
    state.actions = Array.isArray(actions) ? actions : [];
    state.actionsPresent = Array.isArray(actions);
    if (!state.actionsPresent && Object.hasOwn(document, 'actions')) state.documentFields.actions = actions;
    state.sceneList = 'objects';
}

/**
 * @param {import("../types.js").SceneState} state
 * @param {string} key
 * @param {unknown} value
 * @param {(mutate: () => void) => void} edit
 */
export function setActionField(
    state: import('../types.js').SceneState,
    key: string,
    value: unknown,
    edit: (mutate: () => void) => void,
) {
    const action = state.actions[state.selected];
    if (!action) return;
    edit(() => {
        if (value === undefined) delete action[key];
        else action[key] = value;
    });
}

/**
 * @param {import("../types.js").SceneState} state
 * @param {string} key
 * @param {unknown} value
 * @param {(mutate: () => void) => void} edit
 */
export function setObjectField(
    state: import('../types.js').SceneState,
    key: string,
    value: unknown,
    edit: (mutate: () => void) => void,
) {
    const object = state.objects[state.selected];
    if (!object) return;
    edit(() => {
        if (value === undefined) delete object[key];
        else object[key] = value;
    });
}

/**
 * @param {import("../types.js").SceneState} state
 */
export function serialize(state: import('../types.js').SceneState) {
    return JSON.stringify({
        actions: state.actions,
        objects: state.objects,
        actionsPresent: state.actionsPresent,
    });
}

/**
 * @param {import("../types.js").SceneState} state
 */
export function documentSnapshot(state: import('../types.js').SceneState) {
    return JSON.stringify(documentValue(state));
}

/** @param {import('../types.js').SceneAction | undefined} action */
export function isArraySource(action: import('../types.js').SceneAction | undefined) {
    return Boolean(action && ['hole', 'fillet', 'chamfer', 'boolean'].includes(action.op));
}

export {
    bodyReferences,
    renameBody,
    dependentItems,
    deletionBreaksReferences,
    forwardReferences,
    changesHistoryIndices,
} from './scene-references.js';
