import type { SceneAction, SceneBody, SceneClipboard, SceneState } from '../types.js';
import type { Label } from '../../types.js';
import { clone } from '../../shared/core/math.js';

export const booleanLabels = { union: 'Union', cut: 'Subtract', intersection: 'Intersect' };

/** @param {unknown} op */
function isCopyOrCreate(op: unknown) {
    return op === 'copy' || op === 'create';
}

/** @param {string | undefined} kind */
function booleanLabel(kind: string | undefined) {
    if (kind === 'union' || kind === 'cut' || kind === 'intersection') return booleanLabels[kind];
    return undefined;
}

/**
 * @param {{name?: string} | null | undefined} body
 */
const bodyName = (body: { name?: string } | null | undefined) =>
    typeof body?.name === 'string' ? body.name.trim() : '';

/** @param {import("../types.js").SceneAction | undefined} action */
export function producesBody(action: import('../types.js').SceneAction | undefined) {
    return isCopyOrCreate(action?.op) && Boolean(bodyName(action));
}

// Derived scene data and selection rules shared by the UI and the commands.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 */
export function createSceneModel({ state, L }: { state: SceneState; L: Label }) {
    /**
     * @param {string} op
     */
    const opDef = (op: string) => state.sceneActions.find((item) => item.op === op);
    /**
     * @param {string} id
     */
    const primitiveDef = (id: string) => state.primitives.find((item) => item.id === id);
    const isBodyList = () => state.sceneList === 'objects';
    const currentList = () => (isBodyList() ? state.objects : state.actions);
    const selectedIndices = () => [...state.selection].sort((a, b) => a - b);

    /**
     * @param {number} primary
     * @param {number[]} [indices]
     */
    function setSelection(primary: number, indices: number[] = [primary]) {
        const items = currentList();
        state.selection = new Set(indices.filter((index) => index >= 0 && index < items.length));
        state.selected = state.selection.has(primary) ? primary : (selectedIndices()[0] ?? -1);
    }

    /**
     * @param {import("../types.js").SceneBody} object
     */
    function sceneSummary(object: import('../types.js').SceneBody) {
        if (state.inspecting) {
            const kind = typeof object.kind === 'string' ? object.kind : '';
            return L(primitiveDef(kind)?.label ?? booleanLabel(kind) ?? object.kind ?? '');
        }
        if (object.primitive !== undefined) {
            const primitive = primitiveDef(object.primitive);
            return primitive ? L(primitive.label, primitive.label) : String(object.primitive);
        }
        if (object.source !== undefined) return object.source || L('STEP or STL source');
        const operation = booleanLabel(object.boolean) ?? object.boolean ?? '';
        return `${L(operation, operation)} · ${object.base ?? ''} + ${object.tool ?? ''}`;
    }

    /** @param {number} [stepIndex] */
    function referenceNames(stepIndex?: number) {
        const names = new Set(state.objects.map(bodyName).filter(Boolean));
        for (const action of state.actions.slice(0, stepIndex)) {
            if (action?.op === 'boolean' && action.tool) names.delete(action.tool);
            if (action?.op === 'delete' && action.object) names.delete(action.object);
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
    function itemTarget(index: number) {
        if (isBodyList()) return bodyName(state.objects[index]);
        const action = state.actions[index];
        return producesBody(action) ? bodyName(action) : (action?.object ?? action?.selection?.[0] ?? '');
    }

    function uniqueName(names = new Set(state.objects.map(bodyName))) {
        let index = 1;
        while (names.has(`Body ${index}`)) index += 1;
        return `Body ${index}`;
    }

    /**
     * @param {SceneClipboard} clipboard
     * @returns {{ bodies: SceneBody[], selected: Set<string> }}
     */
    function pastedBodies(clipboard: SceneClipboard): { bodies: SceneBody[]; selected: Set<string> } {
        const names = new Set(
            [...state.objects, ...state.actions.filter((action) => isCopyOrCreate(action?.op))].map(bodyName),
        );
        const existing = new Set(state.objects.map(bodyName));
        /** @type {Map<string, SceneBody>} */
        const source: Map<string, SceneBody> = new Map();
        for (const body of clipboard.bodies) source.set(bodyName(body), body);
        const originals = clipboard.items.map((item) => (bodyName(item) ? (source.get(bodyName(item)) ?? item) : item));
        const planned = new Set(originals);
        /** @type {Map<SceneBody | SceneAction, string>} */
        const copies: Map<SceneBody | SceneAction, string> = new Map();
        /** @type {SceneBody[]} */
        const bodies: SceneBody[] = [];
        /**
         * @param {SceneBody | SceneAction} original
         * @returns {string}
         */
        function append(original: SceneBody | SceneAction): string {
            const copied = copies.get(original);
            if (copied !== undefined) return copied;
            /** @type {SceneBody} */
            const body: SceneBody = clone(original);
            const name = uniqueName(names);
            body.name = name;
            names.add(name);
            copies.set(original, name);
            if (body.boolean) {
                for (const key of ['base', 'tool']) {
                    const value = body[key];
                    if (typeof value !== 'string') continue;
                    const reference = source.get(value);
                    if (reference && (planned.has(reference) || !existing.has(value))) body[key] = append(reference);
                }
            }
            bodies.push(body);
            return name;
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
        if (Array.isArray(calculated)) {
            /** @type {string[]} */
            const calculatedNames: string[] = [];
            for (const body of calculated) {
                if (body.kind !== 'stl' && typeof body.name === 'string') calculatedNames.push(body.name);
            }
            return [...calculatedNames, ...newBodies];
        }
        const names = new Set(newBodies);
        for (const action of state.actions) {
            if (action?.op === 'boolean' && action.tool) names.delete(action.tool);
            else if (action?.op === 'delete' && action.object) names.delete(action.object);
            else if (
                action?.op === 'create' ||
                (action?.op === 'copy' && typeof action.object === 'string' && names.has(action.object))
            ) {
                if (bodyName(action)) names.add(bodyName(action));
            }
        }
        return [...names];
    }

    /**
     * @param {Iterable<string>} selection
     */
    function groupBodyNames(selection: Iterable<string>) {
        const names = new Set(selection);
        for (const body of state.nativePreview?.report?.objects ?? []) {
            const first = body.assembly?.path?.[0];
            if (first !== undefined && names.has(first) && typeof body.name === 'string') names.add(body.name);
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
