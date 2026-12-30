import { refreshDimensions } from '../geometry/dimension-links.js';
import { required } from '../document/required.js';

type DrawingDocument = import('../types.js').DrawingDocument;
type DrawingEntity = import('../types.js').DrawingEntity;
type Shape = import('../types.js').Shape;
type ImportedDrawing = import('../types.js').ImportedDrawing;

import { L } from '../i18n.js';

const HISTORY_LIMIT = 150;
const HISTORY_BYTES = 32 * 1024 * 1024;

type Snapshot = { fields: string; rows: Map<number, string> };
type EntityChange = import('../types.js').DrawingHistoryChange;
type HistoryEntry = import('../types.js').DrawingHistoryEntry;
type HistoryState = import('../types.js').DrawingHistoryState;

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
/** @param {unknown} value @returns {value is number} */
const isSafeInteger = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
/** @param {unknown} value @returns {value is number[]} */
const isIndexList = (value: unknown): value is number[] => Array.isArray(value) && value.every(isSafeInteger);
/** @param {unknown} value @returns {value is HistoryEntry} */
function isHistoryEntry(value: unknown): value is HistoryEntry {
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
export const isDrawingHistoryState = (value: unknown): value is HistoryState =>
    isRecord(value) &&
    Array.isArray(value.undo) &&
    value.undo.every(isHistoryEntry) &&
    Array.isArray(value.redo) &&
    value.redo.every(isHistoryEntry) &&
    isSafeInteger(value.nextId) &&
    value.nextId > 0;

/** @param {DrawingDocument} value @returns {Snapshot} */
function capture(value: DrawingDocument): Snapshot {
    const rows = new Map();
    for (const entity of value.entities) {
        if (rows.has(entity.id)) throw Error(L('Invalid document'));
        rows.set(entity.id, snapshotOf(entity));
    }
    return { fields: snapshotOf({ ...value, entities: [] }), rows };
}

/** @param {Snapshot} snapshot @returns {DrawingDocument} */
function restore(snapshot: Snapshot): DrawingDocument {
    const value = JSON.parse(snapshot.fields);
    value.entities = Array.from(snapshot.rows.values(), (row) => JSON.parse(row));
    return value;
}

/** @param {Snapshot} before @param {Snapshot} after @returns {HistoryEntry | undefined} */
function difference(before: Snapshot, after: Snapshot): HistoryEntry | undefined {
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
const emptyDocument = (): DrawingDocument => ({ entities: [], layers: { 0: { ...DEFAULT_LAYER } } });
/**
 * @param {unknown} value
 */
const snapshotOf = (value: unknown) =>
    JSON.stringify(value, (_, item) => {
        if (typeof item === 'number' && !Number.isFinite(item)) throw Error(L('Invalid document'));
        return item;
    });

// Owns the drawing document, its selection and the undo/redo timeline. UI
// concerns are delegated through callbacks so command modules never mutate the
// document directly.
/** @param {{onChange?: () => void, onInvalidate?: (entry?: HistoryEntry) => void, onRestore?: () => void}} [callbacks] */
export function createDrawingStore({
    onChange = () => {},
    onInvalidate = () => {},
    onRestore = () => {},
}: { onChange?: () => void; onInvalidate?: (entry?: HistoryEntry) => void; onRestore?: () => void } = {}) {
    let document = emptyDocument();
    /** @type {ImportedDrawing | undefined} */
    let imported: ImportedDrawing | undefined;
    let nextId = 1;
    /** @type {HistoryEntry[]} */
    let undo: HistoryEntry[] = [];
    /** @type {HistoryEntry[]} */
    let redo: HistoryEntry[] = [];
    /** @type {Snapshot | undefined} */
    let savedSnapshot: Snapshot | undefined = capture(document);
    let currentSnapshot = capture(document);
    let revision = {};
    /** @type {Set<(entry?: HistoryEntry) => void>} */
    const listeners: Set<(entry?: HistoryEntry) => void> = new Set();
    /** @param {HistoryEntry} [entry] */
    function invalidate(entry?: HistoryEntry) {
        for (const listener of listeners) listener(entry);
        onInvalidate(entry);
    }
    /** @type {Map<number, number>} */
    let positions: Map<number, number> = new Map();
    /** @type {Set<number>} */
    let linkedDimensions: Set<number> = new Set();
    /** @type {Set<number> | undefined} */
    let touched: Set<number> | undefined;
    let unscopedMutation = false;
    /** @type {Set<number>} */
    let dirtyRows: Set<number> = new Set();
    let dirtyOrder = false;
    /** @type {Set<number>} */
    let selection: Set<number> = new Set();

    const entities = () => document.entities;
    /**
     * @param {number} id
     */
    const find = (id: number) => {
        if (unscopedMutation) return entities().find((entity) => entity.id === id);
        const index = positions.get(id);
        return index === undefined ? undefined : entities()[index];
    };
    /** @param {number} id */
    const position = (id: number) => positions.get(id) ?? -1;
    function rebuildPositions() {
        positions = new Map();
        for (const [index, entity] of entities().entries()) positions.set(entity.id, index);
    }
    /** @param {number} id */
    function updateDimension(id: number) {
        const entity = find(id);
        if (entity?.kind === 'dimension' && entity.sources?.length) linkedDimensions.add(id);
        else linkedDimensions.delete(id);
    }
    function rebuildDimensions() {
        linkedDimensions = new Set();
        for (const entity of entities()) updateDimension(entity.id);
    }
    /** @param {HistoryEntry} entry */
    function updateDirty(entry: HistoryEntry) {
        if (!savedSnapshot) return;
        for (const { id } of entry.changes) {
            if (currentSnapshot.rows.get(id) === savedSnapshot.rows.get(id)) dirtyRows.delete(id);
            else dirtyRows.add(id);
        }
        if (entry.beforeOrder || dirtyOrder) {
            const saved = savedSnapshot.rows.keys();
            dirtyOrder =
                currentSnapshot.rows.size !== savedSnapshot.rows.size ||
                entities().some(({ id }) => saved.next().value !== id);
        }
    }
    /**
     * @param {{ layer: string }} entity
     */
    const visible = (entity: { layer: string }) => document.layers[entity.layer]?.visible !== false;
    /**
     * @param {{ layer: string }} entity
     * @returns {boolean}
     */
    const editable = (entity: { layer: string }): boolean =>
        visible(entity) &&
        !document.layers[entity.layer]?.locked &&
        (!('members' in entity) ||
            !Array.isArray(entity.members) ||
            entity.members.every((member) => membersUnlocked(member)));
    /** @param {{layer:string,members?:import('../types.js').BlockMember[]}} member @returns {boolean} */
    function membersUnlocked(member: { layer: string; members?: import('../types.js').BlockMember[] }): boolean {
        return !document.layers[member.layer]?.locked && (!member.members || member.members.every(membersUnlocked));
    }
    const selectedEntities = () =>
        [...selection]
            .sort((a, b) => position(a) - position(b))
            .flatMap((id) => {
                const entity = find(id);
                return entity && editable(entity) ? [entity] : [];
            });
    const references = () => imported?.references ?? [];
    const retained = () => imported?.retained ?? [];
    const selectionCount = () => selection.size;
    const totalCount = () => entities().length + retained().length;
    const canUndo = () => undo.length > 0;
    const canRedo = () => redo.length > 0;

    /**
     * @param {Iterable<number>} ids
     */
    function setSelection(ids: Iterable<number>) {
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
    function put(entity: Shape, layer: string): DrawingEntity {
        if (!Object.hasOwn(document.layers, layer)) throw Error(L('Invalid layer'));
        if (required(document.layers[layer]).locked) throw Error(L('Layer is locked'));
        if (!Number.isSafeInteger(nextId)) throw Error(L('Invalid document'));
        const created = { ...JSON.parse(snapshotOf(entity)), id: nextId, layer };
        nextId += 1;
        positions.set(created.id, entities().length);
        entities().push(created);
        document.drawOrder?.push(created.id);
        touched?.add(created.id);
        return created;
    }

    /**
     * @param {number[]} ids
     */
    function remove(ids: number[]) {
        const removed = new Set(ids);
        for (const id of removed) {
            const entity = find(id);
            if (entity && !editable(entity)) throw Error(L('Layer is locked'));
            touched?.add(id);
        }
        document.entities = entities().filter((entity) => !removed.has(entity.id));
        if (document.drawOrder) document.drawOrder = document.drawOrder.filter((id) => !removed.has(id));
        rebuildPositions();
        for (const id of ids) selection.delete(id);
    }

    /**
     * Journal the IDs that a command mutates directly. put/remove register their
     * own IDs. The unscoped form also supports arbitrary document/order edits.
     * @param {() => void} mutate
     * @param {Iterable<number>} [ids]
     */
    function change(mutate: () => void, ids?: Iterable<number>) {
        const before = currentSnapshot;
        const previousSelection = new Set(selection);
        const previousNextId = nextId;
        touched = ids === undefined ? undefined : new Set(ids);
        unscopedMutation = touched === undefined;
        let entry;
        try {
            mutate();
            unscopedMutation = false;
            if (touched) {
                const changed = touched;
                const candidates = new Set([...linkedDimensions, ...changed]);
                refreshDimensions(document, (e) => changed.has(e.id) && before.rows.get(e.id) !== snapshotOf(e), {
                    candidates: [...candidates].flatMap((id) => {
                        const entity = find(id);
                        return entity ? [entity] : [];
                    }),
                    find,
                    onUpdate: (e) => changed.add(e.id),
                });
                /** @type {EntityChange[]} */
                let changes: EntityChange[] = [];
                for (const id of changed) {
                    const entity = find(id);
                    const previous = before.rows.get(id);
                    const after = entity ? snapshotOf(entity) : undefined;
                    if (previous !== after) changes.push({ id, before: previous, after });
                }
                const fields = snapshotOf({ ...document, entities: [] });
                if (changes.length || fields !== before.fields) {
                    // Retain explicit ordering only for deletions that cannot be
                    // replayed as trimming a suffix followed by appends.
                    const removed = changes.filter((item) => item.after === undefined);
                    let order;
                    if (removed.length) {
                        const beforeOrder = [...before.rows.keys()];
                        const afterOrder = entities().map(({ id }) => id);
                        const suffix =
                            afterOrder.length === beforeOrder.length - removed.length &&
                            afterOrder.every((id, index) => id === beforeOrder[index]);
                        if (suffix) {
                            const byId = new Map(removed.map((change) => [change.id, change]));
                            changes = [
                                ...changes.filter((item) => item.after !== undefined),
                                ...beforeOrder.slice(afterOrder.length).map((id) => required(byId.get(id))),
                            ];
                        } else order = { beforeOrder, afterOrder };
                    }
                    entry = {
                        changes,
                        ...order,
                        ...(fields !== before.fields ? { beforeFields: before.fields, afterFields: fields } : {}),
                        bytes: 0,
                    };
                    entry.bytes = JSON.stringify(entry).length * 2;
                    for (const item of changes) {
                        if (item.after === undefined) before.rows.delete(item.id);
                        else before.rows.set(item.id, item.after);
                    }
                    currentSnapshot = { fields, rows: before.rows };
                }
                for (const id of changed) updateDimension(id);
            } else {
                rebuildPositions();
                refreshDimensions(document, (e) => before.rows.get(e.id) !== snapshotOf(e));
                const snapshot = capture(document);
                entry = difference(before, snapshot);
                if (entry) currentSnapshot = snapshot;
                rebuildDimensions();
            }
        } catch (error) {
            unscopedMutation = false;
            document = restore(before);
            rebuildPositions();
            rebuildDimensions();
            selection = previousSelection;
            nextId = previousNextId;
            invalidate();
            onChange();
            throw error;
        } finally {
            touched = undefined;
            unscopedMutation = false;
        }
        if (entry) {
            revision = {};
            updateDirty(entry);
            undo.push(entry);
            let bytes = undo.reduce((sum, entry) => sum + entry.bytes, 0);
            while (undo.length > HISTORY_LIMIT || bytes > HISTORY_BYTES) {
                const oldest = undo.shift();
                if (!oldest) break;
                bytes -= oldest.bytes;
            }
            redo = [];
            invalidate(entry);
        }
        onChange();
    }

    /** @returns {HistoryState} */
    function getHistoryState(): HistoryState {
        return { undo: [...undo], redo: [...redo], nextId };
    }

    /** @param {unknown} value */
    function restoreHistoryState(value: unknown) {
        if (!isDrawingHistoryState(value)) return false;
        undo = [...value.undo];
        redo = [...value.redo];
        nextId = value.nextId;
        invalidate();
        onChange();
        return true;
    }

    /**
     * @param {boolean} back
     */
    function travel(back: boolean) {
        const source = back ? undo : redo;
        const target = back ? redo : undo;
        const entry = source.at(-1);
        if (!entry) return;
        const order = back ? entry.beforeOrder : entry.afterOrder;
        const fields = back ? entry.beforeFields : entry.afterFields;
        // Parse and validate every changed row before modifying the document.
        const updates = entry.changes.map((item) => {
            const row = back ? item.before : item.after;
            return {
                id: item.id,
                row,
                entity: row === undefined ? undefined : (JSON.parse(row) as DrawingEntity),
            };
        });
        const metadata = fields === undefined ? undefined : JSON.parse(fields);
        const removed = new Set(updates.filter((item) => item.entity === undefined).map((item) => item.id));
        if (order) {
            const additions = new Map(updates.map((item) => [item.id, item.entity]));
            const reordered = order.map((id) => required(additions.has(id) ? additions.get(id) : find(id)));
            document.entities = reordered;
            rebuildPositions();
        } else {
            for (const { id, entity } of updates) {
                if (!entity) continue;
                const index = positions.get(id);
                if (index === undefined) {
                    positions.set(id, entities().length);
                    entities().push(entity);
                } else entities()[index] = entity;
            }
            if (removed.size) {
                document.entities = entities().filter((entity) => !removed.has(entity.id));
                rebuildPositions();
            }
        }
        for (const { id, row } of updates) {
            if (row === undefined) currentSnapshot.rows.delete(id);
            else currentSnapshot.rows.set(id, row);
            updateDimension(id);
        }
        if (order) {
            const rows = new Map();
            for (const id of order) rows.set(id, required(currentSnapshot.rows.get(id)));
            currentSnapshot.rows = rows;
        }
        if (fields !== undefined) {
            document = { ...metadata, entities: entities() };
            currentSnapshot.fields = fields;
        }
        source.pop();
        target.push(entry);
        revision = {};
        updateDirty(entry);
        invalidate(entry);
        selection.clear();
        onRestore();
        onChange();
    }

    /**
     * @param {DrawingDocument} value
     * @param {ImportedDrawing} [drawing]
     * @param {() => void} [prepareView]
     */
    function load(value: DrawingDocument, drawing?: ImportedDrawing, prepareView: () => void = () => {}) {
        const snapshot = capture(value);
        const candidate = restore(snapshot);
        const candidateNextId =
            candidate.entities.reduce((max, entity) => Math.max(max, entity.id), drawing?.source.entities.length ?? 0) +
            1;
        if (!Number.isSafeInteger(candidateNextId)) throw Error(L('Invalid document'));
        const previous = {
            document,
            imported,
            nextId,
            selection,
            undo,
            redo,
            savedSnapshot,
            currentSnapshot,
            revision,
            positions,
            linkedDimensions,
            dirtyRows,
            dirtyOrder,
        };
        try {
            document = candidate;
            imported = drawing;
            nextId = candidateNextId;
            selection = new Set();
            undo = [];
            redo = [];
            currentSnapshot = snapshot;
            savedSnapshot = { ...snapshot, rows: new Map(snapshot.rows) };
            revision = {};
            dirtyRows = new Set();
            dirtyOrder = false;
            rebuildPositions();
            rebuildDimensions();
            invalidate();
            prepareView();
        } catch (error) {
            ({
                document,
                imported,
                nextId,
                selection,
                undo,
                redo,
                savedSnapshot,
                currentSnapshot,
                revision,
                positions,
                linkedDimensions,
                dirtyRows,
                dirtyOrder,
            } = previous);
            invalidate();
            throw error;
        }
    }

    return {
        /** @param {(entry?: HistoryEntry) => void} listener */
        subscribe(listener: (entry?: HistoryEntry) => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        get revision() {
            return revision;
        },
        get document() {
            return document;
        },
        /** @param {ImportedDrawing} drawing */
        replaceReferences(drawing: ImportedDrawing) {
            imported = drawing;
            revision = {};
            savedSnapshot = undefined;
            invalidate();
            onChange();
        },
        get imported() {
            return imported;
        },
        get dirty() {
            return (
                !savedSnapshot || dirtyRows.size > 0 || dirtyOrder || currentSnapshot.fields !== savedSnapshot.fields
            );
        },
        get selection() {
            return selection;
        },
        markSaved: () => {
            savedSnapshot = { ...currentSnapshot, rows: new Map(currentSnapshot.rows) };
            dirtyRows.clear();
            dirtyOrder = false;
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
        position,
        /** @param {number} id */
        entitySnapshot: (id: number) => currentSnapshot.rows.get(id),
        /** @param {number} id */
        touch: (id: number) => touched?.add(id),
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
