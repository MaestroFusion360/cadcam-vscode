const assert = require('node:assert/strict');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');

const port = '../resources/recipe-editor/drawing-editor/';
const layer = () => ({ color: '#e4e6eb', visible: true, locked: false });
const line = (start, end, layer = '0') => ({
    kind: 'line',
    vertices: [
        [...start, 0],
        [...end, 0],
    ],
    closed: false,
    layer,
});
const polygon = (points) => ({
    kind: 'polyline',
    vertices: points.map((point) => [...point, 0]),
    closed: true,
    layer: '0',
});
const square = (a, b) =>
    polygon([
        [a, a],
        [b, a],
        [b, b],
        [a, b],
    ]);
const linePoints = (entity) => entity.vertices.map((vertex) => vertex.slice(0, 2).map((value) => +value.toFixed(7)));

// DXF property fixtures. The browser port must receive a real DXF source so
// style transfer is verified against the exported file, not internal state.
/** @typedef {[code: number, value: string]} DxfTestPair */
/** @typedef {{ color: number; lineweight: number; thickness: number; linetype: string; linetypeScale: number; invisible: number; trueColor: number; colorName: string; transparency: number; width: number; xdataValue: string }} DxfTestStyle */
const XDATA_APP = 'TESTPROPS';
const STYLE_CODES = new Set([6, 39, 43, 48, 60, 62, 370, 420, 430, 440]);

/** @param {Partial<DxfTestStyle>} [overrides] @returns {DxfTestStyle} */
const dxfStyle = (overrides = {}) => ({
    color: 1,
    lineweight: 35,
    thickness: 2.5,
    linetype: 'CONTINUOUS',
    linetypeScale: 1.5,
    invisible: 0,
    trueColor: 1193046,
    colorName: 'TESTPROPS',
    transparency: 33554432,
    width: 2.5,
    xdataValue: 'keep metadata',
    ...overrides,
});

const openPolyline = (start, end) => ({
    kind: 'polyline',
    vertices: [
        [...start, 0],
        [...end, 0],
    ],
    closed: false,
    layer: '0',
});

/** @param {string} dxf @returns {DxfTestPair[]} */
function dxfPairs(dxf) {
    const lines = dxf
        .replace(/^\uFEFF/, '')
        .replace(/\r\n/g, '\n')
        .split('\n');
    if (lines.at(-1) === '') lines.pop();
    assert.equal(lines.length % 2, 0, 'DXF must contain code/value pairs');
    const pairs = [];
    for (let index = 0; index < lines.length; index += 2) pairs.push([Number(lines[index].trim()), lines[index + 1]]);
    return pairs;
}

/** @param {readonly DxfTestPair[]} pairs */
const dxfText = (pairs) => pairs.map(([code, value]) => `${code}\n${value}`).join('\n') + '\n';

/**
 * @param {readonly DxfTestPair[]} pairs
 * @param {string} name
 */
function dxfSection(pairs, name) {
    const marker = pairs.findIndex(
        ([code, value], index) =>
            code === 0 && value === 'SECTION' && pairs[index + 1]?.[0] === 2 && pairs[index + 1]?.[1] === name,
    );
    assert.ok(marker >= 0, `DXF section ${name} not found`);
    const start = marker + 2;
    const end = pairs.findIndex(([code, value], index) => index >= start && code === 0 && value === 'ENDSEC');
    assert.ok(end >= 0, `DXF section ${name} is not closed`);
    return { start, end };
}

/**
 * @param {readonly DxfTestPair[]} pairs
 * @param {number} start
 * @param {number} end
 * @returns {Array<[number, number]>}
 */
function dxfRecordRanges(pairs, start, end) {
    const starts = [];
    for (let index = start; index < end; index++) if (pairs[index][0] === 0) starts.push(index);
    return starts.map((item, index) => [item, index + 1 === starts.length ? end : starts[index + 1]]);
}

/**
 * @param {readonly DxfTestPair[]} pairs
 * @returns {string[]}
 */
function dxfNextHandles(pairs) {
    let max = 0;
    for (const [code, value] of pairs) {
        if (code === 5 && /^[\da-f]+$/i.test(value.trim())) max = Math.max(max, Number.parseInt(value, 16));
    }
    return [(max + 1).toString(16).toUpperCase(), (max + 2).toString(16).toUpperCase()];
}

