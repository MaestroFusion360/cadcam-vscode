const { importPreviewModule } = require('./previewModules.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');

class Element {
    constructor(tag) {
        this.tag = tag;
        this.children = [];
        this.dataset = {};
        this.value = '';
        this.required = false;
        this.error = '';
    }
    append(...children) {
        for (const child of children) if (child instanceof Element) child.parent = this;
        this.children.push(...children);
    }
    remove() {
        this.parent.children = this.parent.children.filter((child) => child !== this);
    }
    focus() {
        this.focused = true;
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0];
    }
    replaceChildren(...children) {
        this.children = children;
    }
    setAttribute() {}
    addEventListener() {}
    setCustomValidity(error) {
        this.error = error;
    }
    checkValidity() {
        return !this.error && (!this.required || this.value !== '');
    }
    reportValidity() {
        return this.checkValidity();
    }
    querySelectorAll(selector) {
        return walk(this, (node) => selector.split(',').includes(node.tag));
    }
}
class Select extends Element {}

test('tool picker labels use saved type and size without repeating default Tool N names', async () => {
    const { toolLabel, newTool } = await importPreviewModule('cam/cam-project.js');
    const text = (value) => ({ 'Face mill': 'Торцевая фреза', mm: 'мм' })[value] ?? value;
    const tool = { ...newTool(false, 6), type: 'face_mill', diameter: 50, name: 'Tool 6' };
    assert.equal(toolLabel(tool, text), 'T6 — Торцевая фреза Ø50 мм');
    assert.equal(toolLabel({ ...tool, name: 'My cutter' }, text), 'T6 — Торцевая фреза Ø50 мм — My cutter');
    assert.match(toolLabel(newTool(true, 3), text), /^T3 — 80° diamond insert$/);
});

test('checked nonadjacent operations display their own paths and rebased progress', async () => {
    const { selectedCamTrace } = await importPreviewModule('cam/cam-selection.js');
    const points = Float64Array.from(Array.from({ length: 18 }, (_, index) => index));
    const trace = {
        rapid: points.buffer,
        cutting: points.buffer.slice(0),
        progress: Uint32Array.from([0, 0, 2, 2, 4, 4, 6, 6]).buffer,
        complete: true,
        diagnostics: [],
        operations: ['a', 'b', 'c'].map((id, index) => ({
            id,
            name: id,
            kind: 'face',
            sheet: 0,
            state: 'current',
            start: index,
            end: index + 1,
            parameters: {},
        })),
    };
    assert.equal(selectedCamTrace(trace, []), trace);
    const selected = selectedCamTrace(trace, ['c', 'a']);
    assert.deepEqual([...new Float64Array(selected.cutting)], [0, 1, 2, 3, 4, 5, 12, 13, 14, 15, 16, 17]);
    assert.deepEqual([...new Uint32Array(selected.progress)], [0, 0, 2, 2, 4, 4]);
    assert.deepEqual(
        selected.operations.map(({ id, start, end }) => ({ id, start, end })),
        [
            { id: 'a', start: 0, end: 1 },
            { id: 'c', start: 1, end: 2 },
        ],
    );
    assert.equal(new Float64Array(trace.cutting).length, 18);
});
function walk(root, predicate) {
    return root.children.flatMap((child) =>
        child instanceof Element ? [...(predicate(child) ? [child] : []), ...walk(child, predicate)] : [],
    );
}
const field = (root, key) => walk(root, (node) => node.dataset.projectField === key)[0]?.children[1];
function change(root, key, value) {
    const input = field(root, key);
    assert.ok(input, key);
    input.value = value;
    input.onchange();
}

