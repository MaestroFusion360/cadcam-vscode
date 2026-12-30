import type { DxfTag } from '../types.js';
export type Row = DxfTag[];
import { dxfTags, tagValue } from '../document/dxf-tags.js';
import { L } from '../i18n.js';

/** @param {Row} row @param {number} code */
export const get = (row: Row, code: number) => tagValue(row, code)?.trim() ?? '';
/** @param {Row} row */
export const kind = (row: Row) => get(row, 0);
/** @param {Row} row @param {number} code @param {string|number} value */
export function set(row: Row, code: number, value: string | number) {
    const tag = row.find((t) => t[0] === code);
    if (tag) tag[1] = String(value);
    else row.push([code, String(value)]);
}
/** @param {string} text */
export function records(text: string) {
    /** @type {Row[]} */
    const rows: Row[] = [];
    for (const tag of dxfTags(text)) {
        if (!rows.length || tag[0] === 0) rows.push([]);
        rows[rows.length - 1].push(tag);
    }
    return rows;
}
/** @param {Row[]} rows @param {string} start @param {string} name @param {string} end */
function range(rows: Row[], start: string, name: string, end: string) {
    const first = rows.findIndex((r) => kind(r) === start && get(r, 2).toUpperCase() === name.toUpperCase());
    if (first < 0) return;
    const last = rows.findIndex((r, i) => i > first && kind(r) === end);
    if (last < 0) throw Error(L('Invalid document'));
    return { head: rows[first], tail: rows[last], body: rows.slice(first + 1, last) };
}
/** @param {string} text */
export function layout(text: string) {
    const rows = records(text);
    let seed = 256n;
    for (const row of rows)
        for (const [c, v] of row) {
            if ((c === 5 || c === 105) && /^[a-f0-9]{1,16}$/i.test(v.trim()))
                seed = seed > BigInt('0x' + v.trim()) ? seed : BigInt('0x' + v.trim()) + 1n;
        }
    const handle = () => (seed++).toString(16).toUpperCase();
    /** @param {Row} before @param {Row[]} add */
    function insert(before: Row, add: Row[]) {
        const index = rows.indexOf(before);
        if (index < 0) throw Error(L('Invalid document'));
        // Avoid argument limits on large sheets.
        rows.splice(index, 0, ...add.slice(0, 5000));
        for (let i = 5000; i < add.length; i += 5000) rows.splice(index + i, 0, ...add.slice(i, i + 5000));
    }
    /** @param {Row[]} items */
    function remove(items: Row[]) {
        const discard = new Set(items);
        let i = 0;
        for (const row of rows) if (!discard.has(row)) rows[i++] = row;
        rows.length = i;
    }
    /** @param {string} name */
    function section(name: string) {
        let found = range(rows, 'SECTION', name, 'ENDSEC');
        if (!found) {
            const order = ['HEADER', 'CLASSES', 'TABLES', 'BLOCKS', 'ENTITIES', 'OBJECTS'];
            const target = rows.find(
                (r) => kind(r) === 'EOF' || (kind(r) === 'SECTION' && order.indexOf(get(r, 2)) > order.indexOf(name)),
            );
            if (!target || name === 'ENTITIES') throw Error(L('Invalid document'));
            insert(target, [
                [
                    [0, 'SECTION'],
                    [2, name],
                ],
                [[0, 'ENDSEC']],
            ]);
            found = range(rows, 'SECTION', name, 'ENDSEC');
        }
        if (!found) throw Error(L('Invalid document'));
        return found;
    }
    /** @param {string} name @param {string} key @param {Row} extra */
    function symbol(name: string, key: string, extra: Row) {
        let table = range(rows, 'TABLE', name, 'ENDTAB');
        if (!table) {
            insert(section('TABLES').tail, [
                [
                    [0, 'TABLE'],
                    [2, name],
                    [5, handle()],
                    [330, '0'],
                    [100, 'AcDbSymbolTable'],
                    [70, '0'],
                ],
                [[0, 'ENDTAB']],
            ]);
            table = range(rows, 'TABLE', name, 'ENDTAB');
        }
        if (!table) throw Error(L('Invalid document'));
        const old = table.body.find((r) => get(r, 2).toUpperCase() === key.toUpperCase());
        if (old) return get(old, 5);
        const id = handle();
        insert(table.tail, [
            [[0, name], [5, id], [330, get(table.head, 5) || '0'], [100, 'AcDbSymbolTableRecord'], ...extra],
        ]);
        set(table.head, 70, table.body.length + 1);
        return id;
    }
    /** @param {string} name */
    const block = (name: string) => range(rows, 'BLOCK', name, 'ENDBLK');
    /** @param {string} name @param {Row[]} [content] */
    function createBlock(name: string, content: Row[] = []) {
        if (block(name)) throw Error(L('Invalid document'));
        const id = symbol('BLOCK_RECORD', name, [
            [100, 'AcDbBlockTableRecord'],
            [2, name],
            [70, '0'],
            [280, '1'],
            [281, '0'],
        ]);
        /** @param {string} type @returns {Row} */
        const base = (type: string): Row => [
            [0, type],
            [5, handle()],
            [330, id],
            [100, 'AcDbEntity'],
            [8, '0'],
        ];
        insert(section('BLOCKS').tail, [
            [
                ...base('BLOCK'),
                [100, 'AcDbBlockBegin'],
                [2, name],
                [70, '0'],
                [10, '0'],
                [20, '0'],
                [30, '0'],
                [3, name],
                [1, ''],
            ],
            ...content,
            [...base('ENDBLK'), [100, 'AcDbBlockEnd']],
        ]);
        return id;
    }
    /** @param {string} name */
    function deleteBlock(name: string) {
        if (rows.some((row) => kind(row) === 'INSERT' && get(row, 2).toUpperCase() === name.toUpperCase())) return;
        const b = block(name);
        const table = range(rows, 'TABLE', 'BLOCK_RECORD', 'ENDTAB');
        if (!b || !table) throw Error(L('Invalid document'));
        remove([
            b.head,
            ...b.body,
            b.tail,
            ...table.body.filter((r) => get(r, 2).toUpperCase() === name.toUpperCase()),
        ]);
        set(table.head, 70, table.body.length - 1);
    }
    const key = 'MINICAD_SHEETS';
    function metadata() {
        const objects = range(rows, 'SECTION', 'OBJECTS', 'ENDSEC')?.body ?? [];
        const root = objects.find((r) => kind(r) === 'DICTIONARY');
        const i = root?.findIndex(([c, v]) => c === 3 && v === key) ?? -1;
        if (!root || i < 0) return;
        const record = objects.find((r) => kind(r) === 'XRECORD' && get(r, 5) === root[i + 1]?.[1].trim());
        if (!record) throw Error(L('Invalid sheet data'));
        return record;
    }
    /** @param {import('./types.js').Sheets} data */
    function save(data: import('./types.js').Sheets) {
        let record = metadata();
        if (!record) {
            const objects = section('OBJECTS');
            let root = objects.body.find((r) => kind(r) === 'DICTIONARY');
            if (!root) {
                root = [
                    [0, 'DICTIONARY'],
                    [5, handle()],
                    [330, '0'],
                    [100, 'AcDbDictionary'],
                    [281, '1'],
                ];
                insert(objects.body[0] ?? objects.tail, [root]);
            }
            const id = handle();
            root.push([3, key], [350, id]);
            record = [
                [0, 'XRECORD'],
                [5, id],
                [330, get(root, 5)],
                [100, 'AcDbXrecord'],
                [280, '1'],
            ];
            insert(objects.tail, [record]);
        }
        const json = JSON.stringify(data);
        record.splice(0, record.length, ...record.filter(([c]) => c !== 1 && c !== 340));
        for (let i = 0; i < json.length; i += 240) record.push([1, json.slice(i, i + 240)]);
        for (const entry of data.sheets) {
            const b = block(entry.block);
            if (!b) throw Error(L('Invalid sheet data'));
            record.push([340, get(b.head, 330)]);
        }
        const header = rows.find((r) => kind(r) === 'SECTION' && get(r, 2) === 'HEADER');
        if (header)
            for (const [i, [code, value]] of header.entries()) {
                if (code === 9 && value === '$HANDSEED') header[i + 1] = [5, handle()];
                if (code === 9 && value === '$ACADVER' && header[i + 1]?.[1] < 'AC1015')
                    throw Error(L('Save as DXF 2000 or newer first'));
            }
        return serialize();
    }
    function serialize() {
        return rows.map((row) => row.map(([code, value]) => code + '\n' + value + '\n').join('')).join('');
    }
    function dropMetadata() {
        const record = metadata();
        if (!record) return;
        const root = section('OBJECTS').body.find((r) => kind(r) === 'DICTIONARY');
        const i = root?.findIndex(([c, v]) => c === 3 && v === key) ?? -1;
        if (root && i >= 0) root.splice(i, 2);
        remove([record]);
    }
    return {
        metadata,
        dropMetadata,
        save,
        serialize,
        section,
        block,
        createBlock,
        deleteBlock,
        symbol,
        handle,
        insert,
        remove,
    };
}