/** @param {DxfTestPair[]} pairs */
function ensureXdataApp(pairs) {
    const tables = dxfSection(pairs, 'TABLES');
    let existing = -1;
    for (let index = tables.start; index < tables.end; index++) {
        if (
            pairs[index][0] === 0 &&
            pairs[index][1] === 'TABLE' &&
            pairs[index + 1]?.[0] === 2 &&
            pairs[index + 1]?.[1] === 'APPID'
        ) {
            existing = index;
            break;
        }
    }
    if (existing >= 0) {
        const first = pairs.findIndex(([code, value], index) => index > existing && code === 0 && value === 'APPID');
        const endtab = pairs.findIndex(([code, value], index) => index > existing && code === 0 && value === 'ENDTAB');
        if (pairs.slice(existing, endtab).some(([code, value]) => code === 2 && value === XDATA_APP)) return;
        assert.ok(first > existing && endtab > first, 'Invalid APPID table');
        const count = pairs.findIndex(([code], index) => index > existing && index < first && code === 70);
        if (count >= 0) pairs[count][1] = String(Number(pairs[count][1]) + 1);
        const owner = pairs.slice(first + 1, endtab).find(([code]) => code === 330)?.[1] ?? '0';
        const [handle] = dxfNextHandles(pairs);
        pairs.splice(
            endtab,
            0,
            [0, 'APPID'],
            [5, handle],
            [330, owner],
            [100, 'AcDbSymbolTableRecord'],
            [100, 'AcDbRegAppTableRecord'],
            [2, XDATA_APP],
            [70, '0'],
        );
        return;
    }
    const [tableHandle, recordHandle] = dxfNextHandles(pairs);
    pairs.splice(
        tables.end,
        0,
        [0, 'TABLE'],
        [2, 'APPID'],
        [5, tableHandle],
        [330, '0'],
        [100, 'AcDbSymbolTable'],
        [70, '1'],
        [0, 'APPID'],
        [5, recordHandle],
        [330, tableHandle],
        [100, 'AcDbSymbolTableRecord'],
        [100, 'AcDbRegAppTableRecord'],
        [2, XDATA_APP],
        [70, '0'],
        [0, 'ENDTAB'],
    );
}

/**
 * @param {DxfTestPair[]} record
 * @param {string} type
 * @param {DxfTestStyle} style
 */
function styleEntityRecord(record, type, style) {
    if (type === 'VERTEX' || type === 'SEQEND' || type === 'ATTRIB') return record;
    const xdata = record.findIndex(([code]) => code === 1001);
    const tags = record.slice(0, xdata < 0 ? record.length : xdata).filter(([code]) => !STYLE_CODES.has(code));
    const layer = tags.findIndex(([code]) => code === 8);
    tags.splice(
        layer < 0 ? 1 : layer + 1,
        0,
        [6, style.linetype],
        [48, String(style.linetypeScale)],
        [60, String(style.invisible)],
        [62, String(style.color)],
        [370, String(style.lineweight)],
        [420, String(style.trueColor)],
        [430, style.colorName],
        [440, String(style.transparency)],
        [39, String(style.thickness)],
    );
    if (type === 'LWPOLYLINE') {
        const marker = tags.findIndex(([code, value]) => code === 100 && value === 'AcDbPolyline');
        if (marker >= 0) tags.splice(marker + 1, 0, [43, String(style.width)]);
    }
    tags.push([1001, XDATA_APP], [1000, style.xdataValue], [1040, '1.23456789']);
    return tags;
}

/**
 * @param {string} dxf
 * @param {(index: number, type: string) => DxfTestStyle} [styleFor]
 */
function styleDxf(dxf, styleFor = () => dxfStyle()) {
    const pairs = dxfPairs(dxf);
    ensureXdataApp(pairs);
    const entities = dxfSection(pairs, 'ENTITIES');
    const records = dxfRecordRanges(pairs, entities.start, entities.end).flatMap(([start, end], index) => {
        const record = pairs.slice(start, end);
        return styleEntityRecord(record, record[0]?.[1] ?? '', styleFor(index, record[0]?.[1] ?? ''));
    });
    pairs.splice(entities.start, entities.end - entities.start, ...records);
    return dxfText(pairs);
}

/**
 * @param {string} dxf
 * @param {DxfTestStyle} activeStyle
 * @param {string} otherBlock
 * @param {DxfTestStyle} otherStyle
 */
