const assert = require('node:assert/strict');
const { test } = require('node:test');

class Element {
    constructor(tag = 'div') {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.dataset = {};
        this.events = {};
        this.attributes = {};
        this.value = '';
        this.checked = false;
        this.min = '';
        this.open = false;
        this.classes = new Set();
        this.classList = {
            add: (name) => this.classes.add(name),
            remove: (name) => this.classes.delete(name),
            contains: (name) => this.classes.has(name),
            toggle: (name, force) => {
                const enabled = force === undefined ? !this.classes.has(name) : force;
                if (enabled) this.classes.add(name);
                else this.classes.delete(name);
            },
        };
    }

    addEventListener(name, callback) {
        (this.events[name] ??= []).push(callback);
    }

    setAttribute(name, value) {
        this.attributes[name] = value;
    }

    append(...children) {
        this.children.push(...children);
    }

    prepend(...children) {
        this.children.unshift(...children);
    }

    replaceChildren(...children) {
        this.children = children;
    }

    add(child) {
        this.children.push(child);
    }

    focus() {
        globalThis.document.activeElement = this;
    }

    select() {}

    showModal() {
        this.open = true;
    }

    close() {
        this.open = false;
    }

    setCustomValidity() {}

    getContext() {
        return context;
    }

    getBoundingClientRect() {
        return { left: 0, top: 0, width: 800, height: 600 };
    }
}

const calls = [];
const context = {
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore']),
    beginPath: () => calls.push(['beginPath']),
    moveTo: (...args) => calls.push(['moveTo', ...args]),
    lineTo: (...args) => calls.push(['lineTo', ...args]),
    arc: (...args) => calls.push(['arc', ...args]),
    closePath: () => calls.push(['closePath']),
    stroke: () => calls.push(['stroke']),
    fill: (...args) => calls.push(['fill', ...args]),
    fillRect: (...args) => calls.push(['fillRect', ...args]),
    strokeRect: (...args) => calls.push(['strokeRect', ...args]),
    clearRect: (...args) => calls.push(['clearRect', ...args]),
    setTransform: (...args) => calls.push(['setTransform', ...args]),
    setLineDash: (...args) => calls.push(['setLineDash', ...args]),
    translate: (...args) => calls.push(['translate', ...args]),
    rotate: (...args) => calls.push(['rotate', ...args]),
    clip: (...args) => calls.push(['clip', ...args]),
    fillText: (...args) => calls.push(['fillText', ...args]),
    measureText: (text) => {
        calls.push(['measureText', text]);
        return { width: text.length };
    },
};

const resizeCallbacks = [];

test('drawing renderer draws geometry, grid, text, selection and command previews', async () => {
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
        activeElement: undefined,
    };
    globalThis.Option = Element;
    globalThis.ResizeObserver = class {
        constructor(callback) {
            resizeCallbacks.push(callback);
        }
        observe() {}
    };
    globalThis.window = { addEventListener() {} };
    globalThis.devicePixelRatio = 2;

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
        'offset-corner': 'round',
    }))
        element(id).value = String(value);
    element('grid').checked = true;

    const { initializeDrawing } = await import('../resources/recipe-editor/drawing-editor/app.js');
    const drawing = initializeDrawing();
    resizeCallbacks[0]();

    const names = () => new Set(calls.map(([name]) => name));
    assert.ok(names().has('clearRect'));
    assert.ok(names().has('fillRect'));
    assert.ok(calls.some(([type, text, x, y]) => type === 'fillText' && text === 'X' && x === 443 && y === 300));
    assert.ok(calls.some(([type, text, x, y]) => type === 'fillText' && text === 'Y' && x === 400 && y === 257));

    calls.length = 0;
    element('grid').checked = false;
    element('canvas').events.wheel[0]({ clientX: 0, clientY: 0, deltaY: 110, preventDefault() {} });
    const [originX, originY] = drawing.worldToScreen([0, 0]);
    assert.notEqual(originX, 400);
    assert.ok(
        calls.some(
            ([type, text, x, y]) =>
                type === 'fillText' && text === 'X' && Math.abs(x - originX - 43) < 1e-8 && y === originY,
        ),
    );
    element('grid').checked = true;

    calls.length = 0;
    drawing.load({
        entities: [
            {
                id: 1,
                kind: 'line',
                vertices: [
                    [0, 0, 0],
                    [20, 10, 0],
                ],
                closed: false,
                layer: '0',
            },
        ],
        layers: { 0: { color: '#e4e6eb', visible: true, locked: false } },
    });
    assert.ok(names().has('lineTo'));
    assert.ok(names().has('stroke'));

    calls.length = 0;
    drawing.load({
        entities: [
            {
                id: 1,
                kind: 'text',
                p: [0, 0],
                text: 'ABC',
                height: 5,
                width: 200,
                align: 'left',
                layer: '0',
            },
        ],
        layers: { 0: { color: '#e4e6eb', visible: true, locked: false } },
    });
    assert.ok(names().has('measureText'));
    assert.ok(names().has('fillText'));

    calls.length = 0;
    element('all').onclick();
    assert.ok(names().has('fillRect'), 'selection handles should be drawn');

    calls.length = 0;
    const tools = element('drawing-tool-groups').children.flatMap((section) => section.children[1].children);
    tools.find((button) => button.dataset.mode === 'Line').onclick();
    const coordinate = element('coordinate');
    coordinate.value = '1,2';
    coordinate.events.keydown[0]({ key: 'Enter', target: coordinate, preventDefault() {} });
    element('canvas').events.pointermove[0]({ clientX: 200, clientY: 200 });
    assert.ok(names().has('lineTo'));
    assert.ok(names().has('setLineDash'));
});

