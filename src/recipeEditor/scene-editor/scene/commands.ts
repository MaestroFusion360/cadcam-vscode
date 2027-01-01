import type { NativePreviewController, SceneHistory, SceneModel, SceneState } from '../types.js';
import type { Label, Status, Template } from '../../types.js';
import { clone } from '../../shared/core/math.js';
import {
    bodyReferences,
    dependentItems,
    forwardReferences,
    changesHistoryIndices,
    isArraySource,
} from '../document/scene-document.js';
import { planBodyFeatureDeletion } from '../document/scene-feature-delete.js';

// Scene mutations triggered from Properties, the toolbar and keyboard.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {Template} deps.template
 * @param {SceneModel} deps.model
 * @param {SceneHistory} deps.history
 * @param {NativePreviewController} deps.nativePreview
 * @param {Status} deps.status
 * @param {() => void} deps.renderAll
 * @param {() => void} deps.updateButtons
 */
export function createSceneCommands({
    state,
    L,
    template,
    model,
    history,
    nativePreview,
    status,
    renderAll,
    updateButtons,
}: {
    state: SceneState;
    L: Label;
    template: Template;
    model: SceneModel;
    history: SceneHistory;
    nativePreview: NativePreviewController;
    status: Status;
    renderAll: () => void;
    updateButtons: () => void;
}) {
    /**
     * @param {import("../types.js").SceneAction} action
     * @param {import("../types.js").CanvasTopologySelection & {object: string}} [selection]
     * @param {boolean} [worldPivot]
     */
    function applyOperation(
        action: import('../types.js').SceneAction,
        selection?: import('../types.js').CanvasTopologySelection & { object: string },
        worldPivot?: boolean,
    ) {
        if (!model.opDef(action.op)) return;
        if (!state.objects.length) return status(L('Add at least one body.'), 'error');
        if (action.source_action !== undefined) {
            const source = state.actions[action.source_action];
            if (!isArraySource(source) || source.object !== action.object)
                return status(L('Choose an earlier operation on the same body.'), 'error');
        }
        if (['pivot', 'position'].includes(action.op) && !action.object?.trim())
            return status(L('Choose a body'), 'error');
        if (action.op === 'chamfer' || action.op === 'fillet') {
            if (!selection?.points.length && !action.select?.indices?.length)
                return status(L('Select faces or edges on the canvas.'), 'error');
            if (typeof action.size !== 'number' || !Number.isFinite(action.size) || action.size <= 0)
                return status(L('Enter a positive size.'), 'error');
            if (
                action.op === 'chamfer' &&
                action.size2 !== undefined &&
                (!selection?.reference || selection.kind !== 'edge')
            )
                return status(L('Pick edges and a reference face on the same body.'), 'error');
            if (!selection && !action.object?.trim()) return status(L('Choose a body'), 'error');
        }
        if (['hole', 'create', 'measure'].includes(action.op) && !selection?.points.length)
            return status(
                L(action.op === 'measure' ? 'Pick one or two faces or edges.' : 'Pick a face on the model.'),
                'error',
            );
        if (selection) {
            const { object, ...geometry } = selection;
            nativePreview.requestNativePreview({ action: { ...action, object }, selection: geometry });
            return;
        }
        if (
            action.op === 'pivot' &&
            action.mode === 'custom' &&
            (!Array.isArray(action.point) || action.point.length !== 3 || !action.point.every(Number.isFinite))
        )
            return status(L('Enter all three base point coordinates.'), 'error');
        nativePreview.requestNativePreview({ action, ...(worldPivot && { worldPivot }) });
    }

    function selectAll() {
        history.flushEdit();
        model.setSelection(
            state.selected,
            model.currentList().map((_, index) => index),
        );
        state.topologyReport = null;
        renderAll();
    }

    function copySelected() {
        const items = model.selectedIndices().map((index) => model.currentList()[index]);
        if (!items.length) return;
        state.clipboard = clone({
            kind: state.sceneList,
            items,
            bodies: model.isBodyList() ? state.objects : [],
        });
        updateButtons();
        status(template('Copied {0} items', items.length), 'ok');
    }

    function pasteSelected() {
        const clipboard = state.clipboard;
        if (!clipboard) return;
        const after = state.sceneList === clipboard.kind ? state.selected : -1;
        const isBody = clipboard.kind === 'objects';
        const list = isBody ? state.objects : state.actions;
        const start = isBody || after < 0 ? list.length : after + 1;
        if (isBody) {
            const { bodies, selected } = model.pastedBodies(clipboard);
            const indices = bodies.flatMap((body, index) =>
                typeof body.name === 'string' && selected.has(body.name) ? [start + index] : [],
            );
            state.sceneList = clipboard.kind;
            state.tab = 'params';
            history.commit(() => state.objects.push(...bodies), indices.at(-1) ?? -1, null, indices);
        } else {
            const items = clone(clipboard.items);
            if (
                changesHistoryIndices(state.actions, start) ||
                items.some((item) => item?.op === 'resolve' || item?.source_action !== undefined)
            ) {
                status(L('The change would invalidate history references.'), 'error');
                return;
            }
            const names = new Set([
                ...state.objects.map(model.bodyName),
                ...state.actions.filter((action) => ['copy', 'create'].includes(action?.op)).map(model.bodyName),
            ]);
            const renamed = new Map();
            for (const action of items) {
                for (const { owner, key } of bodyReferences(action, true)) {
                    const value = owner[key];
                    const name = typeof value === 'string' ? value.trim() : '';
                    if (renamed.has(name)) owner[key] = renamed.get(name);
                }
                const name = model.bodyName(action);
                if (!name || !(action.op === 'copy' || action.op === 'create')) continue;
                action.name = model.uniqueName(names);
                names.add(action.name);
                renamed.set(name, action.name);
            }
            const candidate = [...list.slice(0, start), ...items, ...list.slice(start)];
            if (forwardReferences(state.objects, candidate).length) {
                status(L('The change would create a forward body reference.'), 'error');
                return;
            }
            const indices = items.map((_, index) => start + index);
            state.sceneList = clipboard.kind;
            state.tab = 'params';
            history.commit(() => list.splice(start, 0, ...items), indices.at(-1) ?? -1, null, indices);
        }
        if (!state.nativePreviewRequest) status(template('Pasted {0} items', clipboard.items.length), 'ok');
    }

    function deleteItem() {
        const list = model.currentList();
        const indices = model.selectedIndices();
        if (!indices.length) return;
        if (model.isBodyList()) {
            const plan = planBodyFeatureDeletion(state.objects, state.actions, indices);
            if (!plan) {
                const dependent = dependentItems(state, indices, true);
                status(
                    `${L('Remove dependent scene items first.')} ${dependent.map(({ kind, index, name }) => `${L(kind === 'body' ? 'Body' : 'Action')} ${index + 1}: ${name}`).join('; ')}`.trim(),
                    'error',
                );
                return;
            }
            history.commit(() => {
                for (const { body, base } of plan.rewire) body.base = base;
                for (const { action, source_action } of plan.sourceActions) action.source_action = source_action;
                for (const index of [...plan.removeActions].sort((a, b) => b - a)) state.actions.splice(index, 1);
                for (const index of [...plan.removeObjects].sort((a, b) => b - a)) state.objects.splice(index, 1);
            }, plan.next);
            return;
        }
        const dependent = dependentItems(state, indices, model.isBodyList());
        if (dependent.length) {
            status(
                `${L('Remove dependent scene items first.')} ${dependent.map(({ kind, index, name }) => `${L(kind === 'body' ? 'Body' : 'Action')} ${index + 1}: ${name}`).join('; ')}`,
                'error',
            );
            return;
        }
        if (changesHistoryIndices(state.actions, indices[0], indices)) {
            status(L('The change would invalidate history references.'), 'error');
            return;
        }
        const next = Math.min(indices[0], list.length - indices.length - 1);
        history.commit(() => indices.reverse().forEach((index) => list.splice(index, 1)), next);
    }

    function nextBodyName() {
        const names = new Set(
            [...state.objects, ...state.actions.filter((action) => ['copy', 'create'].includes(action?.op))].map(
                model.bodyName,
            ),
        );
        return model.uniqueName(names);
    }
    /** @param {Record<string, unknown>} properties */
    function addSceneItem(properties: Record<string, unknown>) {
        if (state.applyRequest || state.nativePreviewRequest) return;
        const at = state.objects.length;
        const object = { name: nextBodyName(), ...clone(properties) };
        state.sceneList = 'objects';
        state.tab = 'params';
        history.commit(() => state.objects.push(object), at);
        if (!state.nativePreviewRequest) status('');
    }

    /**
     * @param {number} delta
     */
    function moveItem(delta: number) {
        const list = model.currentList();
        const target = state.selected + delta;
        if (state.selection.size !== 1 || target < 0 || target >= list.length) return;
        const candidate = list.slice();
        const [moved] = candidate.splice(state.selected, 1);
        candidate.splice(target, 0, moved);
        if (
            model.isBodyList()
                ? state.actions.some((action) => action?.op === 'resolve')
                : changesHistoryIndices(state.actions, Math.min(target, state.selected))
        ) {
            status(L('The change would invalidate history references.'), 'error');
            return;
        }
        if (
            forwardReferences(
                model.isBodyList() ? candidate : state.objects,
                model.isBodyList() ? state.actions : candidate,
            ).length
        ) {
            status(L('The change would create a forward body reference.'), 'error');
            return;
        }
        history.commit(() => {
            const [item] = list.splice(state.selected, 1);
            list.splice(target, 0, item);
        }, target);
    }

    return { nextBodyName, applyOperation, addSceneItem, copySelected, deleteItem, moveItem, pasteSelected, selectAll };
}
