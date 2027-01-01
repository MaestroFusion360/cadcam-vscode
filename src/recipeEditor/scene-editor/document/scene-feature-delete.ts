import { bodyReferences } from './scene-references.js';

type Body = import('../types.js').SceneBody;
type Action = import('../types.js').SceneAction;

const nameOf = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
const READ_ONLY = new Set(['measure', 'select', 'diagnose', 'resolve']);
const DISPLAY_ONLY = new Set(['visible', 'section', 'clear_section']);

function isBoolean(body: Body | undefined) {
    return (
        typeof body?.boolean === 'string' &&
        Boolean(body.boolean) &&
        Boolean(nameOf(body.base)) &&
        Boolean(nameOf(body.tool))
    );
}

function referencesBody(action: Action, name: string) {
    return bodyReferences(action, true).some(({ owner, key }) => nameOf(owner[key]) === name);
}

function canDropAction(action: Action, removedName: string) {
    if (!referencesBody(action, removedName)) return true;
    return READ_ONLY.has(action.op) || DISPLAY_ONLY.has(action.op);
}

export type BodyFeatureDeletion = {
    removeObjects: number[];
    removeActions: number[];
    rewire: { body: Body; base: string }[];
    sourceActions: { action: Action; source_action: number }[];
    next: number;
};

/**
 * Delete one or more body-level construction features without losing the
 * operations that follow them. A boolean feature is bypassed by reconnecting
 * its unchanged successors to its own base; its tool is removed only when it
 * becomes unreferenced. Delivery and read-only actions on removed bodies go
 * with them. Actions that modify another body are never silently dropped.
 *
 * Returns undefined when the selected bodies cannot be removed safely.
 * @param {Body[]} objects
 * @param {Action[]} actions
 * @param {number[]} selected
 * @returns {BodyFeatureDeletion | undefined}
 */
export function planBodyFeatureDeletion(
    objects: Body[],
    actions: Action[],
    selected: number[],
): BodyFeatureDeletion | undefined {
    const remove = new Set(selected.filter((index) => index >= 0 && index < objects.length));
    if (!remove.size) return;

    /** @param {Set<number>} removed */
    function bodyIsUsed(removed: Set<number>, name: string) {
        return objects.some(
            (body, index) =>
                !removed.has(index) && body.boolean && (nameOf(body.base) === name || nameOf(body.tool) === name),
        );
    }

    /** @param {Set<number>} removed @param {string} name */
    function toolIsUnreferenced(removed: Set<number>, name: string) {
        if (bodyIsUsed(removed, name)) return false;
        return actions.every((action) => !referencesBody(action, name) || canDropAction(action, name));
    }

    // A body used as a tool cannot outlive its user. Remove such users; their
    // own successors are handled by the base bypass below. Orphaned tools of
    // removed boolean bodies are then removed as part of the same feature.
    let changed = true;
    while (changed) {
        changed = false;
        const names = new Set([...remove].map((index) => nameOf(objects[index]?.name)).filter(Boolean));
        for (const [index, body] of objects.entries()) {
            if (remove.has(index) || !body.boolean) continue;
            if (names.has(nameOf(body.tool))) {
                remove.add(index);
                changed = true;
            }
        }
        for (const index of [...remove]) {
            const body = objects[index];
            if (!body.boolean) continue;
            const tool = nameOf(body.tool);
            if (!tool) continue;
            const toolIndex = objects.findIndex(
                (item, candidate) => !remove.has(candidate) && nameOf(item.name) === tool,
            );
            if (toolIndex < 0 || !toolIsUnreferenced(remove, tool)) continue;
            remove.add(toolIndex);
            changed = true;
        }
    }

    const removedNames = new Set([...remove].map((index) => nameOf(objects[index]?.name)).filter(Boolean));
    /** @type {{ body: Body; base: string }[]} */
    const rewire = [];
    for (const [index, body] of objects.entries()) {
        if (remove.has(index) || !body.boolean) continue;
        let base = nameOf(body.base);
        if (!removedNames.has(base)) continue;
        const seen = new Set<string>();
        while (removedNames.has(base)) {
            if (seen.has(base)) return;
            seen.add(base);
            const removed = objects.find((item) => nameOf(item.name) === base);
            if (!removed || !isBoolean(removed)) return;
            base = nameOf(removed.base);
        }
        if (
            !base ||
            base === nameOf(body.name) ||
            !objects.some((item, candidate) => !remove.has(candidate) && nameOf(item.name) === base)
        )
            return;
        rewire.push({ body, base });
    }

    /** @type {Set<number>} */
    const dropActions = new Set<number>();
    for (const [index, action] of actions.entries()) {
        if (![...removedNames].some((name) => referencesBody(action, name))) continue;
        const removedObject = nameOf(action.object);
        if (removedObject && removedNames.has(removedObject)) {
            if (!DISPLAY_ONLY.has(action.op) && !READ_ONLY.has(action.op)) return;
            dropActions.add(index);
        } else if (READ_ONLY.has(action.op) || DISPLAY_ONLY.has(action.op)) {
            dropActions.add(index);
        } else return;
    }

    // MiniCAD resolve.from_step is a zero-based index into the target body's
    // geometric feature history, not into this action list. Only read-only and
    // display actions are dropped here, so that history does not move and
    // from_step must stay unchanged.
    const dropped = [...dropActions].sort((a, b) => a - b);
    const droppedBefore = (index: number) => dropped.filter((candidate) => candidate < index).length;
    /** @type {{ action: Action; source_action: number }[]} */
    const sourceActions = [];
    for (const [index, action] of actions.entries()) {
        if (dropActions.has(index) || typeof action.source_action !== 'number') continue;
        const source = action.source_action;
        if (!Number.isInteger(source) || dropActions.has(source)) return;
        const next = source - droppedBefore(source);
        const self = index - droppedBefore(index);
        if (next < 0 || next >= self) return;
        if (next !== source) sourceActions.push({ action, source_action: next });
    }

    const remaining = objects.length - remove.size;
    const first = Math.min(...remove);
    return {
        removeObjects: [...remove],
        removeActions: dropped,
        rewire,
        sourceActions,
        next: remaining ? Math.max(0, Math.min(first, remaining - 1)) : -1,
    };
}