test('native drawing layer leaves imported text for the editable canvas', async (t) => {
    const { mkdtemp, rm, writeFile } = require('node:fs/promises');
    const os = require('node:os');
    const path = require('node:path');
    const { pathToFileURL } = require('node:url');
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam-native '));
    t.after(() => rm(root, { recursive: true, force: true }));
    const adapter = path.join(root, 'adapter.mjs');
    await writeFile(
        adapter,
        [
            'export async function createRecipeDrawing() {',
            '    return {',
            "        async open() { return { entities: [{ handle: 'A' }], unit: 1 }; },",
            '        sync(...args) { globalThis.__nativeSync = args; },',
            '    };',
            '}',
        ].join('\n'),
    );
    const { createNativeDrawingView } = await import('../resources/recipe-editor/drawing-editor/vscode/native-view.js');
    const host = { classList: { add() {}, remove() {} } };
    const ready = Promise.withResolvers();
    const view = createNativeDrawingView(host, ready.resolve);
    view.configure({ adapter: pathToFileURL(adapter).href, engine: 'unused' });
    const entity = {
        id: 1,
        kind: 'text',
        layer: '0',
        p: [0, 0],
        text: '30',
        height: 5,
        gostFont: 'GOST_AU',
        oblique: Math.PI / 9,
        widthFactor: 0.8,
    };
    const record = {
        id: 1,
        type: 'TEXT',
        tags: [
            [0, 'TEXT'],
            [5, 'A'],
            [67, 0],
            [410, 'MODEL'],
        ],
    };
    const layers = { 0: { color: '#e4e6eb', visible: true, locked: false } };
    view.open({ source: { tags: record.tags, entities: [record] }, initial: { entities: [entity], layers } });
    await ready.promise;
    globalThis.__nativeSync = undefined;
    const drawn = view.sync({ entities: [entity], layers }, new Set(), {
        width: 800,
        height: 600,
        ox: 0,
        oy: 0,
        zoom: 1,
    });
    assert.ok(drawn);
    assert.equal(drawn.has(1), false);
    assert.deepEqual(globalThis.__nativeSync[0].entities, []);
});

test('layers panel reuses rows on geometry refreshes and rebuilds for new documents', async () => {
    const ids = new Map();
    const find = (id) => {
        if (!ids.has(id)) ids.set(id, new Element());
        return ids.get(id);
    };
    const previousDocument = globalThis.document;
    const previousOption = globalThis.Option;
    globalThis.document = {
        getElementById: find,
        createElement: () => new Element(),
    };
    globalThis.Option = class Option extends Element {
        constructor(text, value) {
            super();
            this.textContent = text;
            this.value = value;
        }
    };
    try {
        const { createLayersPanel } = await import('../resources/recipe-editor/drawing-editor/ui/layers-panel.js');
        const layers = {
            0: { color: '#e4e6eb', visible: true, locked: false },
            Wall: { color: '#55aaff', visible: true, locked: false },
        };
        const store = { document: { entities: [], layers }, change: (mutate) => mutate() };
        const panel = createLayersPanel({ store, inspecting: false, refresh: () => {} });
        panel.render();
        const rendered = find('layers').children;
        assert.equal(rendered.length, 2);
        panel.render();
        assert.equal(find('layers').children, rendered, 'unchanged layers must reuse DOM rows');

        layers.Wall.visible = false;
        panel.render();
        assert.equal(find('layers').children, rendered, 'property updates must not rebuild rows');
        assert.equal(rendered[1].children[0].checked, false);

        store.document = {
            entities: [],
            layers: { ...layers, Details: { color: '#ffcc55', visible: true, locked: false } },
        };
        panel.render();
        assert.notEqual(find('layers').children, rendered, 'a new document must rebuild rows');
        assert.equal(find('layers').children.length, 3);
    } finally {
        globalThis.document = previousDocument;
        globalThis.Option = previousOption;
    }
});