test('project form preserves full Setup, normalizes stocks, and retains string laser codes', async (t) => {
    const previousDocument = globalThis.document;
    const previousSelect = globalThis.HTMLSelectElement;
    globalThis.document = { createElement: (tag) => (tag === 'select' ? new Select(tag) : new Element(tag)) };
    globalThis.HTMLSelectElement = Select;
    t.after(() => {
        globalThis.document = previousDocument;
        globalThis.HTMLSelectElement = previousSelect;
    });
    const { projectForms, defaultSetup } = await importPreviewModule('cam/cam-project.js');
    const root = new Element('root');
    const original = {
        ...structuredClone(defaultSetup),
        post_formats: [['fanuc', 'keep', 3]],
        comment: 'saved',
        futureSetup: { offsets: [1, 2], extra: null },
    };
    let changes = 0;
    const ui = projectForms(
        root,
        { setup: original, tools: [] },
        undefined,
        () => changes++,
        (text) => text,
    );
    assert.deepEqual(ui.draft(), {});
    change(root, 'wcs', 'G55');
    assert.deepEqual(ui.draft().setup.post_formats, original.post_formats);
    assert.deepEqual(ui.draft().setup.futureSetup, original.futureSetup);
    assert.equal(original.wcs, 'G54');
    for (const [key, value] of [
        ['stock', '2,1,-1,1,-1,1'],
        ['milling_cylinder', '0,0,0,-2,1'],
        ['milling_cylinder', '0,0,8,1,0'],
    ]) {
        change(root, key, value);
        assert.equal(ui.valid(), false);
        assert.deepEqual(ui.draft().setup.stock, original.stock);
        change(root, key, key === 'stock' ? original.stock.join(',') : '');
    }
    change(root, 'milling_cylinder', '10, 20, 8, -5, 0');
    assert.deepEqual(ui.draft().setup.stock, [6, 14, 16, 24, -5, 0]);
    change(root, 'stock', '-20,20,-20,20,-10,0');
    assert.equal(ui.draft().setup.milling_cylinder, null);
    change(root, 'machine', 'turning');
    assert.equal(field(root, 'stock'), undefined);
    assert.deepEqual(ui.draft().setup.stock, [-25, 25, -25, 25, -100, 0]);
    change(root, 'turning_stock', '40,40,100,0');
    assert.equal(ui.valid(), false);
    assert.deepEqual(ui.draft().setup.turning_stock, [50, 0, 100, 0]);
    change(root, 'turning_stock', '40,12,60,2');
    assert.equal(ui.valid(), true);
    change(root, 'machine', 'cutting');
    assert.equal(ui.draft().setup.turning_stock, null);
    assert.equal(ui.draft().setup.postprocessor, 'amada_laser');
    change(root, 'laser_thickness', '.120');
    assert.equal(ui.draft().setup.laser_thickness, '.120');
    assert.ok(changes >= 6);
    ui.accept({ operations: [] });
    assert.deepEqual(ui.draft(), {});
    assert.equal(field(root, 'laser_thickness').value, '.120');
});

test('project forms restore step snapshots and keep native-applied values as the new baseline', async (t) => {
    const previousDocument = globalThis.document;
    const previousSelect = globalThis.HTMLSelectElement;
    globalThis.document = { createElement: (tag) => (tag === 'select' ? new Select(tag) : new Element(tag)) };
    globalThis.HTMLSelectElement = Select;
    t.after(() => {
        globalThis.document = previousDocument;
        globalThis.HTMLSelectElement = previousSelect;
    });
    const { projectForms, defaultSetup } = await importPreviewModule('cam/cam-project.js');
    const root = new Element('root');
    const tool = { number: 1, name: 'T1', type: 'mill_flat', diameter: 10, h: 1, d: 1 };
    let changes = 0;
    const ui = projectForms(
        root,
        { setup: structuredClone(defaultSetup), tools: [tool] },
        undefined,
        () => changes++,
        (text) => text,
    );
    change(root, 'wcs', 'G55');
    change(root, 'name', '2000');
    assert.equal(ui.draft().setup.wcs, 'G55');
    assert.equal(ui.draft().setup.name, '2000');
    ui.restore({ operations: [], setup: { ...structuredClone(defaultSetup), wcs: 'G55' } });
    assert.equal(ui.draft().setup.wcs, 'G55');
    assert.equal(field(root, 'name').value, '1000');
    ui.restore({ operations: [] });
    assert.deepEqual(ui.draft(), {});
    assert.equal(field(root, 'wcs').value, 'G54');
    ui.loadTools([{ number: 7, name: 'Loaded', type: 'mill_flat', diameter: 3, h: 7, d: 7 }]);
    ui.restore({ operations: [] });
    assert.equal(ui.tools(false)[0].number, 7);
    change(root, 'wcs', 'G56');
    ui.accept({ operations: [] });
    assert.deepEqual(ui.draft(), {});
    assert.equal(field(root, 'wcs').value, 'G56');
    ui.restore({ operations: [] });
    assert.equal(field(root, 'wcs').value, 'G56');
    assert.equal(ui.tools(false)[0].number, 7);
    assert.ok(changes >= 3);
});

