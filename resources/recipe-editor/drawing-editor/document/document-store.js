import { clone } from '../../js/core/math.js';
import { L } from '../i18n.js';

const HISTORY_LIMIT = 150;

export const DEFAULT_LAYER = { color: '#e4e6eb', visible: true, locked: false };

const emptyDocument = () => ({ entities: [], layers: { 0: { ...DEFAULT_LAYER } } });

// Owns the drawing document, its selection and the undo/redo timeline. UI
// concerns are delegated through callbacks so command modules never mutate the
// document directly.
export function createDrawingStore({ onChange = () => {}, onInvalidate = () => {}, onRestore = () => {} } = {}) {
    let document = emptyDocument();
    let imported;
    let nextId = 1;
    let undo = [];
    let redo = [];
    let dirty = false;
    let selection = new Set();

    const entities = () => document.entities;
    const find = (id) => entities().find((entity) => entity.id === id);
    const visible = (entity) => document.layers[entity.layer]?.visible !== false;
    const editable = (entity) => visible(entity) && !document.layers[entity.layer]?.locked;
    const selectedEntities = () => entities().filter((entity) => selection.has(entity.id) && editable(entity));
    const references = () => imported?.references ?? [];
    const retained = () => imported?.retained ?? [];
    const selectionCount = () => selection.size;
    const totalCount = () => entities().length + retained().length;
    const canUndo = () => undo.length > 0;
    const canRedo = () => redo.length > 0;

    function setSelection(ids) {
        selection = new Set(ids);
    }

    function clearSelection() {
        selection.clear();
    }

    function put(entity, layer) {
        if (document.layers[layer]?.locked) throw Error(L('Layer is locked'));
        const created = { ...clone(entity), id: nextId, layer };
        nextId += 1;
        entities().push(created);
        return created;
    }

    function remove(ids) {
        document.entities = entities().filter((entity) => !ids.includes(entity.id));
        for (const id of ids) selection.delete(id);
    }

    function change(mutate) {
        const before = clone(document);
        const previousSelection = new Set(selection);
        const previousNextId = nextId;
        let changed;
        try {
            mutate();
            changed = JSON.stringify(before) !== JSON.stringify(document);
        } catch (error) {
            document = before;
            selection = previousSelection;
            nextId = previousNextId;
            onInvalidate();
            onChange();
            throw error;
        }
        if (changed) {
            undo.push(before);
            if (undo.length > HISTORY_LIMIT) undo.shift();
            redo = [];
            dirty = true;
            onInvalidate();
        }
        onChange();
    }

    function travel(back) {
        const source = back ? undo : redo;
        const target = back ? redo : undo;
        if (!source.length) return;
        target.push(clone(document));
        document = source.pop();
        onInvalidate();
        selection.clear();
        onRestore();
        onChange();
        dirty = true;
    }

    function load(value, drawing) {
        document = clone(value);
        imported = drawing;
        nextId =
            entities().reduce((max, entity) => Math.max(max, entity.id), imported?.source.entities.length ?? 0) + 1;
        selection.clear();
        undo = [];
        redo = [];
        onInvalidate();
        dirty = false;
    }

    return {
        get document() {
            return document;
        },
        get imported() {
            return imported;
        },
        get dirty() {
            return dirty;
        },
        get selection() {
            return selection;
        },
        canRedo,
        canUndo,
        change,
        clearSelection,
        editable,
        entities,
        find,
        load,
        put,
        references,
        remove,
        retained,
        selectedEntities,
        selectionCount,
        setSelection,
        totalCount,
        travel,
        visible,
    };
}
