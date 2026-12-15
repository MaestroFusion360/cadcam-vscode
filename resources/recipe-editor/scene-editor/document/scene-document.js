// @ts-check
// Scene document shape: unknown fields stay in documentFields so opening and
// saving an existing recipe never drops data.
/**
 * @param {import("../types.js").SceneState} state
 * @returns {import("../types.js").SceneDocument}
 */
export function documentValue(state) {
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
export function setDocument(state, document) {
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
export function setActionField(state, key, value, edit) {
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
export function setObjectField(state, key, value, edit) {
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
export function serialize(state) {
    return JSON.stringify({
        actions: state.actions,
        objects: state.objects,
        actionsPresent: state.actionsPresent,
    });
}

/**
 * @param {import("../types.js").SceneState} state
 */
export function documentSnapshot(state) {
    return JSON.stringify(documentValue(state));
}

/** @param {import('../types.js').SceneAction | undefined} action */
export function isArraySource(action) {
    return Boolean(action && ['hole', 'fillet', 'chamfer', 'boolean'].includes(action.op));
}

// Only explicit body references are rewritten. MiniCAD-generated assembly/array
// names are not inferred from strings.
const nameOf = (value) => (typeof value === 'string' ? value.trim() : '');

export function bodyReferences(item, isAction) {
    const slots = [];
    if (!item || typeof item !== 'object') return slots;
    const add = (owner, key) => {
        if (nameOf(owner?.[key])) slots.push({ owner, key });
    };
    if (isAction) {
        add(item, 'object');
        add(item, 'tool');
        if (item.op === 'group_transform' && Array.isArray(item.selection))
            item.selection.forEach((_, index) => add(item.selection, index));
        if (item.op === 'measure') {
            add(item.first, 'object');
            add(item.second, 'object');
        }
    } else if (item.boolean) {
        add(item, 'base');
        add(item, 'tool');
    }
    return slots;
}

export function renameBody(state, object, value) {
    const next = nameOf(value);
    const previous = nameOf(object.name);
    const producers = [...state.objects, ...state.actions.filter((action) => ['copy', 'create'].includes(action?.op))];
    if (!next || producers.some((item) => item !== object && nameOf(item?.name) === next)) return false;
    if (next === previous) {
        object.name = next;
        return true;
    }
    const slots = [
        ...state.objects.flatMap((item) => bodyReferences(item, false)),
        ...state.actions.flatMap((item) => bodyReferences(item, true)),
    ].filter(({ owner, key }) => nameOf(owner[key]) === previous);
    if (slots.length && producers.some((item) => item !== object && nameOf(item?.name) === previous)) return false;
    // Generated assembly names cannot be safely rewritten by guessing prefixes.
    if (object.assembly && next !== previous && state.actions.length) return false;
    object.name = next;
    for (const { owner, key } of slots) owner[key] = next;
    return true;
}

export function dependentItems(state, indices, isBodyList) {
    const removed = new Set(indices);
    const names = new Set(
        (isBodyList ? state.objects : state.actions)
            .filter((item, index) => removed.has(index) && (isBodyList || ['copy', 'create'].includes(item?.op)))
            .map((item) => nameOf(item?.name))
            .filter(Boolean),
    );
    const depends = (item, action) =>
        bodyReferences(item, action).some(({ owner, key }) => names.has(nameOf(owner[key])));
    return [
        ...state.objects.flatMap((item, index) =>
            !(isBodyList && removed.has(index)) && depends(item, false)
                ? [{ kind: 'body', index, name: nameOf(item.name) }]
                : [],
        ),
        ...state.actions.flatMap((item, index) =>
            !(!isBodyList && removed.has(index)) && depends(item, true)
                ? [{ kind: 'action', index, name: item.op }]
                : [],
        ),
    ];
}

export function deletionBreaksReferences(state, indices, isBodyList) {
    return dependentItems(state, indices, isBodyList).length > 0;
}

// Check explicit producers only; unknown native-generated names are left to MiniCAD.
export function forwardReferences(objects, actions) {
    const producers = new Set(
        [...objects, ...actions.filter((action) => ['copy', 'create'].includes(action?.op))]
            .map((item) => nameOf(item?.name))
            .filter(Boolean),
    );
    const available = new Set();
    const errors = [];
    const inspect = (item, isAction) => {
        for (const { owner, key } of bodyReferences(item, isAction)) {
            const name = nameOf(owner[key]);
            if (producers.has(name) && !available.has(name)) errors.push(`${item?.name ?? item?.op}: ${name}`);
        }
        if (!isAction || ['copy', 'create'].includes(item?.op)) available.add(nameOf(item?.name));
    };
    objects.forEach((item) => inspect(item, false));
    actions.forEach((item) => inspect(item, true));
    return errors;
}

// Native history references use execution indices, not stable editor IDs.
export function changesHistoryIndices(actions, firstChanged, removed = []) {
    const deleted = new Set(removed);
    return actions.some(
        (action, index) =>
            !deleted.has(index) &&
            ((index >= firstChanged && action?.op === 'resolve') ||
                (Number.isInteger(action?.source_action) && action.source_action >= firstChanged)),
    );
}
