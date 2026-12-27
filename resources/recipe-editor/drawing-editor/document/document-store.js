// @ts-check
import { refreshDimensions } from '../geometry/dimension-links.js';
import { required } from '../document/required.js';

/** @typedef {import('../types.js').DrawingDocument} DrawingDocument */
/** @typedef {import('../types.js').DrawingEntity} DrawingEntity */
/** @typedef {import('../types.js').Shape} Shape */
/** @typedef {import('../types.js').ImportedDrawing} ImportedDrawing */

import { L } from '../i18n.js';

const HISTORY_LIMIT = 150;
const HISTORY_BYTES = 32 * 1024 * 1024;

/** @typedef {{fields:string, rows:Map<number,string>}} Snapshot */
/** @typedef {import('../types.js').DrawingHistoryChange} EntityChange */
/** @typedef {import('../types.js').DrawingHistoryEntry} HistoryEntry */
/** @typedef {import('../types.js').DrawingHistoryState} HistoryState */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null;
/** @param {unknown} value @returns {value is number} */
const isSafeInteger = (value) => typeof value === 'number' && Number.isSafeInteger(value);
/** @param {unknown} value @returns {value is number[]} */
const isIndexList = (value) => Array.isArray(value) && value.every(isSafeInteger);
/** @param {unknown} value @returns {value is HistoryEntry} */
function isHistoryEntry(value) {
    return (
        isRecord(value) &&
        Array.isArray(value.changes) &&
        value.changes.every(
            (change) =>
                isRecord(change) &&
                isSafeInteger(change.id) &&
                (change.before === undefined || typeof change.before === 'string') &&
                (change.after === undefined || typeof change.after === 'string'),
        ) &&
        (value.beforeOrder === undefined || isIndexList(value.beforeOrder)) &&
        (value.afterOrder === undefined || isIndexList(value.afterOrder)) &&
        (value.beforeFields === undefined || typeof value.beforeFields === 'string') &&
        (value.afterFields === undefined || typeof value.afterFields === 'string') &&
        typeof value.bytes === 'number' &&
        Number.isFinite(value.bytes) &&
        value.bytes >= 0
    );
}
/** @param {unknown} value @returns {value is HistoryState} */
export const isDrawingHistoryState = (value) =>
    isRecord(value) &&
    Array.isArray(value.undo) &&
    value.undo.every(isHistoryEntry) &&
    Array.isArray(value.redo) &&
    value.redo.every(isHistoryEntry) &&
    isSafeInteger(value.nextId) &&
    value.nextId > 0;

/** @param {DrawingDocument} value @returns {Snapshot} */
function capture(value) {
    const rows = new Map();
    for (const entity of value.entities) {
        if (rows.has(entity.id)) throw Error(L('Invalid document'));
        rows.set(entity.id, snapshotOf(entity));
    }
    return { fields: snapshotOf({ ...value, entities: [] }), rows };
}

/** @param {Snapshot} snapshot @returns {DrawingDocument} */
function restore(snapshot) {
    const value = JSON.parse(snapshot.fields);
    value.entities = Array.from(snapshot.rows.values(), (row) => JSON.parse(row));
    return value;
}