function styleSheetEntitiesDxf(dxf, activeStyle, otherBlock, otherStyle) {
    const pairs = dxfPairs(dxf);
    ensureXdataApp(pairs);
    const entities = dxfSection(pairs, 'ENTITIES');
    const current = dxfRecordRanges(pairs, entities.start, entities.end).flatMap(([start, end]) => {
        let record = pairs.slice(start, end);
        const type = record[0]?.[1] ?? '';
        if (type === 'LINE' || type === 'LWPOLYLINE') record = styleEntityRecord(record, type, activeStyle);
        return record;
    });
    pairs.splice(entities.start, entities.end - entities.start, ...current);

    const blocks = dxfSection(pairs, 'BLOCKS');
    let block = '';
    const contents = dxfRecordRanges(pairs, blocks.start, blocks.end).flatMap(([start, end]) => {
        let record = pairs.slice(start, end);
        const type = record[0]?.[1] ?? '';
        if (type === 'BLOCK') block = (dxfTag(record, 2) ?? '').trim().toUpperCase();
        else if (type === 'ENDBLK') block = '';
        else if (block === otherBlock.trim().toUpperCase() && (type === 'LINE' || type === 'LWPOLYLINE'))
            record = styleEntityRecord(record, type, otherStyle);
        return record;
    });
    pairs.splice(blocks.start, blocks.end - blocks.start, ...contents);
    return dxfText(pairs);
}

/**
 * Build two unframed sheets, style the active sheet's geometry and the other
 * sheet's block, then reopen the resulting DXF.
 * @param {object} ui
 * @param {object[]} firstEntities
 * @param {Array<[[number, number], [number, number]]>} otherLines
 * @param {DxfTestStyle} [firstStyle]
 * @param {DxfTestStyle} [otherStyle]
 */
function openTwoSheetFixture(ui, firstEntities, otherLines, firstStyle = dxfStyle(), otherStyle = dxfStyle()) {
    ui.load(firstEntities);
    const { sheets } = ui.editor;
    sheets.apply({ type: 'change', id: 'legacy', format: 'a4-vertical', form: 'first', enabled: true });
    const first = sheets.inspect().active;
    sheets.apply({ type: 'change', id: first, format: 'a4-vertical', form: 'first', enabled: false });
    sheets.apply({ type: 'add', format: 'a3-horizontal' });
    const second = sheets.inspect().active;
    sheets.apply({ type: 'change', id: second, format: 'a3-horizontal', form: 'next', enabled: false });
    if (otherLines.length) {
        ui.tool('Line');
        for (const points of otherLines) ui.points(points);
    }
    sheets.apply({ type: 'activate', id: first });
    const state = sheets.inspect();
    const firstEntry = state.sheets.find((entry) => entry.id === first);
    const secondEntry = state.sheets.find((entry) => entry.id === second);
    assert.ok(firstEntry && secondEntry, 'two sheets expected');
    const styled = styleSheetEntitiesDxf(ui.exportDXF(), firstStyle, secondEntry.block, otherStyle);
    ui.openDXF(styled);
    assert.equal(sheets.inspect().active, first, 'first sheet must be active after reopening');
    return { first, second, block: secondEntry.block, styled };
}

/** @param {object} ui */
function attachCanvasPicker(ui) {
    const canvas = ui.element('canvas');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    canvas.setPointerCapture = () => {};
    return {
        /** @param {[number, number]} point */
        pick(point) {
            const [clientX, clientY] = ui.editor.worldToScreen(point);
            canvas.events.pointerdown({ button: 0, clientX, clientY, preventDefault() {} });
        },
        cleanup() {
            delete canvas.getBoundingClientRect;
            delete canvas.setPointerCapture;
        },
    };
}

/** @param {string} dxf */
function variableWidthDxf(dxf) {
    const pairs = dxfPairs(dxf);
    const entities = dxfSection(pairs, 'ENTITIES');
    let changed = false;
    const records = dxfRecordRanges(pairs, entities.start, entities.end).flatMap(([start, end]) => {
        let tags = pairs.slice(start, end);
        if (!changed && tags[0]?.[1] === 'LWPOLYLINE') {
            tags = tags.filter(([code]) => code !== 43);
            const vertex = tags.findIndex(([code]) => code === 10);
            const y = tags.findIndex(([code], index) => index > vertex && code === 20);
            assert.ok(vertex >= 0 && y > vertex, 'LWPOLYLINE vertex not found');
            tags.splice(y + 1, 0, [40, '1'], [41, '2']);
            changed = true;
        }
        return tags;
    });
    assert.ok(changed, 'No LWPOLYLINE found for the variable-width fixture');
    pairs.splice(entities.start, entities.end - entities.start, ...records);
    return dxfText(pairs);
}

