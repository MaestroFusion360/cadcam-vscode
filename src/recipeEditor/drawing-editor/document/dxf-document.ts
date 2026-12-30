import { required } from '../document/required.js';

type DxfTag = import('../types.js').DxfTag;
type DxfRecord = import('../types.js').DxfRecord;
type DxfBlock = import('../types.js').DxfBlock;
type OutputDxfTag = import('../types.js').OutputDxfTag;
type DrawingDocument = import('../types.js').DrawingDocument;
type DrawingEntity = import('../types.js').DrawingEntity;
type Layer = import('../types.js').Layer;

import { L } from '../i18n.js';
import { layout, get, kind } from '../sheets/dxf-layout.js';
import { annotationApp } from './annotation-data.js';
import { dxfTags, tagValue } from './dxf-tags.js';

export { dxfTags, tagValue };

/**
 * @param {OutputDxfTag} tag
 * @param {number} code
 * @param {string} word
 */
const isTag = ([key, value]: OutputDxfTag, code: number, word: string) => key === code && String(value).trim() === word;

/**
 * @param {DxfTag[]} tags
 * @param {string} name
 */
function section(tags: DxfTag[], name: string) {
    const marker = tags.findIndex(
        (tag, index) => isTag(tag, 0, 'SECTION') && tags[index + 1] && isTag(required(tags[index + 1]), 2, name),
    );
    if (marker < 0) return undefined;
    const start = marker + 2;
    const end = tags.findIndex((tag, index) => index >= start && isTag(tag, 0, 'ENDSEC'));
    if (end < 0) throw Error(`Incomplete DXF section: ${name}.`);
    return { start, end };
}

/**
 * @param {DxfTag[]} tags
 * @param {{ start: number, end: number }} range
 * @returns {DxfRecord[]}
 */
function records(tags: DxfTag[], { start, end }: { start: number; end: number }): DxfRecord[] {
    const list = [];
    for (let index = start; index < end;) {
        if (required(tags[index])[0] !== 0) {
            index += 1;
            continue;
        }
        let next = index + 1;
        while (next < end && required(tags[next])[0] !== 0) next += 1;
        list.push({ start: index, end: next, type: required(tags[index])[1].trim(), tags: tags.slice(index, next) });
        index = next;
    }
    return list;
}

/**
 * @param {string} text
 */
export function readDxfDocument(text: string) {
    const tags = dxfTags(text);
    const header = section(tags, 'HEADER');
    const variables = header ? tags.slice(header.start, header.end) : [];
    const unitIndex = variables.findIndex((tag) => isTag(tag, 9, '$INSUNITS'));
    const units =
        unitIndex >= 0 && variables[unitIndex + 1]?.[0] === 70 ? Number(required(variables[unitIndex + 1])[1]) : 4;
    const entitiesSection = section(tags, 'ENTITIES');
    if (!entitiesSection) throw Error(L('No DXF entities section.'));
    const entities = records(tags, entitiesSection).map((record, index) => ({ ...record, id: index + 1 }));
    const tablesSection = section(tags, 'TABLES');
    const tables = tablesSection ? records(tags, tablesSection) : [];
    /**
     * @param {string} name
     */
    const table = (name: string) => {
        const start = tables.findIndex((item) => item.type === 'TABLE' && tagValue(item.tags, 2)?.trim() === name);
        const end = tables.findIndex((item, index) => index > start && item.type === 'ENDTAB');
        if (start >= 0 && end >= 0)
            return {
                header: required(tables[start]),
                entries: tables.slice(start + 1, end),
                end: required(tables[end]).start,
            };
    };
    const blocksSection = section(tags, 'BLOCKS');
    /** @type {Map<string, DxfBlock>} */
    const blocks: Map<string, DxfBlock> = new Map();
    /** @type {DxfBlock | undefined} */
    let active: DxfBlock | undefined;
    for (const item of blocksSection ? records(tags, blocksSection) : []) {
        if (item.type === 'BLOCK') {
            const name = tagValue(item.tags, 2)?.trim().toUpperCase();
            active = {
                base: [Number(tagValue(item.tags, 10) ?? 0), Number(tagValue(item.tags, 20) ?? 0)],
                entities: [],
            };
            if (name) blocks.set(name, active);
        } else if (item.type === 'ENDBLK') active = undefined;
        else active?.entities.push(item);
    }
    return {
        tags,
        units: Number.isSafeInteger(units) && units >= 0 ? units : 4,
        entities,
        entitiesSection,
        tablesSection,
        layerTable: table('LAYER'),
        styleTable: table('STYLE'),
        textStyles: new Map(
            (table('STYLE')?.entries ?? []).map(({ tags }) => [
                tagValue(tags, 2)?.trim().toUpperCase(),
                {
                    font: tagValue(tags, 3)?.trim(),
                    width: Number(tagValue(tags, 41) ?? 1),
                    oblique: Number(tagValue(tags, 51) ?? 0),
                },
            ]),
        ),
        blockTable: table('BLOCK_RECORD'),
        linetypeTable: table('LTYPE'),
        objects: section(tags, 'OBJECTS') ? records(tags, required(section(tags, 'OBJECTS'))) : [],
        appidTable: table('APPID'),
        blocksSection,
        blocks,
    };
}