/** @param {Snapshot} before @param {Snapshot} after @returns {HistoryEntry | undefined} */
function difference(before, after) {
    const changes = [];
    const keys = before.rows.keys();
    // Appending or trimming a suffix can be replayed using Map insertion order.
    let reordered = false;
    for (const [id, value] of after.rows) {
        if (!reordered) {
            const next = keys.next();
            if (!next.done && next.value !== id) reordered = true;
        }
        const previous = before.rows.get(id);
        if (previous !== value) changes.push({ id, before: previous, after: value });
    }
    if (reordered || before.rows.size > after.rows.size)
        for (const [id, value] of before.rows) if (!after.rows.has(id)) changes.push({ id, before: value });
    const fieldsChanged = before.fields !== after.fields;
    if (!changes.length && !reordered && !fieldsChanged) return;
    const entry = {
        changes,
        ...(reordered ? { beforeOrder: [...before.rows.keys()], afterOrder: [...after.rows.keys()] } : {}),
        ...(fieldsChanged ? { beforeFields: before.fields, afterFields: after.fields } : {}),
        bytes: 0,
    };
    entry.bytes = JSON.stringify(entry).length * 2;
    return entry;
}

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
    /** @type {HistoryEntry[]} */
    let undo = [];
    /** @type {HistoryEntry[]} */
    let redo = [];
    /** @type {Snapshot | undefined} */
    let savedSnapshot = capture(document);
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
        if (required(document.layers[layer]).locked) throw Error(L('Layer is locked'));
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
        const before = currentSnapshot;
        const previousSelection = new Set(selection);
        const previousNextId = nextId;
        let entry;
        try {
            mutate();
            refreshDimensions(document, (e) => before.rows.get(e.id) !== snapshotOf(e));
            const snapshot = capture(document);
            entry = difference(before, snapshot);
            if (entry) currentSnapshot = snapshot;
        } catch (error) {
            document = restore(before);
            selection = previousSelection;
            nextId = previousNextId;
            onInvalidate();
            onChange();
            throw error;
        }
        if (entry) {
            undo.push(entry);
            let bytes = undo.reduce((sum, entry) => sum + entry.bytes, 0);
            while (undo.length > HISTORY_LIMIT || bytes > HISTORY_BYTES) {
                const oldest = undo.shift();
                if (!oldest) break;
                bytes -= oldest.bytes;
            }
            redo = [];
            onInvalidate();
        }
        onChange();
    }

    /** @returns {HistoryState} */
    function getHistoryState() {
        return { undo: [...undo], redo: [...redo], nextId };
    }

    /** @param {unknown} value */
    function restoreHistoryState(value) {
        if (!isDrawingHistoryState(value)) return false;
        undo = [...value.undo];
        redo = [...value.redo];
        nextId = value.nextId;
        onInvalidate();
        onChange();
        return true;
    }

    /**
     * @param {boolean} back
     */
    function travel(back) {
        const source = back ? undo : redo;
        const target = back ? redo : undo;
        const entry = source.pop();
        if (!entry) return;
        const rows = new Map(currentSnapshot.rows);
        for (const change of entry.changes) {
            const row = back ? change.before : change.after;
            if (row === undefined) rows.delete(change.id);
            else rows.set(change.id, row);
        }
        const order = back ? entry.beforeOrder : entry.afterOrder;
        currentSnapshot = {
            fields: (back ? entry.beforeFields : entry.afterFields) ?? currentSnapshot.fields,
            rows: order
                ? new Map(
                      order.map((id) => {
                          const row = rows.get(id);
                          if (row === undefined) throw Error(L('Invalid document'));
                          return [id, row];
                      }),
                  )
                : rows,
        };
        document = restore(currentSnapshot);
        target.push(entry);
        onInvalidate();
        selection.clear();
        onRestore();
        onChange();
    }

    /**
     * @param {DrawingDocument} value
     * @param {ImportedDrawing} [drawing]
     * @param {() => void} [prepareView]
     */
    function load(value, drawing, prepareView = () => {}) {
        const snapshot = capture(value);
        const candidate = restore(snapshot);
        const candidateNextId =
            candidate.entities.reduce((max, entity) => Math.max(max, entity.id), drawing?.source.entities.length ?? 0) +
            1;
        if (!Number.isSafeInteger(candidateNextId)) throw Error(L('Invalid document'));
        const previous = { document, imported, nextId, selection, undo, redo, savedSnapshot, currentSnapshot };
        try {
            document = candidate;
            imported = drawing;
            nextId = candidateNextId;
            selection = new Set();
            undo = [];
            redo = [];
            savedSnapshot = currentSnapshot = snapshot;
            onInvalidate();
            prepareView();
        } catch (error) {
            ({ document, imported, nextId, selection, undo, redo, savedSnapshot, currentSnapshot } = previous);
            onInvalidate();
            throw error;
        }
    }

    return {
        get revision() {
            return currentSnapshot;
        },
        get document() {
            return document;
        },
        /** @param {ImportedDrawing} drawing */
        replaceReferences(drawing) {
            imported = drawing;
            currentSnapshot = { ...currentSnapshot };
            savedSnapshot = undefined;
            onInvalidate();
            onChange();
        },
        get imported() {
            return imported;
        },
        get dirty() {
            if (!savedSnapshot) return true;
            if (currentSnapshot === savedSnapshot) return false;
            if (
                currentSnapshot.fields !== savedSnapshot.fields ||
                currentSnapshot.rows.size !== savedSnapshot.rows.size
            )
                return true;
            const keys = savedSnapshot.rows.keys();
            for (const [id, row] of currentSnapshot.rows)
                if (keys.next().value !== id || savedSnapshot.rows.get(id) !== row) return true;
            return false;
        },
        get selection() {
            return selection;
        },
        markSaved: () => {
            savedSnapshot = currentSnapshot;
        },
        markUnsaved: () => {
            savedSnapshot = undefined;
        },
        canRedo,
        canUndo,
        change,
        clearSelection,
        editable,
        entities,
        find,
        getHistoryState,
        load,
        put,
        references,
        remove,
        retained,
        restoreHistoryState,
        selectedEntities,
        selectionCount,
        setSelection,
        totalCount,
        travel,
        visible,
    };
}
