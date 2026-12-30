import { clone } from '../../shared/core/math.js';
import { tagValue } from './dxf-document.js';
import { required } from './required.js';
import { L } from '../i18n.js';

import type {
    DrawingEntity,
    DrawingStore,
    EntityGeometry,
    BlockMember,
    BlockShape,
    PropertyTransfer,
} from '../types.js';

/** @param {DrawingEntity} entity */
export const isMacro = (entity: DrawingEntity) => entity.kind === 'block' && entity.macro === true;
/** @param {DrawingEntity} entity @returns {entity is DrawingEntity & BlockMember} */
export const macroMember = (entity: DrawingEntity): entity is DrawingEntity & BlockMember =>
    Boolean(
        entity.vertices ||
        (['point', 'ellipse', 'spline', 'text', 'hatch', 'block'].includes(entity.kind) && !isMacro(entity)),
    );

/** @param {{store:DrawingStore, entities:EntityGeometry, propertyTransfer:PropertyTransfer}} deps */
export function createMacroCommands({
    store,
    entities,
    propertyTransfer,
}: {
    store: DrawingStore;
    entities: EntityGeometry;
    propertyTransfer: PropertyTransfer;
}) {
    const editing = () => store.document.macroEdit !== undefined;
    /** @param {DrawingEntity[]} selected */
    const canCreate = (selected: DrawingEntity[]) =>
        !editing() && selected.length > 0 && selected.length === store.selectionCount() && selected.every(macroMember);
    /** @param {DrawingEntity[]} selected */
    const canDestroy = (selected: DrawingEntity[]) =>
        !editing() && selected.length > 0 && selected.length === store.selectionCount() && selected.every(isMacro);
    /** @param {DrawingEntity[]} selected */
    function group(selected: DrawingEntity[]) {
        if (!selected.every(macroMember)) throw Error(L('Select geometry or text to create a macro element'));
        const members = selected.map((entity) => {
            propertyTransfer.validate(entity);
            const member = propertyTransfer.detach(clone(entity), entity);
            Reflect.deleteProperty(member, 'id');
            return member as BlockMember;
        });
        const first = required(selected[0]);
        const layer = selected.every((e) => e.layer === first.layer) ? first.layer : '0';
        const macro = {
            kind: 'block',
            macro: true,
            name: 'MC_MACRO_' + crypto.randomUUID().replaceAll('-', ''),
            p: [0, 0],
            scale: 1,
            members,
        } as BlockShape;
        store.remove(selected.map((e) => e.id));
        return store.put(macro, layer);
    }
    function create() {
        const selected = store.selectedEntities();
        if (!canCreate(selected)) throw Error(L('Select geometry or text to create a macro element'));
        store.change(() => store.setSelection([group(selected).id]));
    }
    /** @param {DrawingEntity} reference */
    function expand(reference: DrawingEntity) {
        if (reference.kind !== 'block' || !isMacro(reference) || !store.editable(reference))
            throw Error(L('Select a macro element to destroy'));
        const members = entities.blockMembers(reference);
        const detached = propertyTransfer.detach(clone(reference), reference);
        const attributes = detached.attributeSnapshot?.tags ?? [];
        store.remove([reference.id]);
        return members.map((member) => {
            const snapshot = member.attributeSnapshot;
            if (snapshot) {
                // Preserve effective inherited graphics when INSERT ownership is removed.
                for (const [code, byBlock, byLayer] of [
                    [6, 'BYBLOCK', 'BYLAYER'],
                    [62, '0', '256'],
                    [370, '-2', '-1'],
                ] as const) {
                    const value = tagValue(snapshot.tags, code);
                    if (value?.trim().toUpperCase() === byBlock) {
                        const tag = snapshot.tags.find((t) => t[0] === code);
                        if (tag) tag[1] = tagValue(attributes, code) ?? byLayer;
                        if (code === 62 && !tagValue(snapshot.tags, 420)) {
                            const rgb = tagValue(attributes, 420);
                            if (rgb) snapshot.tags.push([420, rgb]);
                        }
                    }
                }
            }
            return store.put(member, member.layer === '0' ? reference.layer : member.layer);
        });
    }
    function destroy() {
        const selected = store.selectedEntities();
        if (!canDestroy(selected)) throw Error(L('Select a macro element to destroy'));
        store.change(() => store.setSelection(selected.flatMap(expand).map((e) => e.id)));
    }
    function edit() {
        const selected = store.selectedEntities();
        const reference = selected[0];
        if (!canDestroy(selected) || selected.length !== 1 || reference?.kind !== 'block')
            throw Error(L('Select one macro element to edit'));
        store.change(() => {
            const before = store.entities().map((e) => e.id);
            const original = propertyTransfer.detach(clone(reference), reference);
            Reflect.deleteProperty(original, 'id');
            const members = expand(reference).map((e) => e.id);
            store.document.macroEdit = { reference: original, before, members };
            store.setSelection(members);
        });
    }
    function finish() {
        const session = store.document.macroEdit;
        if (!session) return false;
        const before = new Set(session.before),
            members = new Set(session.members);
        const selected = store.entities().filter((e) => macroMember(e) && (members.has(e.id) || !before.has(e.id)));
        if (selected.some((e) => !store.editable(e)) || !store.editable(session.reference))
            throw Error(L('Layer is locked'));
        store.change(() => {
            if (selected.length) {
                const result = group(selected);
                result.layer = session.reference.layer;
                if (session.reference.attributeSnapshot) result.attributeSnapshot = session.reference.attributeSnapshot;
                store.setSelection([result.id]);
            } else store.clearSelection();
            delete store.document.macroEdit;
        });
        return true;
    }
    return { editing, canCreate, canDestroy, create, destroy, edit, finish };
}