test('a turning project with no stock cylinder stays valid and keeps turning_stock as null', async (t) => {
    const previousDocument = globalThis.document;
    const previousSelect = globalThis.HTMLSelectElement;
    globalThis.document = { createElement: (tag) => (tag === 'select' ? new Select(tag) : new Element(tag)) };
    globalThis.HTMLSelectElement = Select;
    t.after(() => {
        globalThis.document = previousDocument;
        globalThis.HTMLSelectElement = previousSelect;
    });
    const { projectForms, defaultSetup } = await importPreviewModule('cam/cam-project.js');
    const root = new Element('root');
    const setup = {
        ...structuredClone(defaultSetup),
        machine: 'turning',
        turning_stock: null,
        stock: [-25, 25, -25, 25, -100, 0],
        postprocessor: 'fanuc',
        comment: 'saved turning setup',
    };
    const ui = projectForms(
        root,
        { setup, tools: [] },
        undefined,
        () => {},
        (text) => text,
    );
    const turningStock = field(root, 'turning_stock');
    assert.equal(turningStock.required, false);
    assert.equal(turningStock.value, '');
    assert.equal(ui.valid(), true);
    change(root, 'comment', 'updated comment');
    assert.equal(ui.draft().setup.turning_stock, null);
    assert.deepEqual(ui.draft().setup.stock, setup.stock);
    assert.equal(ui.draft().setup.comment, 'updated comment');
    assert.equal(ui.valid(), true);
});

test('project tool forms show only the active machine family, add from the library and save back', async (t) => {
    const previousDocument = globalThis.document;
    const previousSelect = globalThis.HTMLSelectElement;
    globalThis.document = { createElement: (tag) => (tag === 'select' ? new Select(tag) : new Element(tag)) };
    globalThis.HTMLSelectElement = Select;
    t.after(() => {
        globalThis.document = previousDocument;
        globalThis.HTMLSelectElement = previousSelect;
    });
    const { projectForms, defaultSetup } = await importPreviewModule('cam/cam-project.js');
    const root = new Element('root');
    let addKind;
    let saved;
    const ui = projectForms(
        root,
        {},
        undefined,
        () => {},
        (text) => text,
        undefined,
        async (isTurning) => {
            addKind = isTurning;
            return {
                number: 5,
                name: 'Mill',
                type: 'mill_flat',
                diameter: 12,
                h: 5,
                d: 5,
                tool_angle: 90,
                tip_diameter: 0,
                length: 50,
                flute_length: 30,
                body_length: 20,
                shank_diameter: 12,
                corner_radius: 0,
                taper_angle: 6,
                tip_angle: 118,
                thread_root_diameter: 8,
                thread_angle: 60,
                thread_tip_width: 0.1,
                spindle_direction: 'cw',
            };
        },
        async (isTurning, tool) => {
            saved = { isTurning, number: tool.number };
        },
    );
    assert.equal(walk(root, (node) => node.tag === 'summary' && node.textContent === 'Turning tools').length, 0);
    const add = walk(root, (node) => node.tag === 'button' && node.textContent === 'Add from library');
    assert.equal(add.length, 1);
    await add[0].onclick();
    assert.equal(addKind, false);
    assert.equal(ui.draft().tools[0].number, 5);
    assert.equal(ui.draft().tools[0].h, 5);
    const entry = walk(root, (node) => node.tag === 'details' && node.open)[0];
    assert.ok(entry.querySelector('summary').focused);
    await walk(root, (node) => node.tag === 'button' && node.textContent === 'Save to library')[0].onclick();
    assert.deepEqual(saved, { isTurning: false, number: 5 });
    walk(root, (node) => node.tag === 'button' && node.textContent === 'Remove tool')[0].onclick();
    assert.deepEqual(ui.draft().tools, []);
    assert.equal(field(root, 'number'), undefined);

    const turningRoot = new Element('root');
    const turningUi = projectForms(
        turningRoot,
        { setup: { ...structuredClone(defaultSetup), machine: 'turning' } },
        undefined,
        () => {},
        (text) => text,
        undefined,
        async (isTurning) => {
            addKind = isTurning;
            return {
                number: 7,
                name: 'Turn',
                futureHolder: { id: 123 },
                spindle_direction: 'cw',
                insert: {
                    number: 7,
                    shape: 'diamond_80',
                    futureInsert: [1, 2, 3],
                    application: 'od',
                    nose_radius: 0.4,
                    insert_length: 12,
                    groove_width: 3,
                    orientation: 3,
                    drill_diameter: 10,
                },
            };
        },
        async (isTurning, tool) => {
            saved = { isTurning, number: tool.number };
        },
    );
    assert.equal(walk(turningRoot, (node) => node.tag === 'summary' && node.textContent === 'Milling tools').length, 0);
    const turningAdd = walk(turningRoot, (node) => node.tag === 'button' && node.textContent === 'Add from library');
    assert.equal(turningAdd.length, 1);
    await turningAdd[0].onclick();
    assert.equal(addKind, true);
    assert.equal(turningUi.draft().turning_tools[0].number, 7);
    assert.equal(turningUi.draft().turning_tools[0].insert.number, 7);
    change(turningRoot, 'number', '9');
    assert.equal(turningUi.draft().turning_tools[0].number, 9);
    assert.equal(turningUi.draft().turning_tools[0].insert.number, 9);
    assert.deepEqual(turningUi.draft().turning_tools[0].futureHolder, { id: 123 });
    assert.deepEqual(turningUi.draft().turning_tools[0].insert.futureInsert, [1, 2, 3]);
    await walk(turningRoot, (node) => node.tag === 'button' && node.textContent === 'Save to library')[0].onclick();
    assert.deepEqual(saved, { isTurning: true, number: 9 });
});

