import { relinkCopies } from '../geometry/dimension-links.js';
import type { DrawingEntity, EntityGeometry, DrawingStore } from '../types.js';
import type { Point2 } from '../../types.js';
import { clone } from '../../shared/core/math.js';
import { Geometry as G } from '../geometry/geometry.js';
import { L } from '../i18n.js';

const { add, sub } = G;

type ClipboardKind = 'copy' | 'cut' | 'paste';
type ClipboardMode = 'Copy base point' | 'Cut base point' | 'Paste insertion point';

export const CLIPBOARD_MODES = {
    copy: 'Copy base point',
    cut: 'Cut base point',
    paste: 'Paste insertion point',
} satisfies Record<ClipboardKind, ClipboardMode>;

/**
 * @param {string} mode
 * @returns {ClipboardKind | undefined}
 */
export function clipboardKind(mode: string): ClipboardKind | undefined {
    for (const [kind, modeName] of Object.entries(CLIPBOARD_MODES)) {
        if (mode === modeName) return kind as ClipboardKind;
    }
    return undefined;
}

// Small in-memory clipboard with an explicit base point. Copy and cut only
// commit after the user picks that point; paste places the anchor under the
// insertion point picked by the user.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {EntityGeometry} deps.entities
 * @param {import('../types.js').Pointer} deps.pointer
 * @param {() => string} deps.getActiveLayer
 * @param {import('../types.js').PropertyTransfer} deps.propertyTransfer
 */
export function createClipboard({
    store,
    entities,
    pointer,
    getActiveLayer,
    propertyTransfer,
}: {
    store: DrawingStore;
    entities: EntityGeometry;
    pointer: import('../types.js').Pointer;
    getActiveLayer: () => string;
    propertyTransfer: import('../types.js').PropertyTransfer;
}) {
    /** @type {{ entities: DrawingEntity[], anchor: Point2 } | null} */
    let data: { entities: DrawingEntity[]; anchor: Point2 } | null = null;
    /** @type {{ kind: 'copy' | 'cut', entities: DrawingEntity[], ids: number[], revision: DrawingStore['revision'] } | null} */
    let pending: {
        kind: 'copy' | 'cut';
        entities: DrawingEntity[];
        ids: number[];
        revision: DrawingStore['revision'];
    } | null = null;

    /**
     * @param {ClipboardKind} kind
     */
    function prepare(kind: ClipboardKind) {
        cancelPending();
        if (kind === 'paste') {
            if (!data?.entities.length) throw Error(L('Clipboard is empty'));
            return;
        }
        if (kind === 'cut') {
            const editable = store.selectedEntities();
            if (!editable.length) throw Error(L('Select entities'));
            if (editable.length !== store.selectionCount()) throw Error(L('Cannot cut locked objects'));
        } else {
            const selected = store
                .entities()
                .filter((entity) => store.selection.has(entity.id) && store.visible(entity));
            if (!selected.length) throw Error(L('Select entities'));
            pending = {
                kind,
                entities: selected.map((entity) => propertyTransfer.detach(clone(entity), entity)),
                ids: selected.map((entity) => entity.id),
                revision: store.revision,
            };
            return;
        }
        const selected = store.selectedEntities();
        pending = {
            kind,
            entities: selected.map((entity) => propertyTransfer.detach(clone(entity), entity)),
            ids: selected.map((entity) => entity.id),
            revision: store.revision,
        };
    }

    function cancelPending() {
        pending = null;
    }

    /**
     * @param {ClipboardKind} kind
     * @param {Point2} point
     * @returns {number}
     */
    function pick(kind: ClipboardKind, point: Point2): number {
        if (!point.every(Number.isFinite)) throw Error(L('Coordinates must be finite'));
        if (kind === 'paste') {
            const copied = data;
            if (!copied?.entities.length) throw Error(L('Clipboard is empty'));
            const layer = getActiveLayer();
            const target = store.document.layers[layer];
            if (!target || target.locked || !target.visible) throw Error(L('Choose a visible, unlocked drawing layer'));
            const delta = sub(point, copied.anchor);
            store.change(() => {
                store.clearSelection();
                const ids = new Map();
                /** @type {import('../types.js').DrawingEntity[]} */
                const added: import('../types.js').DrawingEntity[] = [];
                for (const entity of copied.entities) {
                    const copy = entities.transform(entity, (position) => add(position, delta));
                    const created = store.put(copy, layer);
                    added.push(created);
                    ids.set(entity.id, created.id);
                    store.selection.add(created.id);
                }
                relinkCopies(added, ids);
            }, []);
            return copied.entities.length;
        }
        const prepared = pending;
        if (!prepared || prepared.kind !== kind) throw Error(L('Select entities'));
        if (store.revision !== prepared.revision) throw Error(L('Geometry changed; repeat the command'));
        if (kind === 'cut') {
            for (const id of prepared.ids) {
                const entity = store.find(id);
                if (!entity || !store.editable(entity)) throw Error(L('Layer is locked'));
            }
            store.change(() => store.remove(prepared.ids), []);
        }
        data = { entities: prepared.entities, anchor: [point[0], point[1]] };
        pending = null;
        return data.entities.length;
    }

    /** @returns {DrawingEntity[]} */
    function preview(): DrawingEntity[] {
        const copied = data;
        if (!copied?.entities.length || !pointer.mouse) return [];
        const delta = sub(pointer.mouse, copied.anchor);
        return copied.entities.map((entity) => entities.transform(entity, (position) => add(position, delta)));
    }

    return {
        prepare,
        cancelPending,
        pick,
        preview,
        hasClipboard: () => Boolean(data?.entities.length),
        get anchor() {
            return data?.anchor;
        },
    };
}
