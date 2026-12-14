// @ts-check

/** @typedef {import('../types.js').DrawingDocument} DrawingDocument */
/** @typedef {import('../types.js').DrawingEntity} DrawingEntity */
/** @typedef {import('../types.js').Shape} Shape */
/** @typedef {import('../types.js').ImportedDrawing} ImportedDrawing */

import { clone } from '../../js/core/math.js';
import { L } from '../i18n.js';

const HISTORY_LIMIT = 150;

export const DEFAULT_LAYER = { color: '#e4e6eb', visible: true, locked: false };

/**
 * @returns {DrawingDocument}
 */
const emptyDocument = () => ({ entities: [], layers: { 0: { ...DEFAULT_LAYER } } });
/**
 * @param {unknown} value
 */
const snapshotOf = (value) =>
    JSON.stringify(value, (_, item) => {
        if (typeof item === 'number' && !Number.isFinite(item)) throw Error(L('Invalid document'));
        return item;
    });

// Owns the drawing document, its selection and the undo/redo timeline. UI
// concerns are delegated through callbacks so command modules never mutate the
// document directly.
export function createDrawingStore({ onChange = () => {}, onInvalidate = () => {}, onRestore = () => {} } = {}) {
    let document = emptyDocument();
    /** @type {ImportedDrawing | undefined} */
    let imported;
    let nextId = 1;
    /** @type {DrawingDocument[]} */
    let undo = [];
    /** @type {DrawingDocument[]} */
    let redo = [];
    let savedSnapshot = JSON.stringify(document);
    let currentSnapshot = savedSnapshot;
    /** @type {Set<number>} */
    let selection = new Set();

    const entities = () => document.entities;
    /**
     * @param {number} id
     */
    const find = (id) => entities().find((entity) => entity.id === id);
    /**
     * @param {{ layer: string }} entity
     */
    const visible = (entity) => document.layers[entity.layer]?.visible !== false;
    /**
     * @param {{ layer: string }} entity
     */
    const editable = (entity) => visible(entity) && !document.layers[entity.layer]?.locked;
    const selectedEntities = () => entities().filter((entity) => selection.has(entity.id) && editable(entity));
    const references = () => imported?.references ?? [];
    const retained = () => imported?.retained ?? [];
    const selectionCount = () => selection.size;
    const totalCount = () => entities().length + retained().length;
    const canUndo = () => undo.length > 0;
    const canRedo = () => redo.length > 0;

    /**
     * @param {Iterable<number>} ids
     */
    function setSelection(ids) {
        selection = new Set(ids);
    }

    function clearSelection() {
        selection.clear();
    }

    /**
     * @param {Shape} entity
     * @param {string} layer
     * @returns {DrawingEntity}
     */
    function put(entity, layer) {
        if (!Object.hasOwn(document.layers, layer)) throw Error(L('Invalid layer'));
        if (document.layers[layer].locked) throw Error(L('Layer is locked'));
        if (!Number.isSafeInteger(nextId)) throw Error(L('Invalid document'));
        const created = { ...JSON.parse(snapshotOf(entity)), id: nextId, layer };
        nextId += 1;
        entities().push(created);
        return created;
    }

    /**
     * @param {number[]} ids
     */
    function remove(ids) {
        const removed = new Set(ids);
        if (entities().some((entity) => removed.has(entity.id) && !editable(entity))) throw Error(L('Layer is locked'));
        document.entities = entities().filter((entity) => !removed.has(entity.id));
        for (const id of ids) selection.delete(id);
    }

    /**
     * @param {() => void} mutate
     */
    function change(mutate) {
        const before = clone(document);
        const previousSelection = new Set(selection);
        const previousNextId = nextId;
        let changed;
        try {
            mutate();
            const snapshot = snapshotOf(document);
            changed = currentSnapshot !== snapshot;
            currentSnapshot = snapshot;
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
            onInvalidate();
        }
        onChange();
    }

    /**
     * @param {boolean} back
     */
    function travel(back) {
        const source = back ? undo : redo;
        const target = back ? redo : undo;
        if (!source.length) return;
        target.push(clone(document));
        document = source.pop();
        currentSnapshot = JSON.stringify(document);
        onInvalidate();
        selection.clear();
        onRestore();
        onChange();
    }

    /**
     * @param {DrawingDocument} value
     * @param {ImportedDrawing} [drawing]
     */
    function load(value, drawing) {
        const snapshot = snapshotOf(value);
        document = JSON.parse(snapshot);
        imported = drawing;
        nextId =
            entities().reduce((max, entity) => Math.max(max, entity.id), imported?.source.entities.length ?? 0) + 1;
        selection.clear();
        undo = [];
        redo = [];
        savedSnapshot = currentSnapshot = snapshot;
        onInvalidate();
    }

    return {
        get document() {
            return document;
        },
        get imported() {
            return imported;
        },
        get dirty() {
            return currentSnapshot !== savedSnapshot;
        },
        get selection() {
            return selection;
        },
        markSaved: () => {
            savedSnapshot = currentSnapshot;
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
