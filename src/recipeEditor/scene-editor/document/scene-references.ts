// Only explicit body references are rewritten. MiniCAD-generated assembly/array
// names are not inferred from strings.
type SceneItem = import('../types.js').SceneBody | import('../types.js').SceneAction;
type BodyReferenceSlot = { owner: Record<string, unknown>; key: string | number };

const nameOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

function isCopyOrCreate(op: unknown) {
    return op === 'copy' || op === 'create';
}

export function bodyReferences(item: SceneItem | null | undefined, isAction: boolean): BodyReferenceSlot[] {
    const slots: BodyReferenceSlot[] = [];
    if (!item || typeof item !== 'object') return slots;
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

type Dependency = { kind: 'body' | 'action'; index: number; name: string };
type SceneItems = Pick<import('../types.js').SceneState, 'objects' | 'actions'>;

function* dependencies(state: SceneItems, indices: readonly number[], isBodyList: boolean): Generator<Dependency> {
    const removed = new Set(indices);
    const items = isBodyList ? state.objects : state.actions;
    const names = new Set<string>();
    for (const index of removed) {
        const item = items[index];
        if (!item || (!isBodyList && !isCopyOrCreate(item.op))) continue;
        const name = nameOf(item.name);
        if (name) names.add(name);
    }
    if (!names.size) return;
    const depends = (item: SceneItem, action: boolean) =>
        bodyReferences(item, action).some(({ owner, key }) => names.has(nameOf(owner[key])));
    for (const [index, item] of state.objects.entries()) {
        if (isBodyList && removed.has(index)) continue;
        if (depends(item, false)) yield { kind: 'body', index, name: nameOf(item.name) };
    }
    for (const [index, item] of state.actions.entries()) {
        if (!isBodyList && removed.has(index)) continue;
        if (depends(item, true)) yield { kind: 'action', index, name: item.op };
    }
}

export function dependentItems(state: SceneItems, indices: readonly number[], isBodyList: boolean): Dependency[] {
    return Array.from(dependencies(state, indices, isBodyList));
}

export function deletionBreaksReferences(state: SceneItems, indices: readonly number[], isBodyList: boolean) {
    return !dependencies(state, indices, isBodyList).next().done;
}

// Check explicit producers only; unknown native-generated names are left to MiniCAD.
export function forwardReferences(objects: readonly SceneItem[], actions: readonly SceneItem[]): string[] {
    const producers: Set<string> = new Set(
        [...objects, ...actions.filter((action) => isCopyOrCreate(action?.op))]
            .map((item) => nameOf(item?.name))
            .filter(Boolean),
    );
    const available: Set<string> = new Set();
    const errors: string[] = [];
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
