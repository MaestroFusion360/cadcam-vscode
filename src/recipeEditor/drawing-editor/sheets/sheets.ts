import type { SheetEntry, Sheets, SheetAction, TitleValues, TitleTag, PageFormat } from './types.js';
import type { Row } from './dxf-layout.js';
import frames from './frames.json' with { type: 'json' };
import { layout, get, kind, set, records } from './dxf-layout.js';
import { L } from '../i18n.js';
import { mmToModel } from '../document/units.js';
import { isModelEntity } from '../document/dxf-document.js';

export const formats = {
    'a4-vertical': [210, 297],
    'a3-horizontal': [420, 297],
    'a3-vertical': [297, 420],
    'a2-horizontal': [594, 420],
    'a1-horizontal': [841, 594],
} as const;
/** @param {string} key */
export const following = (key: string) => key === 'a4-vertical' || key === 'a3-horizontal';
export const roles = ['DEVELOPED', 'CHECKED', 'APPROVED', 'NORM_CONTROL', 'TECH_CONTROL'] as const;
export const mainTags = ['DRAWING_NAME', 'DRAWING_NUMBER', 'MATERIAL', 'SCALE', 'MASS', 'ORGANIZATION'] as const;
/** @type {TitleTag[]} */
const tags: TitleTag[] = [...mainTags];
for (const role of roles) tags.push((role + '_BY') as TitleTag, (role + '_DATE') as TitleTag);
/** @param {TitleValues} values */
export function validateTitle(values: TitleValues) {
    for (const [tag, value] of Object.entries(values)) {
        if (
            !tags.some((t) => t === tag) ||
            typeof value !== 'string' ||
            value.length > 255 ||
            [...value].some((c) => c.charCodeAt(0) < 32 && !(tag === 'DRAWING_NAME' && c === '\n'))
        )
            throw Error(L('Invalid title block field'));
        if (tag === 'DRAWING_NAME' && value.split('\n').length > 2)
            throw Error(L('The drawing name may have at most 2 lines'));
        if (!value.trim()) continue;
        if (tag === 'SCALE' || tag === 'MASS') {
            const parts = value.split(':').map((t) => t.trim().replace(',', '.'));
            if (
                parts.length > (tag === 'MASS' ? 1 : 2) ||
                parts.some(
                    (t) =>
                        !/^\d*\.?\d+$/.test(t) || !Number.isFinite(Number(t)) || (tag === 'SCALE' && Number(t) === 0),
                )
            )
                throw Error(
                    tag === 'MASS'
                        ? L('Mass must be a non-negative number')
                        : L('Enter a positive scale, for example 1:1 or 1:2'),
                );
        }
        if (tag.endsWith('_DATE')) {
            const parts = value.includes('-') ? value.split('-').reverse() : value.split('.');
            const [day, month, yr] = parts.map(Number);
            const year = parts[2]?.length === 2 ? yr + (yr < 69 ? 2000 : 1900) : yr;
            const date = new Date(0);
            date.setFullYear(year, month - 1, day);
            if (
                !/^(\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})|\d{4}-\d{2}-\d{2})$/.test(value) ||
                year < 1 ||
                date.getFullYear() !== year ||
                date.getMonth() !== month - 1 ||
                date.getDate() !== day
            )
                throw Error(L('Enter a valid date in DD.MM.YYYY format'));
        }
    }
}
/** @param {Row} row */
export function frameKey(row: Row) {
    const i = row.findIndex(([c, v]) => c === 1001 && v === 'MINICAD_FRAME');
    const key = i >= 0 ? row[i + 1]?.[1] : '';
    return Object.hasOwn(frames, key) ? key : '';
}
/** @param {Row[]} rows */
function attributes(rows: Row[]) {
    /** @type {Map<string,Row>} */
    const map: Map<string, Row> = new Map();
    for (const row of rows) if (kind(row) === 'ATTRIB') map.set(get(row, 2), row);
    return map;
}
/** @param {Row[]} body */
function readTitle(body: Row[]) {
    const attrs = attributes(body);
    /** @type {TitleValues} */
    const result: TitleValues = {};
    for (const tag of tags) {
        const attr = attrs.get(tag);
        if (attr) result[tag] = get(attr, 1);
    }
    const line = attrs.get('DRAWING_NAME_2');
    if (line && get(line, 1)) result.DRAWING_NAME = [result.DRAWING_NAME, get(line, 1)].filter(Boolean).join('\n');
    return result;
}
/** @param {Row[]} body @param {Record<string,string>} values */
function writeTitle(body: Row[], values: Record<string, string>) {
    const attrs = attributes(body);
    if (values.DRAWING_NAME !== undefined) {
        const [first, second = ''] = values.DRAWING_NAME.split('\n');
        values = { ...values, DRAWING_NAME: first, DRAWING_NAME_2: second };
    }
    if (values.DRAWING_NUMBER !== undefined) values = { ...values, DRAWING_NUMBER_TOP: values.DRAWING_NUMBER };
    for (const [tag, text] of Object.entries(values)) {
        const row = attrs.get(tag);
        if (!row) continue;
        set(row, 1, text);
        if (tag === 'DRAWING_NAME' || tag === 'DRAWING_NAME_2') {
            const two = Boolean(values.DRAWING_NAME_2);
            const y = two ? (tag === 'DRAWING_NAME' ? 35.5 : 29.5) : 32.5;
            set(row, 20, y);
            set(row, 21, y);
            set(row, 40, Math.min(two ? 4 : 5, 67 / Math.max(1, text.length * 0.72)));
        }
        if (tag === 'DRAWING_NUMBER' || tag === 'DRAWING_NUMBER_TOP')
            set(row, 40, Math.min(5, (tag === 'DRAWING_NUMBER' ? 108 : 68) / Math.max(1, text.length * 0.72)));
    }
}
/** @param {string} text */
export function sheetDocument(text: string) {
    // Active geometry is in ENTITIES. Only the inactive sheets own geometry in their MC_SHEET blocks.
    const db = layout(text);
    const meta = db.metadata();
    const model = () => db.section('ENTITIES').body.filter((tags) => isModelEntity({ tags }));
    /** @param {SheetEntry} entry */
    function content(entry: SheetEntry) {
        return entry.id === data.active ? model() : (db.block(entry.block)?.body ?? []);
    }
    /** @param {Row[]} rows */
    function frame(rows: Row[]) {
        for (const row of rows) {
            if (kind(row) !== 'INSERT') continue;
            const b = db.block(get(row, 2));
            const key = frameKey(row) || (b && frameKey(b.head));
            if (key && b) return { row, key, body: b.body };
        }
    }
    /** @param {Row[]} rows */
    function directTitle(rows: Row[]) {
        /** @type {Row[]} */
        const body: Row[] = [];
        let inTitle = false;
        for (const row of rows) {
            if (kind(row) === 'INSERT')
                inTitle = ['OSN_NADPIS', 'MC_FRAME_DESIGNATION'].includes(get(row, 2).toUpperCase());
            else if (kind(row) === 'SEQEND') inTitle = false;
            else if (inTitle && kind(row) === 'ATTRIB') body.push(row);
        }
        return attributes(body).has('DRAWING_NAME') ? body : undefined;
    }
    /** @param {Row[]} rows @param {TitleValues} values */
    function editTitle(rows: Row[], values: TitleValues) {
        validateTitle(values);
        const body = frame(rows)?.body ?? directTitle(rows);
        if (!body) throw Error(L('No drawing frame'));
        const attrs = attributes(body);
        const name = attrs.get('DRAWING_NAME');
        if (name && !attrs.has('DRAWING_NAME_2') && values.DRAWING_NAME?.includes('\n')) {
            const second = structuredClone(name);
            set(second, 2, 'DRAWING_NAME_2');
            if (get(second, 5)) set(second, 5, db.handle());
            db.insert(name, [second]);
            body.push(second);
        }
        writeTitle(body, values);
    }
    const legacy = meta ? undefined : frame(model());
    /** @type {Sheets} */
    const data: Sheets = meta
        ? JSON.parse(
              meta
                  .filter(([c]) => c === 1)
                  .map(([, v]) => v)
                  .join(''),
          )
        : {
              version: 1,
              active: 'legacy',
              sheets: [
                  {
                      id: 'legacy',
                      block: '',
                      format: (legacy?.key.replace(/2$/, '') ?? 'a4-vertical') as PageFormat,
                      form: legacy?.key.endsWith('2') ? 'next' : 'first',
                  },
              ],
          };
    if (
        !data ||
        data.version !== 1 ||
        !Array.isArray(data.sheets) ||
        !data.sheets.length ||
        !data.sheets.some((e) => e.id === data.active) ||
        new Set(data.sheets.map((e) => e.id)).size !== data.sheets.length ||
        new Set(data.sheets.map((e) => e.block.toUpperCase())).size !== data.sheets.length ||
        data.sheets.some(
            (e) =>
                typeof e.id !== 'string' ||
                !Object.hasOwn(formats, e.format) ||
                !['first', 'next'].includes(e.form) ||
                (meta && (!/^MC_SHEET_[a-z0-9_-]+$/i.test(e.block) || !db.block(e.block))),
        )
    )
        throw Error(L('Invalid sheet data'));
    /** @param {string} id */
    function find(id: string) {
        const entry = data.sheets.find((e) => e.id === id);
        if (!entry) throw Error(L('Invalid sheet data'));
        return entry;
    }
    function inspect() {
        return {
            ...data,
            sheets: data.sheets.map((e) => {
                const rows = content(e);
                const owned = frame(rows);
                const direct = owned ? undefined : directTitle(rows);
                return {
                    ...e,
                    enabled: !!owned,
                    custom: !!direct,
                    title: readTitle(owned?.body ?? direct ?? []),
                    hasContent: rows.some((r) => r !== owned?.row),
                };
            }),
        };
    }
    /** @param {PageFormat} format @returns {SheetEntry} */
    function create(format: PageFormat): SheetEntry {
        const id = crypto.randomUUID().replaceAll('-', '');
        const block = 'MC_SHEET_' + id;
        db.createBlock(block);
        return { id, block, format, form: following(format) ? 'next' : 'first' };
    }
    const modelOwner = () =>
        model()
            .map((r) => get(r, 330))
            .find(Boolean) || get(db.block('*Model_Space')?.head ?? [], 330);
    /** @param {SheetEntry} target */
    function activate(target: SheetEntry) {
        if (target.id === data.active) return;
        const old = db.block(find(data.active).block);
        const next = db.block(target.block);
        if (!old || !next || old.body.length) throw Error(L('Invalid sheet data'));
        const current = model();
        const owner = modelOwner();
        /** @param {Row[]} rows @param {string} id */
        function move(rows: Row[], id: string) {
            for (const row of rows) {
                if (kind(row) === 'ATTRIB' || kind(row) === 'SEQEND' || kind(row) === 'VERTEX') continue;
                if (id) set(row, 330, id);
                else {
                    const i = row.findIndex(([c]) => c === 330);
                    if (i >= 0) row.splice(i, 1);
                }
            }
        }
        move(current, get(old.head, 330));
        move(next.body, owner);
        db.remove([...current, ...next.body]);
        db.insert(old.tail, current);
        db.insert(db.section('ENTITIES').tail, next.body);
        data.active = target.id;
    }
    /** @param {SheetEntry} entry */
    function releaseFrame(entry: SheetEntry) {
        const old = frame(content(entry));
        if (!old) return;
        db.remove([old.row]);
        const name = get(old.row, 2);
        if (!/^\*U\d+$/i.test(name)) return;
        db.deleteBlock(name);
        for (const row of old.body) {
            const child = get(row, 2);
            if (kind(row) === 'INSERT' && /^(OSN_NADPIS|MC_FRAME_DESIGNATION)_[A-F0-9]+$/i.test(child))
                db.deleteBlock(child);
        }
    }
    /** @param {SheetEntry} entry @param {boolean} enabled */
    function decorate(entry: SheetEntry, enabled: boolean) {
        const rows = content(entry);
        const prev = frame(rows);
        const values = prev ? readTitle(prev.body) : { SCALE: '1:1' };
        if (prev) releaseFrame(entry);
        if (!enabled) return;
        if (rows.some((r) => kind(r) === 'INSERT' && get(r, 2).toUpperCase() === 'OSN_NADPIS'))
            throw Error(L('A custom title block already exists'));
        const key = entry.format + (entry.form === 'next' ? '2' : '');
        const template = records(frames[key as keyof typeof frames]);
        const ref = template.pop();
        if (!ref) throw Error(L('Invalid sheet data'));
        db.symbol('APPID', 'MINICAD_FRAME', [
            [100, 'AcDbRegAppTableRecord'],
            [2, 'MINICAD_FRAME'],
            [70, '0'],
        ]);
        db.symbol('LAYER', 'FRAME', [
            [100, 'AcDbLayerTableRecord'],
            [2, 'FRAME'],
            [70, '0'],
            [62, '7'],
            [6, 'CONTINUOUS'],
        ]);
        // The frame fragments were prepared from MiniCAD's seven DXFs with its native
        // with_frame and TitleBlock APIs. Each inserted copy gets private block names and handles.
        /** @type {Map<string,string>} */
        const handles: Map<string, string> = new Map();
        /** @type {Map<string,string>} */
        const names: Map<string, string> = new Map();
        /** @param {string} original */
        function mappedName(original: string) {
            const result = names.get(original);
            if (!result) throw Error(L('Invalid sheet data'));
            return result;
        }
        for (const r of template) {
            if (kind(r) === 'BLOCK') {
                const name = get(r, 2);
                const unique = name.startsWith('*') ? '*U' + parseInt(db.handle(), 16) : name + '_' + db.handle();
                names.set(name, unique);
                handles.set(get(r, 330), db.createBlock(unique));
            }
            if (get(r, 5)) handles.set(get(r, 5), db.handle());
        }
        /** @type {Row[]} */
        let children: Row[] = [];
        let name = '';
        for (const row of template) {
            if (kind(row) === 'BLOCK') {
                name = mappedName(get(row, 2));
                children = [];
                continue;
            }
            if (kind(row) === 'ENDBLK') {
                const dest = db.block(name);
                if (!dest) throw Error(L('Invalid sheet data'));
                if (name === names.get(get(ref, 2))) {
                    dest.head.push([1001, 'MINICAD_FRAME'], [1000, key]);
                    writeTitle(children, { DRAWING_NAME: '', DRAWING_NUMBER: '', ...values });
                } else set(dest.head, 70, 2);
                db.insert(dest.tail, children);
                continue;
            }
            for (const tag of row) if (tag[0] === 5 || tag[0] === 330) tag[1] = handles.get(tag[1]) ?? tag[1];
            if (kind(row) === 'INSERT') set(row, 2, mappedName(get(row, 2)));
            children.push(row);
        }
        set(ref, 2, mappedName(get(ref, 2)));
        set(ref, 5, db.handle());
        const target = entry.id === data.active ? undefined : db.block(entry.block);
        const owner = target ? get(target.head, 330) : modelOwner();
        if (owner) set(ref, 330, owner);
        else
            ref.splice(
                ref.findIndex(([c]) => c === 330),
                1,
            );
        const header = db.section('HEADER').head;
        const units = header.findIndex(([c, v]) => c === 9 && v === '$INSUNITS');
        const scale = mmToModel(1, Number(header[units + 1]?.[1] ?? 4));
        if (scale !== 1)
            ref.splice(
                ref.findIndex(([c]) => c === 1001),
                0,
                [41, String(scale)],
                [42, String(scale)],
                [43, String(scale)],
            );
        db.insert(target?.tail ?? db.section('ENTITIES').tail, [ref]);
    }
    /** @param {SheetAction} action */
    function apply(action: SheetAction) {
        if (!meta && action.type === 'title') {
            editTitle(model(), action.values);
            return db.serialize();
        }
        if (action.type === 'add' && action.format !== undefined && !Object.hasOwn(formats, action.format))
            throw Error(L('Invalid sheet data'));
        if (!meta) {
            const entry = data.sheets[0];
            const fresh = create(entry.format);
            entry.id = fresh.id;
            entry.block = fresh.block;
            data.active = entry.id;
        }
        const active = find(data.active);
        if (action.type === 'add') {
            const entry = create(action.format ?? active.format);
            data.sheets.push(entry);
            decorate(entry, true);
            activate(entry);
        } else if (action.type === 'title') {
            editTitle(content(active), action.values);
        } else {
            const entry = find(action.id === 'legacy' && !meta ? active.id : action.id);
            if (action.type === 'activate') activate(entry);
            if (action.type === 'remove') {
                if (data.sheets.length === 1) throw Error(L('The last sheet cannot be deleted'));
                const i = data.sheets.indexOf(entry);
                if (entry === active) activate(data.sheets[i === 0 ? 1 : i - 1]);
                releaseFrame(entry);
                data.sheets.splice(i, 1);
                db.deleteBlock(entry.block);
            }
            if (action.type === 'change') {
                if (!Object.hasOwn(formats, action.format) || !['first', 'next'].includes(action.form))
                    throw Error(L('Invalid sheet data'));
                entry.format = action.format;
                entry.form = following(entry.format) ? action.form : 'first';
                decorate(entry, action.enabled);
            }
        }
        const first = frame(content(data.sheets[0]));
        const primary = first?.body ?? directTitle(content(data.sheets[0]));
        const number = primary ? (readTitle(primary).DRAWING_NUMBER ?? '') : undefined;
        data.sheets.forEach((entry, index) => {
            const f = frame(content(entry));
            if (f)
                writeTitle(f.body, {
                    ...(number !== undefined && { DRAWING_NUMBER: number }),
                    SHEET_NUMBER: String(index + 1),
                    SHEET_COUNT: String(data.sheets.length),
                });
        });
        const header = db.section('HEADER').head;
        const index = header.findIndex(([c, v]) => c === 9 && v === '$INSUNITS');
        const units = index < 0 ? 4 : Number(header[index + 1]?.[1]);
        const [w, h] = formats[find(data.active).format];
        for (const [key, x, y] of [
            ['$EXTMIN', 0, 0],
            ['$EXTMAX', w, h],
        ] as const) {
            const pos = header.findIndex(([c, v]) => c === 9 && v === key);
            if (pos >= 0) {
                let end = pos + 1;
                while (end < header.length && header[end][0] !== 9) end++;
                header.splice(pos, end - pos);
            }
            header.push([9, key], [10, String(mmToModel(x, units))], [20, String(mmToModel(y, units))], [30, '0']);
        }
        return db.save(data);
    }
    /** @param {import('../../types.js').Point2} point */
    function containsTitle([x, y]: import('../../types.js').Point2) {
        const rows = model();
        const f = frame(rows);
        const attrs = attributes(f?.body ?? directTitle(rows) ?? []);
        const number = attrs.get('DRAWING_NUMBER');
        if (!number) return false;
        const next = (Number(get(attrs.get('DRAWING_NAME') ?? [], 70)) & 1) !== 0;
        const ref = f?.row ?? [];
        const angle = (-Number(get(ref, 50)) * Math.PI) / 180;
        const dx = x - Number(get(ref, 10)),
            dy = y - Number(get(ref, 20));
        const localX = (dx * Math.cos(angle) - dy * Math.sin(angle)) / Number(get(ref, 41) || 1);
        const localY = (dx * Math.sin(angle) + dy * Math.cos(angle)) / Number(get(ref, 42) || 1);
        const right = Number(get(number, 11) || get(number, 10)) + (next ? 65 : 60);
        const top = Number(get(number, 21) || get(number, 20)) + 7.5;
        return localX >= right - 185 && localX <= right && localY >= top - (next ? 15 : 55) && localY <= top;
    }
    function geometry() {
        if (directTitle(model())) throw Error(L('A custom title block already exists'));
        for (const entry of data.sheets) releaseFrame(entry);
        for (const entry of data.sheets) if (entry.block) db.deleteBlock(entry.block);
        db.dropMetadata();
        return db.serialize();
    }
    return { inspect, apply, containsTitle, geometry };
}
