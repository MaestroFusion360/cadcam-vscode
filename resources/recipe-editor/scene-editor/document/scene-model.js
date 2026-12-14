// @ts-check
/** @import { SceneState } from '../types.js' */
/** @import { Label } from '../../types.js' */
import { clone } from '../../js/core/math.js';

export const booleanLabels = { union: 'Union', cut: 'Subtract', intersection: 'Intersect' };

/**
 * @param {{name?: string} | null | undefined} body
 */
const bodyName = (body) => (typeof body?.name === 'string' ? body.name.trim() : '');

/** @param {import("../types.js").SceneAction | undefined} action */
export function producesBody(action) {
    return ['copy', 'create'].includes(action?.op) && Boolean(bodyName(action));
}

// Derived scene data and selection rules shared by the UI and the commands.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 */
export function createSceneModel({ state, L }) {
    /**
     * @param {string} op
     */
    const opDef = (op) => state.sceneActions.find((item) => item.op === op);
    /**
     * @param {string} id
     */
    const primitiveDef = (id) => state.primitives.find((item) => item.id === id);
    const isBodyList = () => state.sceneList === 'objects';
    const currentList = () => (isBodyList() ? state.objects : state.actions);
    const selectedIndices = () => [...state.selection].sort((a, b) => a - b);

    /**
     * @param {number} primary
     * @param {number[]} [indices]
     */
    function setSelection(primary, indices = [primary]) {
        const items = currentList();
        state.selection = new Set(
            indices.filter(
                (index) => index >= 0 && index < items.length && (isBodyList() || items[index]?.op !== 'measure'),
            ),
        );
        state.selected = state.selection.has(primary) ? primary : (selectedIndices()[0] ?? -1);
    }

    /**
     * @param {import("../types.js").SceneBody} object
     */
    function sceneSummary(object) {
        if (state.inspecting)
            return L(primitiveDef(object.kind)?.label ?? booleanLabels[object.kind] ?? object.kind ?? '');
        if (object.primitive !== undefined) {
            const primitive = primitiveDef(object.primitive);
            return primitive ? L(primitive.label, primitive.label) : String(object.primitive);
        }
        if (object.source !== undefined) return object.source || L('STEP or STL source');
        const operation = booleanLabels[object.boolean] ?? object.boolean ?? '';
        return `${L(operation, operation)} · ${object.base ?? ''} + ${object.tool ?? ''}`;
    }

    /** @param {number} [stepIndex] */
    function referenceNames(stepIndex) {
        const names = new Set(state.objects.map(bodyName).filter(Boolean));
        for (const action of state.actions.slice(0, stepIndex)) {
            if (action?.op === 'boolean') names.delete(action.tool);
            if (action?.op === 'delete') names.delete(action.object);
            if (producesBody(action)) names.add(bodyName(action));
        }
        if (stepIndex === undefined) {
            for (const object of state.nativePreview?.report?.objects ?? []) {
                const name = bodyName(object);
                if (name) names.add(name);
            }
        }
        return [...names];
    }

    /** @param {number} index */
    function itemTarget(index) {
        if (isBodyList()) return bodyName(state.objects[index]);
        const action = state.actions[index];
        return producesBody(action) ? bodyName(action) : (action?.object ?? action?.selection?.[0] ?? '');
    }

    function uniqueName(names = new Set(state.objects.map(bodyName))) {
        let index = 1;
        while (names.has(`Body ${index}`)) index += 1;
        return `Body ${index}`;
    }

    function pastedBodies(clipboard) {
        const names = new Set(
            [...state.objects, ...state.actions.filter((action) => ['copy', 'create'].includes(action?.op))].map(
                bodyName,
            ),
        );
        const existing = new Set(state.objects.map(bodyName));
        const source = new Map(clipboard.bodies.map((body) => [bodyName(body), body]));
        const originals = clipboard.items.map((item) => (bodyName(item) ? (source.get(bodyName(item)) ?? item) : item));
        const planned = new Set(originals);
        const copies = new Map();
        const bodies = [];
        function append(original) {
            if (copies.has(original)) return copies.get(original);
            const body = clone(original);
            body.name = uniqueName(names);
            names.add(body.name);
            copies.set(original, body.name);
            if (body.boolean) {
                for (const key of ['base', 'tool']) {
                    const reference = source.get(body[key]);
                    if (reference && (planned.has(reference) || !existing.has(body[key])))
                        body[key] = append(reference);
                }
            }
            bodies.push(body);
            return body.name;
        }
        const selected = new Set(originals.map(append));
        return { bodies, selected };
    }

    function booleanBodies() {
        const calculated = state.nativePreview?.report?.objects;
        const newBodies = state.objects
            .slice(state.nativePreview?.scene?.objects.length ?? 0)
            .filter(
                (body) =>
                    bodyName(body) && (body.primitive || body.boolean || /\.(step|stp)$/i.test(body.source ?? '')),
            )
            .map(bodyName);
        if (Array.isArray(calculated))
            return [...calculated.filter((body) => body.kind !== 'stl').map((body) => body.name), ...newBodies];
        const names = new Set(newBodies);
        for (const action of state.actions) {
            if (action?.op === 'boolean') names.delete(action.tool);
            else if (action?.op === 'delete') names.delete(action.object);
            else if (action?.op === 'create' || (action?.op === 'copy' && names.has(action.object))) {
                if (bodyName(action)) names.add(bodyName(action));
            }
        }
        return [...names];
    }

    /**
     * @param {Iterable<string>} selection
     */
    function groupBodyNames(selection) {
        const names = new Set(selection);
        for (const body of state.nativePreview?.report?.objects ?? []) {
            if (names.has(body.assembly?.path?.[0])) names.add(body.name);
        }
        return names;
    }

    return {
        booleanBodies,
        bodyName,
        currentList,
        groupBodyNames,
        isBodyList,
        itemTarget,
        opDef,
        pastedBodies,
        primitiveDef,
        referenceNames,
        sceneSummary,
        selectedIndices,
        setSelection,
        uniqueName,
    };
}
