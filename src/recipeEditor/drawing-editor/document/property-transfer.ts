import type { DrawingEntity, DrawingStore, DxfAttributeSnapshot, DxfRecord, DxfTag } from '../types.js';
import { ATTRIBUTE_CODES, uniformWidth, tagValue } from './dxf-document.js';
import { required } from './required.js';
import { L } from '../i18n.js';

/**
 * @param {DxfAttributeSnapshot} snapshot
 * @returns {DxfAttributeSnapshot}
 */
function copySnapshot(snapshot: DxfAttributeSnapshot): DxfAttributeSnapshot {
    return { type: snapshot.type, tags: snapshot.tags.map(([code, value]) => [code, value]) };
}

/**
 * @param {DxfRecord} record
 * @returns {DxfAttributeSnapshot}
 */
function snapshotRecord(record: DxfRecord): DxfAttributeSnapshot {
    /** @type {DxfTag[]} */
    const tags: DxfTag[] = [];
    for (const code of ATTRIBUTE_CODES) {
        const value = tagValue(record.tags, code);
        if (value !== undefined) tags.push([code, value]);
    }
    if (record.type === 'LWPOLYLINE') {
        const width = uniformWidth(record.tags);
        if (width) tags.push([43, String(width)]);
    }
    const xdata = record.tags.findIndex(([code]) => code === 1001);
    if (xdata >= 0) for (const [code, value] of record.tags.slice(xdata)) tags.push([code, value]);
    return { type: record.type, tags };
}