/**
 * @param {string} dxf
 * @param {readonly DxfTestPair[]} tags
 * @param {number} code
 */
const dxfTag = (tags, code) => tags.find(([key]) => key === code)?.[1];

/** @param {Element} node @param {string} id @returns {Element | null} */
function findElement(node, id) {
    if (node.id === id) return node;
    for (const child of node.children) {
        const found = findElement(child, id);
        if (found) return found;
    }
    return null;
}

/** @param {object} ui */
async function savedEntities(ui) {
    const { readDxfDocument } = await import(port + 'document/dxf-document.js');
    return readDxfDocument(ui.exportDXF()).entities;
}

/** @param {string} dxf */
async function parsedEntities(dxf) {
    const { readDxfDocument } = await import(port + 'document/dxf-document.js');
    return readDxfDocument(dxf).entities;
}

/**
 * @param {object} ui
 * @param {object[]} entities
 * @param {(index: number, type: string) => DxfTestStyle} [styleFor]
 * @param {Record<string, { color: string; visible: boolean; locked: boolean }>} [layers]
 */
function openStyled(ui, entities, styleFor, layers) {
    ui.load(entities, layers);
    const styled = styleDxf(ui.exportDXF(), styleFor);
    ui.openDXF(styled);
    return styled;
}

/** @param {object} ui @param {string} unit */
function setDisplayUnit(ui, unit) {
    ui.element('drawing-units').onchange({ target: { value: unit } });
}

/** @returns {Promise<typeof import('../resources/recipe-editor/drawing-editor/geometry/geometry.js').Geometry>} */
async function geometryTools() {
    return (await import(port + 'geometry/geometry.js')).Geometry;
}

/** @returns {Promise<Array<{ name: string; title: string; field: string; create: () => object[]; preserved: (entity: import('../resources/recipe-editor/drawing-editor/types.js').DrawingEntity) => number[] }>>} */
async function precisionCases() {
    const G = await geometryTools();
    const cx = 0.123456789;
    const cy = 0.987654321;
    const radius = 3.123456789;
    const width = 10.123456789;
    const height = 5.123456789;
    const angle = 33.333333333;
    const angleRad = G.radians(angle);
    const arcStart = 33.333333333;
    const arcSweep = 77.777777777;
    const arcStartRad = G.radians(arcStart);
    const arcSweepRad = G.radians(arcSweep);
    const arcStartPoint = [cx + radius * Math.cos(arcStartRad), cy + radius * Math.sin(arcStartRad)];
    const arcEndPoint = [
        cx + radius * Math.cos(arcStartRad + arcSweepRad),
        cy + radius * Math.sin(arcStartRad + arcSweepRad),
    ];
    return [
        {
            name: 'line',
            title: 'Line properties',
            field: 'length',
            create: () => [line([cx, cy], [10.123456789, 3.987654321])],
            preserved: (entity) => {
                const [a, b] = entity.vertices;
                return [a[0], a[1], Math.atan2(b[1] - a[1], b[0] - a[0])];
            },
        },
        {
            name: 'circle',
            title: 'Circle properties',
            field: 'radius',
            create: () => [
                {
                    kind: 'circle',
                    vertices: [
                        [cx + radius, cy, 1],
                        [cx - radius, cy, 1],
                    ],
                    closed: true,
                    layer: '0',
                },
            ],
            preserved: (entity) => {
                const [a, b] = entity.vertices;
                return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
            },
        },
        {
            name: 'rectangle',
            title: 'Rectangle properties',
            field: 'width',
            create: () => [
                {
                    kind: 'polyline',
                    vertices: G.rectangle_vertices([cx, cy], width, height, angle).map((p) => [...p, 0]),
                    closed: true,
                    layer: '0',
                },
            ],
            preserved: (entity) => {
                const [anchor, , h, turn] = G.rectangle_frame(entity.vertices);
                return [anchor[0], anchor[1], h, turn];
            },
        },
        {
            name: 'arc',
            title: 'Arc properties',
            field: 'radius',
            create: () => [
                {
                    kind: 'arc',
                    vertices: [
                        [...arcStartPoint, Math.tan(arcSweepRad / 4)],
                        [...arcEndPoint, 0],
                    ],
                    closed: false,
                    layer: '0',
                },
            ],
            preserved: (entity) => {
                const [first, second] = entity.vertices;
                const arc = G.arc_from_bulge(first.slice(0, 2), second.slice(0, 2), first[2]);
                return [arc.center[0], arc.center[1], arc.start_angle, arc.sweep];
            },
        },
        {
            name: 'ellipse',
            title: 'Ellipse properties',
            field: 'width',
            create: () => [
                {
                    kind: 'ellipse',
                    center: [cx, cy],
                    major: [width * Math.cos(angleRad), width * Math.sin(angleRad)],
                    ratio: height / width,
                    layer: '0',
                },
            ],
            preserved: (entity) => [
                entity.center[0],
                entity.center[1],
                Math.hypot(entity.major[0], entity.major[1]) * entity.ratio,
                Math.atan2(entity.major[1], entity.major[0]),
            ],
        },
        {
            name: 'point',
            title: 'Point properties',
            field: 'x',
            create: () => [{ kind: 'point', p: [cx, cy], layer: '0' }],
            preserved: (entity) => [entity.p[1]],
        },
        {
            name: 'xline',
            title: 'XLine properties',
            field: 'x',
            create: () => [
                {
                    kind: 'xline',
                    p: [cx, cy],
                    direction: [Math.cos(angleRad), Math.sin(angleRad)],
                    layer: '0',
                },
            ],
            preserved: (entity) => [entity.p[1], entity.direction[0], entity.direction[1]],
        },
    ];
}

