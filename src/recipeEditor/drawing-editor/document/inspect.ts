import type { DrawingStore, EntityGeometry } from '../types.js';
// Summarizes the editable document for the webview's inspection mode.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {EntityGeometry} deps.entities
 */
export function createInspector({ store, entities }: { store: DrawingStore; entities: EntityGeometry }) {
    function inspectDocument() {
        const documentEntities = store.entities();
        const retained = store.retained();
        const display = [...documentEntities, ...store.references()];
        const layers = Object.entries(store.document.layers).map(([name, layer]) => {
            const members = documentEntities.filter((entity) => entity.layer === name);
            /** @type {Record<string, number>} */
            const types: Record<string, number> = {};
            for (const entity of members) types[entity.kind] = (types[entity.kind] ?? 0) + 1;
            const native = retained.filter((entity) => entity.layer === name);
            for (const entity of native) types[entity.type] = (types[entity.type] ?? 0) + 1;
            return {
                name,
                count: members.length + native.length,
                types,
                visible: layer.visible,
                locked: layer.locked,
            };
        });
        return {
            entity_count: documentEntities.length + retained.length,
            bounds: display.length ? entities.unionBounds(display) : null,
            layers,
            contour_details: documentEntities
                .filter((entity) => entity.vertices)
                .map((entity) => {
                    const shape = entities.contour(entity);
                    return {
                        id: entity.id,
                        layer: entity.layer,
                        closed: shape.closed,
                        length: shape.length(),
                        ...(shape.closed ? { area: Math.abs(shape.signed_area()) } : {}),
                        bbox: shape.bounds(),
                    };
                }),
            ...(retained.some((item) => item.incomplete)
                ? { incomplete_references: retained.filter((item) => item.incomplete).length }
                : {}),
            ...(retained.length ? { retained_entities: [...new Set(retained.map(({ type }) => type))] } : {}),
        };
    }

    return { inspectDocument };
}
