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
    stroke: () => calls.push(['stroke', context.strokeStyle, context.lineWidth]),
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

test('drawing tools have distinct SVG icons and Russian labels', async () => {
    const { readFile } = require('node:fs/promises');
    const path = require('node:path');
    const { TOOL_GROUPS } = await import('../resources/recipe-editor/drawing-editor/commands/catalog.js');
    const ru = require('../l10n/bundle.l10n.ru.json');
    const icons = new Map();
    for (const [group, commands] of TOOL_GROUPS) {
        assert.ok(ru[group], group);
        for (const [command, icon] of commands) {
            assert.ok(ru[command], command);
            if (command === 'Dimension' || !command.endsWith(' dimension')) {
                assert.ok(!icons.has(icon), `${command} shares ${icon} with ${icons.get(icon)}`);
                icons.set(icon, command);
            }
            const file = path.join(__dirname, '../resources/recipe-editor/icons', icon + '.svg');
            assert.match(await readFile(file, 'utf8'), /<svg[\s>]/, command);
        }
    }
    const settings = await readFile(path.join(__dirname, '../resources/recipe-editor/icons/settings.svg'), 'utf8');
    assert.match(settings, /stroke="#3b82f6"/);
});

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
    for (const mode of ['Line', 'Rectangle']) {
        tools.find((button) => button.dataset.mode === mode).onclick();
        const coordinate = element('coordinate');
        coordinate.value = '1,2';
        coordinate.events.keydown[0]({ key: 'Enter', target: coordinate, preventDefault() {} });
        calls.length = 0;
        element('canvas').events.pointermove[0]({ clientX: 200, clientY: 200 });
        assert.ok(names().has('lineTo'));
        assert.ok(calls.some(([op, dash]) => op === 'setLineDash' && dash.join() === '4,2'));
        assert.ok(calls.some(([op, , , radius]) => op === 'arc' && radius === 5));
        assert.ok(
            calls.filter(([op, color, width]) => op === 'stroke' && color === '#3b82f6' && width === 1).length >= 2,
        );
        assert.ok(!calls.some(([op, label]) => op === 'fillText' && label === 'Grid'));
        assert.ok(!names().has('strokeRect'));
    }

    drawing.load({
        entities: [
            {
                id: 1,
                kind: 'polyline',
                closed: true,
                layer: '0',
                vertices: [
                    [0, 0, 0],
                    [20, 0, 0],
                    [20, 20, 0],
                    [0, 20, 0],
                ],
            },
        ],
        layers: { 0: { color: '#e4e6eb', visible: true, locked: false } },
    });
    tools.find((button) => button.dataset.mode === 'Offset').onclick();
    const before = drawing.getRevision();
    element('offset-side').value = 'outside';
    element('offset-corner').value = 'cut';
    element('value').value = '3';
    const [clientX, clientY] = drawing.worldToScreen([10, 0]);
    const canvas = element('canvas');
    const hasCorner = (distance) => {
        const [x, y] = drawing.worldToScreen([distance, distance]);
        return calls.some(([op, a, b]) => ['moveTo', 'lineTo'].includes(op) && Math.hypot(a - x, b - y) < 1e-6);
    };
    calls.length = 0;
    canvas.events.pointermove[0]({ clientX, clientY });
    assert.ok(hasCorner(-3));
    calls.length = 0;
    element('offset-side').value = 'both';
    element('offset-right-distance').value = '2';
    element('offset-side').events.input[0]();
    assert.ok(hasCorner(3) && hasCorner(-2));
    assert.ok(!hasCorner(-3));
    calls.length = 0;
    canvas.events.pointerleave[0]();
    assert.ok(!hasCorner(3) && !hasCorner(-2));
    assert.equal(drawing.getRevision(), before);

    const finite = {
        id: 1,
        kind: 'line',
        vertices: [
            [0, 0, 0],
            [10, 10, 0],
        ],
        closed: false,
        layer: '0',
    };
    const layers = { 0: { color: '#e4e6eb', visible: true, locked: false } };
    drawing.load({ entities: [finite], layers });
    const fitted = drawing.getViewState().view;
    drawing.load({
        entities: [finite, { id: 2, kind: 'xline', p: [100000, 5], direction: [1, 0], layer: '0' }],
        layers,
    });
    assert.deepEqual(drawing.getViewState().view, fitted);
    for (const deltaY of [-120, 240]) {
        calls.length = 0;
        canvas.events.wheel[0]({ clientX: 400, clientY: 300, deltaY, preventDefault() {} });
        const stroke = calls.findIndex(([op, color]) => op === 'stroke' && color === '#ff80c0');
        assert.ok(stroke > 1);
        assert.ok(calls[stroke - 2][1] <= 0 && calls[stroke - 1][1] >= 800);
        assert.equal(calls[stroke - 1][2], drawing.worldToScreen([0, 5])[1]);
    }

    // The cursor is within snap tolerance of the source. The fixed distance
    // must use the actual side of the pointer, even after snapping to the line.
    drawing.load({
        entities: [
            {
                ...finite,
                vertices: [
                    [0, 0, 0],
                    [20, 0, 0],
                ],
            },
        ],
        layers,
    });
    tools.find((button) => button.dataset.mode === 'Parallel line').onclick();
    element('infinite').checked = true;
    element('infinite').events.change[0]();
    element('parallel-offset').value = '3';
    const [px, py] = drawing.worldToScreen([10, 0]);
    const pick = { button: 0, clientX: px, clientY: py };
    canvas.events.pointerdown[0](pick);
    const revision = drawing.getRevision();
    calls.length = 0;
    canvas.events.pointermove[0]({ ...pick, clientY: py + 2 });
    const previewAt = (y) =>
        calls.some(
            ([op, x, sy], i) =>
                op === 'lineTo' &&
                x >= 800 &&
                Math.abs(sy - drawing.worldToScreen([0, y])[1]) < 1e-6 &&
                calls[i + 1]?.[1] === '#3b82f6',
        );
    assert.ok(previewAt(-3));
    assert.ok(!previewAt(3));
    calls.length = 0;
    element('parallel-both').checked = true;
    element('parallel-both').events.input[0]();
    assert.ok(previewAt(-3) && previewAt(3));
    assert.equal(drawing.getRevision(), revision);
    canvas.events.pointerdown[0]({ ...pick, clientY: py + 2 });
    assert.deepEqual(
        drawing
            .getDocument()
            .entities.slice(1)
            .map((e) => e.p[1]),
        [3, -3],
    );

    drawing.load({ entities: [], layers });
    tools.find((button) => button.dataset.mode === 'Line').onclick();
    for (const p of [
        [10, 20],
        [30, 40],
    ]) {
        const [x, y] = drawing.worldToScreen(p);
        canvas.events.pointerdown[0]({ button: 0, clientX: x, clientY: y });
    }
    assert.deepEqual([Number(element('coordinate').value), Number(element('coordinate-y').value)], [10, 20]);

    const point = [5, 10];
    drawing.load({
        entities: [{ id: 1, kind: 'point', p: point, layer: '0' }],
        layers: { 0: { color: '#e4e6eb', visible: true, locked: false } },
    });
    for (const deltaY of [-120, 240]) {
        calls.length = 0;
        canvas.events.wheel[0]({ clientX: 0, clientY: 0, deltaY, preventDefault() {} });
        const [x, y] = drawing.worldToScreen(point);
        const index = calls.findIndex(([op, a, b, radius]) => op === 'arc' && a === x && b === y && radius === 3);
        assert.ok(index >= 0);
        assert.equal(calls[index + 1][0], 'fill');
        assert.equal(calls[index + 2][0], 'stroke');
    }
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
        const store = {
            document: { entities: [], layers },
            selectedEntities: () => [],
            change: (mutate) => mutate(),
        };
        const panel = createLayersPanel({ store, inspecting: false, refresh: () => {} });
        panel.render();
        const rendered = find('layers').children;
        assert.equal(rendered.length, 2);
        panel.render();
        assert.equal(find('layers').children, rendered, 'unchanged layers must reuse DOM rows');

        layers.Wall.visible = false;
        panel.render();
        assert.equal(find('layers').children, rendered, 'property updates must not rebuild rows');
        assert.equal(rendered[1].children[1].checked, false);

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
