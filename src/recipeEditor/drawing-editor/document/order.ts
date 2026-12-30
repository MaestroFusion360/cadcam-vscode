import { L } from '../i18n.js';
import { orderedModelEntities } from './dxf-document.js';
import type { DrawingStore } from '../types.js';

/** @param {DrawingStore} store */
export function effectiveOrder(store: DrawingStore) {
    const ids = new Set(store.entities().map((e) => e.id));
    const original = new Set(store.imported?.initial.entities.map((e) => e.id));
    const model = store.imported ? orderedModelEntities(store.imported.source).map((r) => r.id) : [];
    const retained = model.filter((id) => !original.has(id));
    const liveIds = new Set([...retained, ...ids]);
    const order = store.document.drawOrder ?? [...model, ...ids];
    return [...order.filter((id) => liveIds.delete(id)), ...liveIds];
}

/** @param {DrawingStore} store @param {boolean} above */
export function setDrawOrder(store: DrawingStore, above: boolean) {
    const selected = new Set(store.selectedEntities().map((e) => e.id));
    if (!selected.size || selected.size !== store.selectionCount()) throw Error(L('Select editable objects first'));
    // Unrepresented native entities cannot be mixed into the editable canvas order.
    if (
        store.retained().some((e) => e.incomplete || e.orderIncomplete) ||
        store.retained().length !== store.references().length
    )
        throw Error(L('Drawing order requires all objects to be representable'));
    const order = effectiveOrder(store);
    const group = order.filter((id) => selected.has(id));
    const others = order.filter((id) => !selected.has(id));
    const next = above ? [...others, ...group] : [...group, ...others];
    if (next.every((id, i) => id === order[i])) return false;
    store.change(() => {
        const byId = new Map(store.entities().map((e) => [e.id, e]));
        store.document.entities = next.flatMap((id) => {
            const e = byId.get(id);
            return e ? [e] : [];
        });
        store.document.drawOrder = next;
    });
    return true;
}