// One high-level property transfer path for every command. Ordinary derived
// entities reference the source record; clipboard data snapshots the actual
// attributes because source ids are only meaningful on one sheet.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 */
export function createPropertyTransfer({ store }: { store: DrawingStore }) {
    /**
     * @param {DrawingEntity} entity
     * @returns {{ id: number; record: DxfRecord } | undefined}
     */
    function resolved(entity: DrawingEntity): { id: number; record: DxfRecord } | undefined {
        if (!store.imported) return undefined;
        const id = entity.attributeSourceId ?? entity.id;
        const record = store.imported.source.entities.find((item) => item.id === id);
        return record ? { id, record } : undefined;
    }

    /**
     * @param {DrawingEntity} source
     * @returns {DxfRecord | undefined}
     */
    function sourceRecord(source: DrawingEntity): DxfRecord | undefined {
        if (source.attributeSnapshot) return undefined;
        return resolved(source)?.record;
    }

    /**
     * @param {DrawingEntity} source
     * @returns {DxfAttributeSnapshot | undefined}
     */
    function sourceSnapshot(source: DrawingEntity): DxfAttributeSnapshot | undefined {
        if (source.attributeSnapshot) return copySnapshot(source.attributeSnapshot);
        const record = resolved(source)?.record;
        return record ? snapshotRecord(record) : undefined;
    }

    /**
     * @param {DrawingEntity} source
     * @returns {number}
     */
    function width(source: DrawingEntity): number {
        if (source.attributeSnapshot) {
            return source.attributeSnapshot.type === 'LWPOLYLINE' ? uniformWidth(source.attributeSnapshot.tags) : 0;
        }
        const record = sourceRecord(source);
        return record?.type === 'LWPOLYLINE' ? uniformWidth(record.tags) : 0;
    }

    /**
     * @param {DrawingEntity} source
     */
    function validate(source: DrawingEntity) {
        width(source);
    }

    /**
     * @template {import('../types.js').Shape} T
     * @param {T} target
     * @param {DrawingEntity} source
     * @returns {T}
     */
    function inherit<T extends import('../types.js').Shape>(target: T, source: DrawingEntity): T {
        if (source.attributeSnapshot) {
            target.attributeSnapshot = copySnapshot(source.attributeSnapshot);
            delete target.attributeSourceId;
            return target;
        }
        const resolvedSource = resolved(source);
        if (!resolvedSource) {
            delete target.attributeSourceId;
            delete target.attributeSnapshot;
            return target;
        }
        if (resolvedSource.record.type === 'LWPOLYLINE') uniformWidth(resolvedSource.record.tags);
        target.attributeSourceId = resolvedSource.id;
        delete target.attributeSnapshot;
        return target;
    }

    /**
     * @template {import('../types.js').Shape} T
     * @param {T[]} targets
     * @param {DrawingEntity} source
     * @returns {T[]}
     */
    function inheritMany<T extends import('../types.js').Shape>(targets: T[], source: DrawingEntity): T[] {
        for (const target of targets) inherit(target, source);
        return targets;
    }

    /**
     * Copy the real attributes into the target instead of leaving a source-id
     * reference that could point at another object after a sheet switch.
     * @template {import('../types.js').Shape} T
     * @param {T} target
     * @param {DrawingEntity} source
     * @returns {T}
     */
    function detach<T extends import('../types.js').Shape>(target: T, source: DrawingEntity): T {
        const snapshot = sourceSnapshot(source);
        if (snapshot) target.attributeSnapshot = snapshot;
        else delete target.attributeSnapshot;
        delete target.attributeSourceId;
        return target;
    }

    /**
     * @param {readonly DrawingEntity[]} entities
     * @returns {void}
     */
    function requireCompatible(entities: readonly DrawingEntity[]): void {
        if (entities.length < 2) return;
        const profiles = entities.map((entity) => profile(entity));
        if (profiles.some((item) => item !== profiles[0]))
            throw Error(L('Selected objects have different graphic properties or widths'));
    }

    /**
     * @param {DrawingEntity} entity
     */
    function profile(entity: DrawingEntity) {
        const snapshot = entity.attributeSnapshot;
        const record = snapshot ? undefined : resolved(entity)?.record;
        const tags = snapshot?.tags ?? record?.tags ?? [];
        const type = snapshot?.type ?? record?.type;
        /** @param {number} code @param {number} fallback */
        const number = (code: number, fallback: number) => {
            const value = tagValue(tags, code);
            return value === undefined ? fallback : Number(value);
        };
        /** @param {number} code @returns {number | undefined} */
        const optionalNumber = (code: number): number | undefined => {
            const value = tagValue(tags, code);
            return value === undefined ? undefined : Number(value);
        };
        const xdata = tags.findIndex(([code]) => code === 1001);
        const attributes = {
            layer: (tagValue(tags, 8) ?? entity.layer ?? '0').trim().toLowerCase(),
            linetype: (tagValue(tags, 6) ?? 'BYLAYER').trim().toLowerCase(),
            color: number(62, 256),
            lineweight: number(370, -1),
            ltscale: number(48, 1),
            invisible: number(60, 0),
            trueColor: optionalNumber(420),
            colorName: tagValue(tags, 430)?.trim(),
            transparency: optionalNumber(440),
            thickness: number(39, 0),
            width: type === 'LWPOLYLINE' ? uniformWidth(tags) : 0,
            xdata: xdata < 0 ? [] : tags.slice(xdata),
        };
        return JSON.stringify(attributes);
    }

    /** @param {DrawingEntity} source @returns {import('../types.js').GraphicProperties} */
    function copyProperties(source: DrawingEntity): import('../types.js').GraphicProperties {
        const tags = (sourceSnapshot(source)?.tags ?? []).filter(([code]) => ATTRIBUTE_CODES.includes(code));
        const name = tagValue(tags, 6)?.trim().toUpperCase();
        const definition =
            name &&
            (store.document.linetypes?.[name] ??
                store.imported?.source.linetypeTable?.entries.find(
                    (r) => tagValue(r.tags, 2)?.trim().toUpperCase() === name,
                )?.tags);
        return {
            layer: source.layer,
            layerStyle: { ...required(store.document.layers[source.layer]) },
            tags,
            ...(definition
                ? {
                      linetype: definition
                          .filter(([code]) => ![0, 5, 330, 100].includes(code))
                          .map(([code, value]) => [code, value] as DxfTag),
                  }
                : {}),
        };
    }
    /** @param {DrawingEntity[]} selected @param {import('../types.js').GraphicProperties} properties */
    function pasteProperties(selected: DrawingEntity[], properties: import('../types.js').GraphicProperties) {
        if (!selected.length || selected.some((e) => !store.editable(e)))
            throw Error(L('Select editable objects first'));
        const existing = Object.hasOwn(store.document.layers, properties.layer)
            ? store.document.layers[properties.layer]
            : undefined;
        if (existing && (!existing.visible || existing.locked)) throw Error(L('Layer is locked'));
        store.change(
            () => {
                const name = tagValue(properties.tags, 6)?.trim().toUpperCase();
                if (name && properties.linetype) {
                    store.document.linetypes ??= {};
                    const prior = Object.hasOwn(store.document.linetypes, name)
                        ? store.document.linetypes[name]
                        : store.imported?.source.linetypeTable?.entries
                              .find((r) => tagValue(r.tags, 2)?.trim().toUpperCase() === name)
                              ?.tags.filter(([code]) => ![0, 5, 330, 100].includes(code));
                    if (prior && JSON.stringify(prior) !== JSON.stringify(properties.linetype))
                        throw Error(L('Conflicting line type definitions'));
                    Object.defineProperty(store.document.linetypes, name, {
                        value: properties.linetype,
                        enumerable: true,
                        writable: true,
                        configurable: true,
                    });
                }
                if (!existing)
                    Object.defineProperty(store.document.layers, properties.layer, {
                        value: { ...properties.layerStyle, visible: true, locked: false },
                        enumerable: true,
                        writable: true,
                        configurable: true,
                    });
                for (const entity of selected) {
                    const prior = sourceSnapshot(entity);
                    entity.attributeSnapshot = {
                        type: prior?.type ?? entity.kind,
                        tags: [
                            ...(prior?.tags ?? []).filter(([code]) => !ATTRIBUTE_CODES.includes(code)),
                            ...properties.tags.map(([code, value]) => [code, value] as DxfTag),
                        ],
                    };
                    delete entity.attributeSourceId;
                    entity.layer = properties.layer;
                }
            },
            selected.map((e) => e.id),
        );
    }
    return {
        sourceRecord,
        width,
        validate,
        inherit,
        inheritMany,
        detach,
        requireCompatible,
        copyProperties,
        pasteProperties,
    };
}
