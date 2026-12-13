import { clone } from '../../js/core/math.js';

// Scene mutations triggered from Properties, the toolbar and keyboard.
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
}) {
    function applyOperation(action) {
        if (!model.opDef(action.op)) return;
        if (!state.objects.length) return status(L('Add at least one body.'), 'error');
        nativePreview.requestNativePreview({ action });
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
        state.sceneList = clipboard.kind;
        state.tab = 'params';
        const list = model.currentList();
        const start = model.isBodyList() || after < 0 ? list.length : after + 1;
        if (model.isBodyList()) {
            const { bodies, selected } = model.pastedBodies(clipboard);
            const indices = bodies.flatMap((body, index) => (selected.has(body.name) ? [start + index] : []));
            history.commit(() => list.push(...bodies), indices.at(-1), null, indices);
        } else {
            const items = clone(clipboard.items);
            const names = new Set([
                ...state.objects.map(model.bodyName),
                ...state.actions.filter((action) => ['copy', 'create'].includes(action?.op)).map(model.bodyName),
            ]);
            const renamed = new Map();
            for (const action of items) {
                for (const key of ['object', 'tool']) {
                    if (renamed.has(action[key])) action[key] = renamed.get(action[key]);
                }
                const name = model.bodyName(action);
                if (!name || !['copy', 'create'].includes(action.op)) continue;
                action.name = model.uniqueName(names);
                names.add(action.name);
                renamed.set(name, action.name);
            }
            const indices = items.map((_, index) => start + index);
            history.commit(() => list.splice(start, 0, ...items), indices.at(-1), null, indices);
        }
        status(template('Pasted {0} items', clipboard.items.length), 'ok');
        if (state.objects.some((body) => body?.source || body?.boolean)) nativePreview.requestNativePreview();
    }

    function deleteItem() {
        const list = model.currentList();
        const indices = model.selectedIndices();
        if (!indices.length) return;
        const next = Math.min(indices[0], list.length - indices.length - 1);
        history.commit(() => indices.reverse().forEach((index) => list.splice(index, 1)), next);
    }

    function addSceneItem(properties) {
        if (state.applyRequest || state.nativePreviewRequest) return;
        const at = state.objects.length;
        const names = new Set(
            [...state.objects, ...state.actions.filter((action) => ['copy', 'create'].includes(action?.op))].map(
                model.bodyName,
            ),
        );
        const object = { name: model.uniqueName(names), ...clone(properties) };
        state.sceneList = 'objects';
        state.tab = 'params';
        history.commit(() => state.objects.push(object), at);
        if (object.source) nativePreview.requestNativePreview();
        else status('');
    }

    function moveItem(delta) {
        const list = model.currentList();
        const target = state.selected + delta;
        if (state.selection.size !== 1 || target < 0 || target >= list.length) return;
        history.commit(() => {
            const [item] = list.splice(state.selected, 1);
            list.splice(target, 0, item);
        }, target);
    }

    return { applyOperation, addSceneItem, copySelected, deleteItem, moveItem, pasteSelected, selectAll };
}
