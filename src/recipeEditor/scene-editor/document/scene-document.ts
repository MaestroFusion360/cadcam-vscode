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

// Only explicit body references are rewritten. MiniCAD-generated assembly/array
// names are not inferred from strings.
type SceneItem = import('../types.js').SceneBody | import('../types.js').SceneAction;
type BodyReferenceSlot = { owner: Record<string, unknown>; key: string | number };

/** @param {unknown} value */
const nameOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

/**
 * @param {unknown} value
 * @returns {value is unknown[]}
 */
function isUnknownArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

/** @param {unknown} op */
function isCopyOrCreate(op: unknown) {
    return op === 'copy' || op === 'create';
}

/**
 * @param {SceneItem | null | undefined} item
 * @param {boolean} isAction
 * @returns {BodyReferenceSlot[]}
 */
export function bodyReferences(item: SceneItem | null | undefined, isAction: boolean): BodyReferenceSlot[] {
    /** @type {BodyReferenceSlot[]} */
    const slots: BodyReferenceSlot[] = [];
    if (!item || typeof item !== 'object') return slots;
    /**
     * @param {unknown} owner
     * @param {string | number} key
     */
    const add = (owner: unknown, key: string | number) => {
        if (!isRecord(owner) || !nameOf(owner[key])) return;
        slots.push({ owner, key });
    };
    if (isAction) {
        add(item, 'object');
        add(item, 'tool');
        const selection = item.selection;
        if (item.op === 'group_transform' && isUnknownArray(selection))
            selection.forEach((_, index) => add(selection, index));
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

/**
 * @param {import("../types.js").SceneState} state
 * @param {SceneItem} object
 * @param {unknown} value
 */
export function renameBody(state: import('../types.js').SceneState, object: SceneItem, value: unknown) {
    const next = nameOf(value);
    const previous = nameOf(object.name);
    const producers = [...state.objects, ...state.actions.filter((action) => isCopyOrCreate(action?.op))];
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

/**
 * @param {import("../types.js").SceneState} state
 * @param {number[]} indices
 * @param {boolean} isBodyList
 * @returns {{ kind: 'body' | 'action', index: number, name: string }[]}
 */
export function dependentItems(
    state: import('../types.js').SceneState,
    indices: number[],
    isBodyList: boolean,
): { kind: 'body' | 'action'; index: number; name: string }[] {
    const removed = new Set(indices);
    /** @type {SceneItem[]} */
    const items: SceneItem[] = isBodyList ? state.objects : state.actions;
    const names = new Set(
        items
            .filter((item, index) => removed.has(index) && (isBodyList || isCopyOrCreate(item?.op)))
            .map((item) => nameOf(item?.name))
            .filter(Boolean),
    );
    /**
     * @param {SceneItem} item
     * @param {boolean} action
     */
    const depends = (item: SceneItem, action: boolean) =>
        bodyReferences(item, action).some(({ owner, key }) => names.has(nameOf(owner[key])));
    /** @type {{ kind: 'body', index: number, name: string }[]} */
    const bodies: { kind: 'body'; index: number; name: string }[] = state.objects.flatMap((item, index) =>
        !(isBodyList && removed.has(index)) && depends(item, false)
            ? [{ kind: 'body', index, name: nameOf(item.name) }]
            : [],
    );
    /** @type {{ kind: 'action', index: number, name: string }[]} */
    const actions: { kind: 'action'; index: number; name: string }[] = state.actions.flatMap((item, index) =>
        !(!isBodyList && removed.has(index)) && depends(item, true) ? [{ kind: 'action', index, name: item.op }] : [],
    );
    return [...bodies, ...actions];
}

/**
 * @param {import("../types.js").SceneState} state
 * @param {number[]} indices
 * @param {boolean} isBodyList
 */
export function deletionBreaksReferences(
    state: import('../types.js').SceneState,
    indices: number[],
    isBodyList: boolean,
) {
    return dependentItems(state, indices, isBodyList).length > 0;
}

// Check explicit producers only; unknown native-generated names are left to MiniCAD.
/**
 * @param {readonly SceneItem[]} objects
 * @param {readonly SceneItem[]} actions
 * @returns {string[]}
 */
export function forwardReferences(objects: readonly SceneItem[], actions: readonly SceneItem[]): string[] {
    /** @type {Set<string>} */
    const producers: Set<string> = new Set(
        [...objects, ...actions.filter((action) => isCopyOrCreate(action?.op))]
            .map((item) => nameOf(item?.name))
            .filter(Boolean),
    );
    /** @type {Set<string>} */
    const available: Set<string> = new Set();
    /**
     * @type {string[]}
     */
    const errors: string[] = [];
    /**
     * @param {SceneItem} item
     * @param {boolean} isAction
     */
    const inspect = (item: SceneItem, isAction: boolean) => {
        for (const { owner, key } of bodyReferences(item, isAction)) {
            const name = nameOf(owner[key]);
            if (producers.has(name) && !available.has(name)) errors.push(`${item?.name ?? item?.op}: ${name}`);
        }
        if (!isAction || isCopyOrCreate(item?.op)) available.add(nameOf(item?.name));
    };
    objects.forEach((item) => inspect(item, false));
    actions.forEach((item) => inspect(item, true));
    return errors;
}

// Native history references use execution indices, not stable editor IDs.
/**
 * @param {readonly import("../types.js").SceneAction[]} actions
 * @param {number} firstChanged
 * @param {readonly number[]} [removed]
 */
export function changesHistoryIndices(
    actions: readonly import('../types.js').SceneAction[],
    firstChanged: number,
    removed: readonly number[] = [],
) {
    const deleted = new Set(removed);
    return actions.some(
        (action, index) =>
            !deleted.has(index) &&
            ((index >= firstChanged && action?.op === 'resolve') ||
                (typeof action?.source_action === 'number' &&
                    Number.isInteger(action.source_action) &&
                    action.source_action >= firstChanged)),
    );
}