/**
 * @param {{ type: string; tags: DxfTestPair[] }} record
 * @param {DxfTestStyle} style
 * @param {string} [label]
 */
function assertEntityStyle(record, style, label = record.type) {
    const expected = new Map([
        [6, style.linetype],
        [39, String(style.thickness)],
        [48, String(style.linetypeScale)],
        [60, String(style.invisible)],
        [62, String(style.color)],
        [370, String(style.lineweight)],
        [420, String(style.trueColor)],
        [430, style.colorName],
        [440, String(style.transparency)],
    ]);
    for (const [code, value] of expected) {
        assert.equal(dxfTag(record.tags, code), value, `${label}: DXF code ${code}`);
    }
    if (record.type === 'LWPOLYLINE') {
        assert.equal(
            dxfTag(record.tags, 43),
            style.width > 0 ? String(style.width) : undefined,
            `${label}: polyline width`,
        );
    }
    const app = record.tags.findIndex(([code, value]) => code === 1001 && value === XDATA_APP);
    assert.ok(app >= 0, `${label}: XDATA application`);
    assert.ok(
        record.tags.slice(app + 1).some(([code, value]) => code === 1000 && value === style.xdataValue),
        `${label}: XDATA value`,
    );
}

/** @param {{ type: string; tags: DxfTestPair[] }} record @param {string} [label] */
function assertEntityUnstyled(record, label = record.type) {
    for (const code of STYLE_CODES) {
        assert.equal(dxfTag(record.tags, code), undefined, `${label}: unexpected DXF code ${code}`);
    }
    assert.equal(
        record.tags.some(([code, value]) => code === 1001 && value === XDATA_APP),
        false,
        `${label}: unexpected XDATA`,
    );
}

/** @param {readonly { type: string; tags: DxfTestPair[] }[]} records */
function assertUniqueHandles(records) {
    const handles = records.map((record) => dxfTag(record.tags, 5));
    assert.equal(new Set(handles).size, handles.length, 'entity handles must be unique');
}

/**
 * @param {{ tags: DxfTestPair[] }} record
 * @param {{ vertices: number[][] }} entity
 */
function dxfStartsWith(record, entity) {
    const [x, y] = entity.vertices[0] ?? [NaN, NaN];
    return Math.abs(Number(dxfTag(record.tags, 10)) - x) < 1e-7 && Math.abs(Number(dxfTag(record.tags, 20)) - y) < 1e-7;
}

/** @param {readonly number[]} actual @param {readonly number[]} expected @param {string} label */
function assertNumbersClose(actual, expected, label) {
    assert.equal(actual.length, expected.length, `${label}: value count`);
    for (const [index, value] of actual.entries()) {
        const target = expected[index];
        assert.ok(
            Number.isFinite(value) && Number.isFinite(target) && Math.abs(value - target) <= 1e-9,
            `${label}[${index}]: ${value} != ${target}`,
        );
    }
}

