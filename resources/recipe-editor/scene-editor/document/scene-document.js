// Scene document shape: unknown fields stay in documentFields so opening and
// saving an existing recipe never drops data.
export function documentValue(state) {
    return {
        ...state.documentFields,
        objects: state.objects,
        ...(state.actionsPresent || state.actions.length ? { actions: state.actions } : {}),
    };
}

export function setDocument(state, document) {
    const { objects, actions, ...fields } = document;
    state.documentFields = fields;
    state.objects = Array.isArray(objects) ? objects : [];
    state.actions = Array.isArray(actions) ? actions : [];
    state.actionsPresent = Array.isArray(actions);
    if (!state.actionsPresent && Object.hasOwn(document, 'actions')) state.documentFields.actions = actions;
    state.sceneList = 'objects';
}

export function setActionField(state, key, value, edit) {
    const action = state.actions[state.selected];
    if (!action) return;
    edit(() => {
        if (value === undefined) delete action[key];
        else action[key] = value;
    });
}

export function setObjectField(state, key, value, edit) {
    const object = state.objects[state.selected];
    if (!object) return;
    edit(() => {
        if (value === undefined) delete object[key];
        else object[key] = value;
    });
}

export function serialize(state) {
    return JSON.stringify({
        actions: state.actions,
        objects: state.objects,
        actionsPresent: state.actionsPresent,
    });
}

export function documentSnapshot(state) {
    return JSON.stringify(documentValue(state));
}