/**
 * @param {{ tags: DxfTag[] }} record
 */
export const isModelEntity = ({ tags }: { tags: DxfTag[] }) =>
    Number(tagValue(tags, 67) ?? 0) === 0 && (tagValue(tags, 410)?.trim().toUpperCase() ?? 'MODEL') === 'MODEL';

/** @param {ReturnType<typeof readDxfDocument>} source */
export function orderedModelEntities(source: ReturnType<typeof readDxfDocument>) {
    const model = source.entities.filter(isModelEntity);
    const owner = tagValue(
        source.blockTable?.entries.find((r) => tagValue(r.tags, 2)?.trim().toUpperCase() === '*MODEL_SPACE')?.tags ??
            [],
        5,
    );
    const table =
        owner &&
        source.objects.find(
            (r) =>
                r.type === 'SORTENTSTABLE' &&
                r.tags
                    .filter(([code]) => code === 330)
                    .at(-1)?.[1]
                    .trim() === owner.trim(),
        );
    if (!table) return model;
    const rank = new Map();
    for (let i = 0; i < table.tags.length - 1; i++) {
        const member = required(table.tags[i]);
        const value = required(table.tags[i + 1]);
        if (member[0] === 331 && value[0] === 5) rank.set(member[1].trim(), value[1].trim());
    }
    const key = (/** @type {DxfRecord} */ r: DxfRecord) => {
        const value = tagValue(r.tags, 5)?.trim() ?? '0';
        const sort = rank.get(value) ?? value;
        return /^[a-f0-9]+$/i.test(sort) ? (sort === '0' ? 0x10000000000000000n : BigInt('0x' + sort)) : 0n;
    };
    return model.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

/**
 * @param {OutputDxfTag[]} tags
 * @param {number} code
 * @param {string | number | undefined} value
 * @param {number} after
 */
function setTag(tags: OutputDxfTag[], code: number, value: string | number | undefined, after: number) {
    const index = tags.findIndex(([key]) => key === code);
    if (index >= 0) tags[index] = [code, String(value)];
    else {
        const position = tags.findIndex(([key]) => key === after);
        tags.splice(position < 0 ? 1 : position + 1, 0, [code, String(value)]);
    }
}

/**
 * @param {Partial<DrawingEntity>} before
 * @param {Partial<DrawingEntity>} after
 */
function sameGeometry(before: Partial<DrawingEntity>, after: Partial<DrawingEntity>) {
    /** @type {Partial<DrawingEntity>} */
    const original: Partial<DrawingEntity> = { ...before };
    /** @type {Partial<DrawingEntity>} */
    const edited: Partial<DrawingEntity> = { ...after };
    delete original.layer;
    delete edited.layer;
    return JSON.stringify(original) === JSON.stringify(edited);
}

/**
 * @param {DrawingEntity | undefined} before
 * @param {DrawingEntity} after
 */
function dimensionLabelOnly(before: DrawingEntity | undefined, after: DrawingEntity) {
    if (before?.kind !== 'dimension' || !before.annotation) return false;
    const original = { ...before };
    const edited = { ...after };
    delete original.tolerance;
    delete original.override;
    delete edited.tolerance;
    delete edited.override;
    return sameGeometry(original, edited);
}

/**
 * @param {readonly DxfTag[]} original
 * @param {readonly DxfTag[]} generated
 * @returns {DxfTag[]}
 */
function replaceDimensionLabel(original: readonly DxfTag[], generated: readonly DxfTag[]): DxfTag[] {
    /** @type {DxfTag[]} */
    const tags: DxfTag[] = [];
    for (const [code, value] of original) tags.push([code, value]);
    setTag(tags, 1, tagValue(generated, 1), 71);
    /** @param {DxfTag} tag */
    const app = ([code, name]: DxfTag) => code === 1001 && name.trim() === annotationApp;
    const from = tags.findIndex(app);
    const end = tags.findIndex(([code], index) => index > from && code === 1001);
    const start = generated.findIndex(app);
    if (from >= 0 && start >= 0) tags.splice(from, (end < 0 ? tags.length : end) - from, ...generated.slice(start));
    const styleStart = tags.findIndex(([code, value]) => code === 1000 && value.trim() === 'DSTYLE');
    let styleEnd = tags.findIndex(
        ([code, value], index) => index > styleStart && code === 1002 && value.trim() === '}',
    );
    if (styleStart >= 0 && styleEnd > styleStart) {
        const generatedStyle = generated.findIndex(([code, value]) => code === 1000 && value === 'DSTYLE');
        for (const option of [47, 48, 71, 72, 146]) {
            /** @param {DxfTag} tag */
            const key = ([code, value]: DxfTag) => code === 1070 && Number(value) === option;
            const replacement = generated.findIndex((tag, index) => index > generatedStyle && key(tag));
            const existing = tags.findIndex((tag, index) => index > styleStart && index < styleEnd && key(tag));
            if (existing >= 0) tags[existing + 1] = required(generated[replacement + 1]);
            else {
                tags.splice(styleEnd, 0, ...generated.slice(replacement, replacement + 2));
                styleEnd += 2;
            }
        }
    }
    return tags;
}

/** DXF AcDbEntity attributes carried with copied and derived geometry. */
export const ATTRIBUTE_CODES = [6, 39, 48, 60, 62, 370, 420, 430, 440];

/**
 * @param {DxfTag[]} tags
 */
export function uniformWidth(tags: DxfTag[]) {
    const width = Number(tagValue(tags, 43));
    if (width) return width;
    /** @type {number[][]} */
    const widths: number[][] = [];
    for (const [code, value] of tags) {
        if (code === 10) widths.push([0, 0]);
        if ((code === 40 || code === 41) && widths.length) required(widths.at(-1))[code - 40] = Number(value);
    }
    if (!(Number(tagValue(tags, 70)) & 1)) widths.pop();
    const values = new Set(widths.flat());
    if (values.size > 1) throw Error(L('Variable polyline widths cannot be preserved by this operation'));
    return values.values().next().value ?? 0;
}

/**
 * @param {OutputDxfTag[]} tags
 */
function serialize(tags: OutputDxfTag[]) {
    let text = tags.map(([code, value]) => `${code}\n${value}\n`).join('');
    const version = tags.findIndex((tag) => isTag(tag, 9, '$ACADVER'));
    // The extension stages UTF-8. Legacy DXF stores Unicode through DXF escapes.
    if (version < 0 || String(required(tags[version + 1])[1]).trim() < 'AC1021') {
        text = text.replace(
            /[\u0080-\uffff]/g,
            (char) => `\\U+${char.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`,
        );
    }
    return text;
}

/**
 * @param {{ tags: DxfTag[] }} document
 */
export const originalDxfText = ({ tags }: { tags: DxfTag[] }) => serialize(tags);

/**
 * @param {readonly DxfTag[]} tags
 * @returns {DxfTag[][]}
 */
function xdataGroups(tags: readonly DxfTag[]): DxfTag[][] {
    /** @type {DxfTag[][]} */
    const groups: DxfTag[][] = [];
    let start = -1;
    for (let index = 0; index < tags.length; index++) {
        if (required(tags[index])[0] !== 1001) continue;
        if (start >= 0) groups.push(tags.slice(start, index));
        start = index;
    }
    if (start >= 0) groups.push(tags.slice(start));
    return groups;
}

/**
 * @param {ReturnType<typeof readDxfDocument>} source
 * @param {DrawingDocument} initial
 * @param {DrawingDocument} current
 * @param {(entities: DrawingEntity[], layers: Record<string, Layer>,handles?:Map<number,string>) => string} encode
 */
export function mergeDxfDrawing(
    source: ReturnType<typeof readDxfDocument>,
    initial: DrawingDocument,
    current: DrawingDocument,
    encode: (entities: DrawingEntity[], layers: Record<string, Layer>, handles?: Map<number, string>) => string,
) {
    let modern = false;
    const originals = new Map(source.entities.map((record) => [record.id, record]));
    const { tags, entities, entitiesSection, layerTable, tablesSection, blockTable, appidTable, blocksSection } =
        source;
    /** @type {Map<number, { end: number, tags: OutputDxfTag[] }>} */
    const replacements: Map<number, { end: number; tags: OutputDxfTag[] }> = new Map();
    /**
     * @param {number} index
     * @param {OutputDxfTag[]} extra
     */
    const insert = (index: number, extra: OutputDxfTag[]) => {
        const change = replacements.get(index);
        replacements.set(index, { end: change?.end ?? index, tags: [...(change?.tags ?? []), ...extra] });
    };
    const before = new Map(initial.entities.map((entity) => [entity.id, entity]));
    const after = new Map(current.entities.map((entity) => [entity.id, entity]));
    const owner = entities.find((record) => isModelEntity(record) && tagValue(record.tags, 330));
    const modelOwner = owner && tagValue(owner.tags, 330);
    let handle = 0x100n;
    for (const [code, value] of tags) {
        if ((code !== 5 && code !== 105) || !/^[\da-f]+$/i.test(value.trim())) continue;
        const parsed = BigInt(`0x${value.trim()}`);
        if (parsed >= handle) handle = parsed + 1n;
    }
    const nextHandle = () => (handle++).toString(16).toUpperCase();
    const handles = new Map();
    for (const e of current.entities) {
        const old = originals.get(e.id);
        if (!old) handles.set(e.id, nextHandle());
        else {
            const key = tagValue(old.tags, 5);
            if (key) handles.set(e.id, key);
        }
    }
    const blockNames = new Set(source.blocks.keys());
    for (const record of blockTable?.entries ?? []) {
        const name = tagValue(record.tags, 2)?.trim().toUpperCase();
        if (name) blockNames.add(name);
    }
    /** @type {DxfTag[][]} */
    const newBlockRecords: DxfTag[][] = [];
    /** @type {DxfTag[]} */
    const newBlocks: DxfTag[] = [];
    /** @type {OutputDxfTag[]} */
    const newTables: OutputDxfTag[] = [];
    let blockIndex = 0;
    /** @type {Map<string, DxfRecord>} */
    const addedStyles: Map<string, DxfRecord> = new Map();
    /** @type {ReturnType<typeof readDxfDocument>["appidTable"]} */
    let addedAppId: ReturnType<typeof readDxfDocument>['appidTable'];
    /**
     * @param {DrawingEntity} entity
     * @param {DxfRecord & { id: number }} [record]
     */
    const entityTags = (entity: DrawingEntity, record?: DxfRecord & { id: number }) => {
        const generated = readDxfDocument(encode([entity], {}, handles));
        if (
            generated.entities.some((e) =>
                ['XLINE', 'LWPOLYLINE', 'ELLIPSE', 'SPLINE', 'HATCH', 'MTEXT'].includes(e.type),
            )
        )
            modern = true;
        for (const entry of generated.styleTable?.entries ?? []) {
            const name = tagValue(entry.tags, 2)?.trim().toUpperCase();
            if (name && !source.textStyles.has(name)) addedStyles.set(name, entry);
        }
        if (
            generated.appidTable &&
            !appidTable?.entries.some(({ tags }) => tagValue(tags, 2)?.trim() === annotationApp)
        )
            addedAppId ??= generated.appidTable;
        if (generated.blockTable && entity.kind === 'block') {
            if (!generated.blocksSection) throw Error(L('Invalid document'));
            const definitions = records(generated.tags, generated.blocksSection);
            for (const blockRecord of generated.blockTable.entries) {
                const name = required(tagValue(blockRecord.tags, 2));
                const key = name.toUpperCase();
                if (blockNames.has(key)) {
                    if (
                        key === entity.name.toUpperCase() &&
                        source.blocks.has(key) &&
                        !initial.entities.some((e) => e.kind === 'block' && e.name.toUpperCase() === key) &&
                        !initial.entities.some(
                            (e) =>
                                e.kind === 'block' &&
                                e.members.some((m) => m.kind === 'block' && m.name.toUpperCase() === key),
                        )
                    )
                        throw Error(L('Conflicting block definitions'));
                    continue;
                }
                const first = definitions.findIndex(
                    (r) => r.type === 'BLOCK' && tagValue(r.tags, 2)?.toUpperCase() === key,
                );
                const last = definitions.findIndex((r, i) => i > first && r.type === 'ENDBLK');
                if (first < 0 || last < 0) throw Error(L('Invalid document'));
                blockNames.add(key);
                const owner = nextHandle();
                setTag(blockRecord.tags, 5, owner, 0);
                newBlockRecords.push(blockRecord.tags);
                for (const member of definitions.slice(first, last + 1)) {
                    setTag(member.tags, 5, nextHandle(), 0);
                    setTag(member.tags, 330, owner, 5);
                    newBlocks.push(...member.tags);
                }
            }
        } else if (generated.blockTable) {
            const original = record && before.get(record.id);
            const sameDimension = dimensionLabelOnly(original, entity);
            const candidate = required(generated.entities[0]);
            const originalName = record ? tagValue(record.tags, 2)?.trim().toUpperCase() : undefined;
            const originalBlock = sameDimension && originalName ? source.blocks.get(originalName) : undefined;
            const prefix =
                candidate.type === 'DIMENSION'
                    ? '*D'
                    : entity.kind === 'hatch' && entity.pattern === 'gost_wood'
                      ? 'MC_HATCH_'
                      : entity.kind === 'symbol' && entity.family === 'macro'
                        ? 'MC_MACRO_' + entity.parameters.tool.toUpperCase() + '_'
                        : 'MC_MACRO_LEADER_';
            let name;
            if (entity.kind === 'block') name = entity.name;
            else {
                do name = prefix + ++blockIndex;
                while (blockNames.has(name));
            }
            blockNames.add(name.toUpperCase());
            const blockRecord = required(generated.blockTable.entries[0]);
            const owner = nextHandle();
            setTag(blockRecord.tags, 5, owner, 0);
            setTag(blockRecord.tags, 2, name, 100);
            newBlockRecords.push(blockRecord.tags);
            if (!generated.blocksSection) throw Error(L('Invalid document'));
            let members = records(generated.tags, generated.blocksSection);
            if (originalBlock) {
                if (!record) throw Error(L('Invalid document'));
                const label = members.find(({ type }) => type === 'MTEXT');
                if (!label) throw Error(L('Invalid document'));
                const originalStyle = originalBlock.entities.find(({ type }) => type === 'MTEXT' || type === 'TEXT');
                if (originalStyle && tagValue(originalStyle.tags, 7))
                    setTag(label.tags, 7, tagValue(originalStyle.tags, 7), 8);
                const content = originalBlock.entities
                    .filter(
                        ({ type, tags }) =>
                            type !== 'TEXT' &&
                            type !== 'MTEXT' &&
                            (type !== 'INSERT' || !tagValue(tags, 2)?.trim().startsWith('MC_SYMBOL_INLINE_')),
                    )
                    .map((item) => ({ ...item, tags: [...item.tags] }));
                members = [required(members[0]), ...content, label, required(members[members.length - 1])];
                candidate.tags = replaceDimensionLabel(record.tags, candidate.tags);
            }
            for (const block of members) {
                setTag(block.tags, 5, nextHandle(), 0);
                setTag(block.tags, 330, owner, 5);
                if (block.type === 'BLOCK') {
                    setTag(block.tags, 2, name, 100);
                    setTag(block.tags, 3, name, 30);
                }
                newBlocks.push(...block.tags);
            }
            setTag(candidate.tags, 2, name, candidate.type === 'DIMENSION' ? 280 : 100);
        }
        return generated.entities.flatMap(({ tags }, index) => {
            const oldHandle = index === 0 && record ? tagValue(record.tags, 5) : undefined;
            setTag(tags, 5, oldHandle ?? (index === 0 ? handles.get(entity.id) : undefined) ?? nextHandle(), 0);
            if (modelOwner) setTag(tags, 330, modelOwner, 5);
            const attributes = entity.attributeSnapshot ?? record ?? originals.get(entity.attributeSourceId ?? -1);
            if (attributes && index === 0) {
                if (attributes.type === 'LWPOLYLINE' && tagValue(tags, 0) === 'LWPOLYLINE') {
                    const width = uniformWidth(attributes.tags);
                    if (width) setTag(tags, 43, width, 70);
                }
                for (const code of ATTRIBUTE_CODES) {
                    if (entity.centerline && (code === 6 || code === 420)) continue;
                    const value = tagValue(attributes.tags, code);
                    if (value !== undefined) setTag(tags, code, value, 8);
                }
                const apps = new Set(
                    tags.filter(([code]) => code === 1001).map(([, value]) => String(value).trim().toUpperCase()),
                );
                for (const group of xdataGroups(attributes.tags)) {
                    const app = String(required(group[0])[1]).trim().toUpperCase();
                    if (apps.has(app)) continue;
                    tags.push(...group);
                    apps.add(app);
                }
            }
            return tags;
        });
    };
    for (const record of entities) {
        const old = before.get(record.id);
        if (!old) continue;
        const edited = after.get(record.id);
        if (!edited) replacements.set(record.start, { end: record.end, tags: [] });
        else if (edited.kind === 'dimension' && edited.annotation && edited.annotation.extension_lines === undefined) {
            replacements.set(record.start, { end: record.end, tags: entityTags(edited, record) });
        } else if (sameGeometry(old, edited)) {
            if (old.layer === edited.layer) continue;
            const tags = [...record.tags];
            setTag(tags, 8, edited.layer, 100);
            replacements.set(record.start, { end: record.end, tags });
        } else if (
            old.kind === 'text' &&
            edited.kind === 'text' &&
            sameGeometry({ ...old, p: edited.p }, edited) &&
            (record.type === 'TEXT' || record.type === 'MTEXT')
        ) {
            const dx = edited.p[0] - old.p[0],
                dy = edited.p[1] - old.p[1];
            const tags = record.tags.map(([code, value]) => [code, value] as DxfTag);
            for (const [code, delta] of (record.type === 'TEXT'
                ? [
                      [10, dx],
                      [20, dy],
                      [11, dx],
                      [21, dy],
                  ]
                : [
                      [10, dx],
                      [20, dy],
                  ]) as [number, number][]) {
                const value = tagValue(tags, code);
                if (value !== undefined && delta !== 0) setTag(tags, code, Number(value) + delta, 100);
            }
            if (old.layer !== edited.layer) setTag(tags, 8, edited.layer, 100);
            replacements.set(record.start, { end: record.end, tags });
        } else replacements.set(record.start, { end: record.end, tags: entityTags(edited, record) });
    }
    const fresh = current.entities.filter(({ id }) => !before.has(id)).flatMap((entity) => entityTags(entity));
    if (fresh.length) insert(entitiesSection.end, fresh);

    const knownLayers = new Set();
    for (const record of layerTable?.entries ?? []) {
        const name = tagValue(record.tags, 2)?.trim();
        if (!name) continue;
        knownLayers.add(name);
        const old = initial.layers[name];
        const edited = current.layers[name];
        if (!old || !edited || JSON.stringify(old) === JSON.stringify(edited)) continue;
        const tags = [...record.tags];
        if (old.locked !== edited.locked) {
            const flags = Number(tagValue(tags, 70) ?? 0);
            setTag(tags, 70, edited.locked ? flags | 4 : flags & ~4, 2);
        }
        if (old.visible !== edited.visible) {
            const color = Math.abs(Number(tagValue(tags, 62) || 7));
            const flags = Number(tagValue(tags, 70) ?? 0);
            setTag(tags, 62, edited.visible ? color : -color, 70);
            if (edited.visible) setTag(tags, 70, flags & ~1, 2);
        }
        if (old.color !== edited.color) setTag(tags, 420, parseInt(edited.color.slice(1), 16), 6);
        replacements.set(record.start, { end: record.end, tags });
    }
    const addedLayers = Object.fromEntries(
        Object.entries(current.layers).filter(
            ([name]) =>
                !knownLayers.has(name) &&
                (!Object.hasOwn(initial.layers, name) ||
                    JSON.stringify(initial.layers[name]) !== JSON.stringify(current.layers[name])),
        ),
    );
    if (Object.keys(addedLayers).length) {
        const added = readDxfDocument(encode([], addedLayers)).layerTable;
        if (!added) throw Error(L('Invalid document'));
        const tableOwner = layerTable && tagValue(layerTable.header.tags, 5);
        if (layerTable) {
            const header = [...layerTable.header.tags];
            setTag(header, 70, layerTable.entries.length + added.entries.length, 2);
            replacements.set(layerTable.header.start, { end: layerTable.header.end, tags: header });
        }
        const layerTags = added.entries.flatMap((record) => {
            setTag(record.tags, 5, nextHandle(), 0);
            if (tableOwner) setTag(record.tags, 330, tableOwner, 5);
            return record.tags;
        });
        if (layerTable) insert(layerTable.end, layerTags);
        else {
            const header = [...added.header.tags];
            const owner = nextHandle();
            setTag(header, 5, owner, 2);
            for (const record of added.entries) setTag(record.tags, 330, owner, 5);
            newTables.push(...header, ...added.entries.flatMap((record) => record.tags), [0, 'ENDTAB']);
        }
    }
    if (newBlockRecords.length) {
        const owner = tagValue(blockTable?.header.tags ?? [], 5) ?? nextHandle();
        const added = newBlockRecords.flatMap((record) => {
            setTag(record, 330, owner, 5);
            return record;
        });
        if (blockTable) {
            const header = [...blockTable.header.tags];
            setTag(header, 70, blockTable.entries.length + newBlockRecords.length, 2);
            replacements.set(blockTable.header.start, { end: blockTable.header.end, tags: header });
            insert(blockTable.end, added);
        } else {
            newTables.push(
                [0, 'TABLE'],
                [2, 'BLOCK_RECORD'],
                [5, owner],
                [330, '0'],
                [100, 'AcDbSymbolTable'],
                [70, newBlockRecords.length],
                ...added,
                [0, 'ENDTAB'],
            );
        }
    }
    if (addedAppId) {
        const owner = tagValue(appidTable?.header.tags ?? [], 5) ?? nextHandle();
        const entry = required(addedAppId.entries[0]);
        setTag(entry.tags, 5, nextHandle(), 0);
        setTag(entry.tags, 330, owner, 5);
        if (appidTable) {
            const header = [...appidTable.header.tags];
            setTag(header, 70, appidTable.entries.length + 1, 2);
            replacements.set(appidTable.header.start, { end: appidTable.header.end, tags: header });
            insert(appidTable.end, entry.tags);
        } else {
            const header = [...addedAppId.header.tags];
            setTag(header, 5, owner, 2);
            newTables.push(...header, ...entry.tags, [0, 'ENDTAB']);
        }
    }
    if (addedStyles.size) {
        const table = source.styleTable;
        const owner = tagValue(table?.header.tags ?? [], 5) ?? nextHandle();
        const entries = [...addedStyles.values()].flatMap((entry) => {
            setTag(entry.tags, 5, nextHandle(), 0);
            setTag(entry.tags, 330, owner, 5);
            return entry.tags;
        });
        if (table) {
            const header = [...table.header.tags];
            setTag(header, 70, table.entries.length + addedStyles.size, 2);
            replacements.set(table.header.start, { end: table.header.end, tags: header });
            insert(table.end, entries);
        } else
            newTables.push(
                [0, 'TABLE'],
                [2, 'STYLE'],
                [5, owner],
                [330, '0'],
                [100, 'AcDbSymbolTable'],
                [70, addedStyles.size],
                ...entries,
                [0, 'ENDTAB'],
            );
    }
    if (newTables.length) {
        insert(
            tablesSection?.end ?? (blocksSection ?? entitiesSection).start - 2,
            tablesSection ? newTables : [[0, 'SECTION'], [2, 'TABLES'], ...newTables, [0, 'ENDSEC']],
        );
    }
    if (newBlocks.length) {
        insert(
            blocksSection?.end ?? entitiesSection.start - 2,
            blocksSection ? newBlocks : [[0, 'SECTION'], [2, 'BLOCKS'], ...newBlocks, [0, 'ENDSEC']],
        );
    }
    const seed = tags.findIndex((tag) => isTag(tag, 9, '$HANDSEED'));
    if (seed >= 0 && required(tags[seed + 1])[0] === 5 && replacements.size) {
        replacements.set(seed + 1, { end: seed + 2, tags: [[5, handle.toString(16).toUpperCase()]] });
    }
    /** @type {OutputDxfTag[]} */
    const output: OutputDxfTag[] = [];
    for (let index = 0; index < tags.length; index += 1) {
        const change = replacements.get(index);
        if (change) {
            for (const tag of change.tags) output.push(tag);
            if (change.end > index) {
                index = change.end - 1;
                continue;
            }
        }
        output.push(required(tags[index]));
    }
    const finishExport = () => {
        let text = serialize(output);
        const orphanCandidates = new Set(
            initial.entities.flatMap((e) => {
                const replacement = after.get(e.id);
                if (e.kind === 'block' && e.macro && (replacement?.kind !== 'block' || replacement.name !== e.name))
                    return [e.name];
                if (
                    e.kind === 'hatch' &&
                    e.pattern === 'gost_wood' &&
                    e.woodName &&
                    (!replacement || JSON.stringify(e) !== JSON.stringify(replacement))
                )
                    return [e.woodName];
                return [];
            }),
        );
        if (blockTable && orphanCandidates.size) {
            const db = layout(text);
            for (const name of orphanCandidates) if (db.block(name)) db.deleteBlock(name);
            text = db.serialize();
        }
        if (!current.drawOrder) return text;
        const order = current.drawOrder.flatMap((id) => {
            const h = handles.get(id) ?? tagValue(originals.get(id)?.tags ?? [], 5);
            return h ? [h] : [];
        });
        return writeModelOrder(text, order);
    };
    if (modern) {
        const version = output.findIndex((tag) => isTag(tag, 9, '$ACADVER'));
        if (version >= 0 && String(required(output[version + 1])[1]).trim() >= 'AC1018') return finishExport();
        // Legacy TABLE headers have no handles. Modern DXF readers require them on rewrite.
        for (let i = output.length - 1; i >= 0; i--) {
            if (!isTag(required(output[i]), 0, 'TABLE')) continue;
            let j = i + 1;
            while (j < output.length && required(output[j])[0] !== 0) j++;
            if (!output.slice(i, j).some(([code]) => code === 5))
                output.splice(i + 2, 0, [5, nextHandle()], [330, '0'], [100, 'AcDbSymbolTable']);
        }
        if (seed >= 0) {
            const index = output.findIndex((tag) => isTag(tag, 9, '$HANDSEED'));
            if (index >= 0 && required(output[index + 1])[0] === 5)
                output[index + 1] = [5, handle.toString(16).toUpperCase()];
        }
        if (version >= 0) output[version + 1] = [1, 'AC1018'];
        else if (version < 0) {
            const header = output.findIndex((tag) => isTag(tag, 2, 'HEADER'));
            if (header >= 0) output.splice(header + 1, 0, [9, '$ACADVER'], [1, 'AC1018']);
            else output.unshift([0, 'SECTION'], [2, 'HEADER'], [9, '$ACADVER'], [1, 'AC1018'], [0, 'ENDSEC']);
        }
    }
    return finishExport();
}

/** @param {string} text @param {string[]} handles */
function writeModelOrder(text: string, handles: string[]) {
    const db = layout(text);
    const entities = db.section('ENTITIES');
    const model = entities.body.filter((r) => isModelEntity({ tags: r }));
    const rank = new Map(handles.map((h, i) => [h.toUpperCase(), i]));
    const ordered = model
        .slice()
        .sort(
            (a, b) => (rank.get(get(a, 5).toUpperCase()) ?? Infinity) - (rank.get(get(b, 5).toUpperCase()) ?? Infinity),
        );
    const header = required(db.section('HEADER').head);
    const versionIndex = header.findIndex(([c, v]) => c === 9 && v.trim() === '$ACADVER');
    const record = db
        .section('TABLES')
        .body.find((r) => kind(r) === 'BLOCK_RECORD' && get(r, 2).toUpperCase() === '*MODEL_SPACE');
    if (!record || versionIndex < 0 || required(header[versionIndex + 1])[1] < 'AC1015') {
        // R12 and minimal standalone files use physical entity sequence.
        db.remove(model);
        db.insert(required(entities.tail), ordered);
        return db.serialize();
    }
    const objects = db.section('OBJECTS');
    const owner = get(record, 5);
    let sortTable = objects.body.find(
        (r) =>
            kind(r) === 'SORTENTSTABLE' &&
            r
                .filter(([c]) => c === 330)
                .at(-1)?.[1]
                .trim() === owner,
    );
    if (!sortTable) {
        const marker = record.findIndex(([c, v]) => c === 102 && v.trim() === '{ACAD_XDICTIONARY');
        let dictionary =
            marker >= 0
                ? objects.body.find((r) => kind(r) === 'DICTIONARY' && get(r, 5) === record[marker + 1]?.[1])
                : undefined;
        if (!dictionary) {
            const id = db.handle();
            record.splice(2, 0, [102, '{ACAD_XDICTIONARY'], [360, id], [102, '}']);
            dictionary = [
                [0, 'DICTIONARY'],
                [5, id],
                [330, owner],
                [100, 'AcDbDictionary'],
                [280, '1'],
                [281, '1'],
            ];
            db.insert(required(objects.tail), [dictionary]);
        }
        const id = db.handle();
        dictionary.push([3, 'ACAD_SORTENTS'], [350, id]);
        sortTable = [
            [0, 'SORTENTSTABLE'],
            [5, id],
            [330, get(dictionary, 5)],
            [100, 'AcDbSortentsTable'],
            [330, owner],
        ];
        db.insert(required(objects.tail), [sortTable]);
    }
    const start = sortTable.findIndex(([c]) => c === 331);
    if (start >= 0) sortTable.splice(start);
    for (const [index, row] of ordered.entries())
        if (get(row, 5)) sortTable.push([331, get(row, 5)], [5, (index + 1).toString(16).toUpperCase()]);
    const seed = header.findIndex(([c, v]) => c === 9 && v.trim() === '$HANDSEED');
    if (seed >= 0) header[seed + 1] = [5, db.handle()];
    return db.serialize();
}