class Element {
    children = [];
    dataset = {};
    events = {};
    attributes = {};
    value = '';
    style = {};
    classList = {
        toggle() {},
        remove() {},
    };
    addEventListener(name, callback) {
        this.events[name] = callback;
    }
    setAttribute(name, value) {
        this.attributes[name] = value;
    }
    focus() {
        globalThis.document.activeElement = this;
    }
    click() {
        this.onclick?.();
    }
    select() {}
    showModal() {
        this.open = true;
    }
    close() {
        this.open = false;
    }
    setCustomValidity() {}
    append(...children) {
        this.children.push(...children);
    }
    prepend(...children) {
        this.children.unshift(...children);
    }
    add(child) {
        this.append(child);
    }
    replaceChildren(...children) {
        this.children = children;
    }
    getContext() {
        return { save() {}, restore() {}, measureText: (value) => ({ width: value.length }) };
    }
}

let browserPortInstance;
async function browserPort() {
    if (browserPortInstance) return browserPortInstance;
    const elements = new Map();
    const find = (node, id) => {
        if (node.id === id) return node;
        for (const child of node.children ?? []) {
            const found = find(child, id);
            if (found) return found;
        }
        return null;
    };
    const element = (id) => {
        if (elements.has(id)) return elements.get(id);
        for (const root of elements.values()) {
            const found = find(root, id);
            if (found) {
                elements.set(id, found);
                return found;
            }
        }
        const node = new Element();
        elements.set(id, node);
        return node;
    };
    globalThis.document = {
        getElementById: element,
        createElement: () => new Element(),
        querySelectorAll: () => [],
    };
    globalThis.Option = Element;
    globalThis.ResizeObserver = class {
        observe() {}
    };
    const keys = [];
    globalThis.window = {
        addEventListener(name, cb) {
            if (name === 'keydown') keys.push(cb);
        },
    };
    const { initializeDrawing } = await import(port + 'app.js');
    const MiniCAD = initializeDrawing();
    const tools = element('drawing-tool-groups')
        .children.flatMap((section) => section.children[1].children)
        .filter((button) => button.dataset.mode);
    browserPortInstance = {
        tools,
        editor: MiniCAD,
        key(key, modifiers = {}) {
            globalThis.document.activeElement = element('canvas');
            const event = {
                key,
                target: globalThis.document.activeElement,
                preventDefault() {
                    this.defaultPrevented = true;
                },
                ...modifiers,
            };
            keys.forEach((callback) => callback(event));
        },
        document: MiniCAD.getDocument,
        selection: MiniCAD.getSelection,
        exportDXF: MiniCAD.exportDXF,
        openDXF: MiniCAD.openDXF,
        element,
        load(entities = [], layers = { 0: layer() }) {
            for (const [id, value] of Object.entries({
                value: 5,
                value2: 0,
                sweep: 90,
                count: 6,
                rows: 3,
                'arc-side': 1,
                'spacing-x': 10,
                'spacing-y': 10,
                'center-x': 0,
                'center-y': 0,
                text: '',
                gridStep: 10,
                'measure-kind': 'distance',
                'offset-side': 'left',
                'offset-corner': 'round',
            }))
                element(id).value = String(value);
            for (const id of ['copy', 'solid', 'trim-both']) element(id).checked = false;
            element('rotate-items').checked = true;
            MiniCAD.load({ entities: entities.map((entity, i) => ({ id: i + 1, ...entity })), layers });
        },
        tool(name) {
            const button = tools.find((item) => item.dataset.mode === name);
            assert.ok(button, name);
            button.onclick();
        },
        points(points) {
            const field = element('coordinate');
            const y = element('coordinate-y');
            for (const point of points) {
                y.value = '';
                field.value = point.join(',');
                field.events.keydown({ key: 'Enter', target: field, preventDefault() {} });
            }
        },
        click(id) {
            element(id).onclick();
        },
    };
    return browserPortInstance;
}

