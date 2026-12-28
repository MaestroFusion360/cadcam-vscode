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
        this.children.push(...children);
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
    const { toolLabel, newTool } = await import('../src/preview/webview/cam-project.js');
    const text = (value) => ({ 'Face mill': 'Торцевая фреза', mm: 'мм' })[value] ?? value;
    const tool = { ...newTool(false, 6), type: 'face_mill', diameter: 50, name: 'Tool 6' };
    assert.equal(toolLabel(tool, text), 'T6 — Торцевая фреза Ø50 мм');
    assert.equal(toolLabel({ ...tool, name: 'My cutter' }, text), 'T6 — Торцевая фреза Ø50 мм — My cutter');
    assert.match(toolLabel(newTool(true, 3), text), /^T3 — 80° diamond insert$/);
});

test('checked nonadjacent operations display their own paths and rebased progress', async () => {
    const { selectedCamTrace } = await import('../src/preview/webview/cam-selection.js');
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
    const { projectForms, defaultSetup } = await import('../src/preview/webview/cam-project.js');
    const root = new Element('root');
    const original = { ...structuredClone(defaultSetup), post_formats: [['fanuc', 'keep', 3]], comment: 'saved' };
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
    assert.equal(original.wcs, 'G54');
    change(root, 'milling_cylinder', '10, 20, 8, -5, 0');
    assert.deepEqual(ui.draft().setup.stock, [6, 14, 16, 24, -5, 0]);
    change(root, 'stock', '-20,20,-20,20,-10,0');
    assert.equal(ui.draft().setup.milling_cylinder, null);
    change(root, 'machine', 'turning');
    assert.equal(field(root, 'stock'), undefined);
    assert.deepEqual(ui.draft().setup.stock, [-25, 25, -25, 25, -100, 0]);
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
    const { projectForms, defaultSetup } = await import('../src/preview/webview/cam-project.js');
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
    const { projectForms, defaultSetup } = await import('../src/preview/webview/cam-project.js');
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

test('tool forms add both families, keep insert numbering, and send an empty replacement on removal', async (t) => {
    const previousDocument = globalThis.document;
    const previousSelect = globalThis.HTMLSelectElement;
    globalThis.document = { createElement: (tag) => (tag === 'select' ? new Select(tag) : new Element(tag)) };
    globalThis.HTMLSelectElement = Select;
    t.after(() => {
        globalThis.document = previousDocument;
        globalThis.HTMLSelectElement = previousSelect;
    });
    const { projectForms } = await import('../src/preview/webview/cam-project.js');
    const root = new Element('root');
    const ui = projectForms(
        root,
        {},
        undefined,
        () => {},
        (text) => text,
    );
    walk(root, (node) => node.tag === 'button' && node.textContent === 'Add tool')[0].onclick();
    assert.equal(ui.draft().tools[0].number, 1);
    walk(root, (node) => node.tag === 'button' && node.textContent === 'Remove tool')[0].onclick();
    assert.deepEqual(ui.draft().tools, []);
    walk(root, (node) => node.tag === 'button' && node.textContent === 'Add tool')[1].onclick();
    change(root, 'number', '7');
    assert.equal(ui.draft().turning_tools[0].number, 7);
    assert.equal(ui.draft().turning_tools[0].insert.number, 7);
    change(root, 'stock', '1,2');
    assert.equal(ui.valid(), false);
    change(root, 'stock', '-1,1,-1,1,-1,0');
    assert.equal(ui.valid(), true);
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
    await import('../src/preview/webview/preview-worker.mjs');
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