test('preview worker carries mixed tools and Setup for traces and drawing fallbacks', async (t) => {
    const previous = globalThis.self;
    let response;
    globalThis.self = {
        postMessage: (message) => {
            response = message;
        },
    };
    t.after(() => {
        globalThis.self = previous;
    });
    await importPreviewModule('workers/preview-worker.js');
    const metadata = {
        setup: { machine: 'milling', name: '1000' },
        tools: [
            { number: 1, name: 'Mill', diameter: 4 },
            { number: 2, name: 'Insert', insert: { number: 2 } },
        ],
    };
    const operation = {
        id: 'op1',
        parameters: { kind: 'face' },
        calculation_current: true,
        result_cache: {
            toolpath: {
                motions: [
                    { code: 'G1', end: [0, 0, 0] },
                    { code: 'G1', end: [10, 0, 0] },
                ],
            },
        },
    };
    for (const operations of [[operation], [], [{ ...operation, calculation_current: false }]]) {
        await globalThis.self.onmessage({
            data: {
                task: 'cnc',
                data: {
                    drawing: new TextEncoder().encode('drawing').buffer,
                    cam: new TextEncoder().encode(JSON.stringify({ ...metadata, operations })).buffer,
                },
            },
        });
        assert.equal(response.error, undefined, response.error);
        assert.deepEqual(response.result.setup, metadata.setup);
        assert.deepEqual(response.result.tools, metadata.tools);
        assert.ok(response.result.trace || response.result.drawing);
    }
});

test('CNC trace follows the tool of each completed move, skipping empty operations', async () => {
    const { camToolAt } = await importPreviewModule('cam/cam-selection.js');
    const mill = { number: 1, type: 'face_mill', diameter: 50 };
    const turning = { number: 1, insert: { shape: 'diamond_80' } };
    const at = camToolAt(
        [
            { start: 0, end: 0 },
            { start: 0, end: 2, kind: 'face', parameters: { common: { tool: 1 } } },
            { start: 2, end: 3, kind: 'turn_face', parameters: { insert: { number: 1 } } },
            { start: 3, end: 5, kind: 'drilling', parameters: { common: { tool: 2, diameter: 10 } } },
            { start: 5, end: 6, kind: 'profile', parameters: {} },
        ],
        [turning, mill],
    );
    assert.equal(at(0), mill);
    assert.equal(at(2), mill);
    assert.equal(at(3), turning);
    assert.equal(at(4).type, 'drill');
    assert.equal(at(5).diameter, 10);
    assert.equal(at(6), undefined);
});