const construction = [
    [
        'Line',
        [
            [1, 2],
            [4, 6],
        ],
        'line',
    ],
    [
        'Horizontal',
        [
            [1, 2],
            [4, 6],
        ],
        'line',
    ],
    [
        'Vertical',
        [
            [1, 2],
            [4, 6],
        ],
        'line',
    ],
    [
        'Polyline',
        [
            [0, 0],
            [20, 0],
            [20, 10],
        ],
        'polyline',
    ],
    [
        'Rectangle',
        [
            [0, 0],
            [20, 10],
        ],
        'polyline',
    ],
    [
        'Rectangle from center',
        [
            [0, 0],
            [20, 10],
        ],
        'polyline',
    ],
    [
        'Regular polygon',
        [
            [0, 0],
            [20, 0],
        ],
        'polyline',
    ],
    [
        'Circle',
        [
            [0, 0],
            [20, 0],
        ],
        'circle',
    ],
    [
        'Circle 2 points',
        [
            [-20, 0],
            [20, 0],
        ],
        'circle',
    ],
    [
        'Circle 3 points',
        [
            [-20, 0],
            [0, 20],
            [20, 0],
        ],
        'circle',
    ],
    [
        'Arc 3 points',
        [
            [-20, 0],
            [0, 20],
            [20, 0],
        ],
        'arc',
    ],
    [
        'Arc 2 points + R',
        [
            [-2, 0],
            [2, 0],
        ],
        'arc',
    ],
    ['Arc angles', [[0, 0]], 'arc'],
    [
        'Ellipse',
        [
            [0, 0],
            [20, 0],
            [3, 10],
        ],
        'ellipse',
    ],
    [
        'Spline',
        [
            [0, 0],
            [10, 5],
            [20, 5],
            [30, 0],
        ],
        'spline',
    ],
    ['Point', [[1, 2]], 'point'],
];

async function verifyMacro(ui, tool) {
    if (!process.env.CADCAM_MINICAD_PYTHON || !process.env.CADCAM_MINICAD_SOURCE) return;
    const { stdout } = await promisify(execFile)(
        process.env.CADCAM_MINICAD_PYTHON,
        [
            '-B',
            '-c',
            [
                'from app.dxf.annotations.metadata import read_parameters',
                'from app.dxf.annotations.macro import write_drafting_macro',
                'import ezdxf,io,sys,base64',
                'd=ezdxf.read(io.StringIO(base64.b64decode(sys.argv[1]).decode()))',
                'assert not d.audit().errors',
                'ref,=d.modelspace().query("INSERT")',
                'p=read_parameters(ref)["parameters"];tool=p["tool"];assert tool==sys.argv[2]',
                'def geometry(r):',
                ' return sorted((e.dxftype(),str(e.dxf.get("text","")) if e.dxftype()=="TEXT" else "",tuple(round(v,5) for key in ("start","end","center","radius","start_angle","end_angle","insert","vtx0","vtx1","vtx2","major_axis","ratio") if e.dxf.hasattr(key) for v in ([e.dxf.get(key)] if isinstance(e.dxf.get(key),(int,float)) else e.dxf.get(key)))) for e in r.block())',
                'before=geometry(ref);write_drafting_macro(d,tool,p,reference=ref);after=geometry(ref);assert before==after,(before,after)',
                'p["label"]="B";p.update(length=18) if tool=="thread" else None;write_drafting_macro(d,tool,p,reference=ref)',
                's=io.StringIO();d.write(s);s.seek(0);doc=ezdxf.read(s);assert not doc.audit().errors',
                'print(base64.b64encode(s.getvalue().encode()).decode())',
            ].join('\n'),
            Buffer.from(ui.exportDXF()).toString('base64'),
            tool,
        ],
        { cwd: process.env.CADCAM_MINICAD_SOURCE },
    );
    ui.openDXF(Buffer.from(stdout.trim(), 'base64').toString());
    assert.equal(ui.document().entities[0].parameters.label, 'B');
}

module.exports = {
    verifyMacro,
    assert,
    path,
    port,
    layer,
    line,
    polygon,
    square,
    linePoints,
    XDATA_APP,
    STYLE_CODES,
    dxfStyle,
    openPolyline,
    dxfPairs,
    dxfText,
    dxfSection,
    dxfRecordRanges,
    dxfNextHandles,
    ensureXdataApp,
    styleEntityRecord,
    styleDxf,
    styleSheetEntitiesDxf,
    openTwoSheetFixture,
    attachCanvasPicker,
    variableWidthDxf,
    dxfTag,
    findElement,
    savedEntities,
    parsedEntities,
    openStyled,
    setDisplayUnit,
    geometryTools,
    precisionCases,
    assertEntityStyle,
    assertEntityUnstyled,
    assertUniqueHandles,
    dxfStartsWith,
    assertNumbersClose,
    browserPort,
    construction,
    promisify,
    execFile,
};
