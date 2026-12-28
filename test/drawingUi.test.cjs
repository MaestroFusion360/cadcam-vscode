const assert = require('node:assert/strict');
const { test } = require('node:test');

const port = '../resources/recipe-editor/drawing-editor/';

class FakeElement {
    constructor(tag = 'div') {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.parentNode = null;
        this.dataset = {};
        this.attributes = {};
        this.classes = new Set();
        this.events = {};
        this.hidden = false;
        this.disabled = false;
        this.checked = false;
        this.value = '';
        this.textContent = '';
        this.title = '';
        this.id = '';
        this.clientWidth = 0;
        this.offsetWidth = 0;
        this.offsetHeight = 0;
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
        this.style = {
            setProperty: (name, value) => {
                this.style[name] = value;
            },
            removeProperty: (name) => {
                delete this.style[name];
            },
        };
    }

    addEventListener(name, callback) {
        (this.events[name] ??= []).push(callback);
    }

    setAttribute(name, value) {
        this.attributes[name] = String(value);
        if (name === 'id') this.id = String(value);
    }

    append(...nodes) {
        for (const node of nodes) {
            if (node && typeof node === 'object') node.parentNode = this;
            this.children.push(node);
        }
    }

    replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
    }

    contains(node) {
        if (node === this) return true;
        return this.children.some((child) => child?.contains?.(node));
    }

    focus() {
        globalThis.document.activeElement = this;
    }

    getBoundingClientRect() {
        return this._rect ?? { left: 0, top: 0, width: this.clientWidth, height: 0 };
    }

    setPointerCapture() {}

    releasePointerCapture() {}
}

function fakeDocument(ids = {}) {
    const elements = new Map();
    const document = {
        body: new FakeElement('body'),
        activeElement: null,
        createElement: (tag) => new FakeElement(tag),
        getElementById: (id) => elements.get(id) ?? null,
        addEventListener() {},
        querySelectorAll: () => [],
    };
    document.activeElement = document.body;
    for (const [id, node] of Object.entries(ids)) {
        node.id = id;
        elements.set(id, node);
    }
    globalThis.document = document;
    globalThis.window = { innerWidth: 1280, innerHeight: 800, addEventListener() {} };
    return { document, elements };
}

function dispatch(node, type, event = {}) {
    for (const callback of node.events[type] ?? []) callback({ preventDefault() {}, ...event });
}

test('panel splitters clamp widths, persist the layout and reset with a double-click', async () => {
    const workspace = new FakeElement('main');
    workspace._rect = { left: 0, top: 0, width: 1000, height: 800 };
    const left = new FakeElement('aside');
    left._rect = { left: 0, top: 0, width: 200, height: 800 };
    const right = new FakeElement('aside');
    right._rect = { left: 700, top: 0, width: 300, height: 800 };
    const leftHandle = new FakeElement('div');
    const rightHandle = new FakeElement('div');
    fakeDocument({
        'recipe-workspace': workspace,
        'recipe-left-panel': left,
        'recipe-right-panel': right,
        'left-splitter': leftHandle,
        'right-splitter': rightHandle,
    });
    const stored = new Map();
    globalThis.localStorage = {
        getItem: (key) => stored.get(key) ?? null,
        setItem: (key, value) => stored.set(key, String(value)),
        removeItem: (key) => stored.delete(key),
    };
    globalThis.ResizeObserver = class {
        observe() {}
    };
    const { bindSplitters } = await import('../resources/recipe-editor/js/ui/splitters.js');
    bindSplitters();
    assert.equal(workspace.style['--recipe-left-width'], undefined);

    dispatch(leftHandle, 'pointerdown', { button: 0, pointerId: 1, clientX: 100 });
    dispatch(leftHandle, 'pointermove', { pointerId: 1, clientX: 160 });
    dispatch(leftHandle, 'pointerup', { pointerId: 1 });
    assert.equal(workspace.style['--recipe-left-width'], '260px');
    assert.equal(workspace.style['--recipe-right-width'], '300px');
    assert.deepEqual(JSON.parse(stored.get('cadcam.drawing.layout')), { left: 260, right: 300 });
    assert.equal(leftHandle.attributes['aria-valuenow'], '260');

    dispatch(leftHandle, 'pointerdown', { button: 0, pointerId: 2, clientX: 200 });
    dispatch(leftHandle, 'pointermove', { pointerId: 2, clientX: 900 });
    dispatch(leftHandle, 'pointerup', { pointerId: 2 });
    assert.equal(workspace.style['--recipe-left-width'], '468px');
    assert.ok(1000 - 468 - 300 - 12 >= 220);

    delete workspace.style['--recipe-left-width'];
    delete workspace.style['--recipe-right-width'];
    bindSplitters();
    assert.equal(workspace.style['--recipe-left-width'], '468px');
    assert.equal(workspace.style['--recipe-right-width'], '300px');

    dispatch(leftHandle, 'dblclick');
    assert.equal(workspace.style['--recipe-left-width'], undefined);
    assert.equal(workspace.style['--recipe-right-width'], '300px');
    assert.deepEqual(JSON.parse(stored.get('cadcam.drawing.layout')), { right: 300 });
});

test('drawing settings share one text size and place Ortho with Polar in one row', () => {
    const { readFileSync } = require('node:fs');
    const path = require('node:path');
    const css = readFileSync(path.join(__dirname, '../resources/recipe-editor/css/editors/drawing.css'), 'utf8');
    assert.match(css, /#drawing-settings\s*\{[^}]*font-size:\s*12px;/);
    assert.match(css, /#polar-settings\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/);
    assert.match(css, /\.check-row\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/);
    assert.match(css, /\.check-row \.check-field\s*\{\s*margin:\s*0;\s*\}/);
});

test('layer rows use distinct visibility and lock icons and a restrained active highlight', () => {
    const { readFileSync } = require('node:fs');
    const path = require('node:path');
    const lists = readFileSync(path.join(__dirname, '../resources/recipe-editor/css/ui/lists.css'), 'utf8');
    const drawing = readFileSync(path.join(__dirname, '../resources/recipe-editor/css/editors/drawing.css'), 'utf8');
    assert.match(lists, /#layers \.layer \.layer-visibility\s*\{[^}]*eye\.svg/);
    assert.match(lists, /#layers \.layer \.layer-visibility:not\(:checked\)\s*\{[^}]*eye-off\.svg/);
    assert.match(lists, /#layers \.layer \.layer-lock\s*\{[^}]*lock-open\.svg/);
    assert.match(lists, /#layers \.layer \.layer-lock:checked\s*\{[^}]*lock\.svg/);
    assert.match(lists, /\.layer\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 18px 18px 18px;/);
    assert.match(lists, /\.layer input\[type='color'\]\s*\{[^}]*border-radius:\s*var\(--recipe-radius\);/);
    assert.match(lists, /\.layer\.layerActive\s*\{[^}]*color-mix\(in srgb, var\(--recipe-accent\) 20%/);
    assert.match(drawing, /#assignLayer:disabled\s*\{\s*opacity:/);
});

test('scene splitter layout uses its own storage and resets only the changed panel', async () => {
    const workspace = new FakeElement('main');
    workspace._rect = { left: 0, top: 0, width: 1000, height: 800 };
    const left = new FakeElement('aside');
    left._rect = { left: 0, top: 0, width: 200, height: 800 };
    const right = new FakeElement('aside');
    right._rect = { left: 700, top: 0, width: 300, height: 800 };
    const leftHandle = new FakeElement('div');
    const rightHandle = new FakeElement('div');
    fakeDocument({
        'recipe-workspace': workspace,
        'recipe-left-panel': left,
        'recipe-right-panel': right,
        'left-splitter': leftHandle,
        'right-splitter': rightHandle,
    });
    const stored = new Map();
    globalThis.localStorage = {
        getItem: (key) => stored.get(key) ?? null,
        setItem: (key, value) => stored.set(key, String(value)),
        removeItem: (key) => stored.delete(key),
    };
    globalThis.ResizeObserver = class {
        observe() {}
    };
    const { bindSplitters } = await import('../resources/recipe-editor/js/ui/splitters.js');
    bindSplitters({ storageKey: 'cadcam.scene.layout' });

    dispatch(rightHandle, 'pointerdown', { button: 0, pointerId: 1, clientX: 700 });
    dispatch(rightHandle, 'pointermove', { pointerId: 1, clientX: 660 });
    dispatch(rightHandle, 'pointerup', { pointerId: 1 });
    assert.equal(workspace.style['--recipe-left-width'], '200px');
    assert.equal(workspace.style['--recipe-right-width'], '340px');
    assert.equal(rightHandle.attributes['aria-valuenow'], '340');
    assert.deepEqual(JSON.parse(stored.get('cadcam.scene.layout')), { left: 200, right: 340 });
    assert.equal(stored.has('cadcam.drawing.layout'), false);

    right._rect.width = 340;
    dispatch(rightHandle, 'keydown', { key: 'ArrowLeft' });
    assert.equal(workspace.style['--recipe-right-width'], '356px');
    dispatch(rightHandle, 'dblclick');
    assert.equal(workspace.style['--recipe-left-width'], '200px');
    assert.equal(workspace.style['--recipe-right-width'], undefined);
    assert.deepEqual(JSON.parse(stored.get('cadcam.scene.layout')), { left: 200 });
});

test('canvas context menu follows selection and command state', async () => {
    const grid = new FakeElement('input');
    grid.checked = true;
    const { document } = fakeDocument({ grid });
    globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    const dimension = { id: 4, kind: 'dimension', layer: '0' };
    let selection = new Set();
    const calls = [];
    const store = {
        get selection() {
            return selection;
        },
        selectedEntities: () => (selection.has(dimension.id) ? [dimension] : []),
        editable: () => true,
        canUndo: () => true,
        canRedo: () => false,
        setSelection: (ids) => {
            selection = new Set(ids);
        },
        travel: (back) => calls.push(['travel', back]),
    };
    const session = { mode: 'Select' };
    const commands = {
        activate: (name) => calls.push(['activate', name]),
        beginClipboard: (kind) => actions.push(['clipboard', kind]),
        cancel: () => calls.push(['cancel']),
    };
    let hit = () => null;
    const actions = [];
    const { createCanvasContextMenu } = await import(port + 'ui/context-menu.js');
    const menuApi = createCanvasContextMenu({
        store,
        session,
        commands,
        hit: (point) => hit(point),
        hasClipboard: () => true,
        selectAll: () => actions.push('selectAll'),
        clearSelection: () => actions.push('clearSelection'),
        toggleGrid: () => actions.push('toggleGrid'),
        fit: () => actions.push('fit'),
        refresh: () => actions.push('refresh'),
        tell: () => {},
        openText: () => actions.push('openText'),
        openTolerance: (entity) => actions.push(['openTolerance', entity.id]),
    });
    const menu = document.body.children.find((child) => child.id === 'canvas-context-menu');
    assert.ok(menu);
    assert.equal(menu.hidden, true);
    const labels = () =>
        menu.children.filter((child) => child.tagName === 'BUTTON').map((child) => child.children[1].textContent);
    const item = (label) =>
        menu.children.find((child) => child.tagName === 'BUTTON' && child.children[1]?.textContent === label);

    menuApi.open(100, 100, [0, 0]);
    assert.equal(menu.hidden, false);
    let prevented = false;
    let stopped = false;
    menu.events.contextmenu[0]({
        preventDefault() {
            prevented = true;
        },
        stopPropagation() {
            stopped = true;
        },
    });
    assert.ok(prevented && stopped);
    assert.deepEqual(labels(), ['Undo', 'Redo', 'Cut', 'Copy', 'Paste', 'Delete', 'Edit', 'Grid']);
    assert.equal(item('Cut').disabled, true);
    assert.equal(item('Edit').disabled, true);
    menuApi.close();
    selection = new Set([4]);
    menuApi.open(120, 120, [0, 0]);
    assert.equal(item('Edit').disabled, false);
    item('Edit').events.click[0]();
    assert.deepEqual(actions.at(-1), ['openTolerance', 4]);

    menuApi.open(125, 125, [7, 8]);
    item('Copy').events.click[0]();
    assert.deepEqual(actions.at(-1), ['clipboard', 'copy']);
    menuApi.open(126, 126, [9, 10]);
    item('Paste').events.click[0]();
    assert.deepEqual(actions.at(-1), ['clipboard', 'paste']);

    selection = new Set();
    hit = () => ({ entity: dimension });
    actions.length = 0;
    menuApi.open(130, 130, [0, 0]);
    assert.equal(selection.has(4), true);
    assert.ok(actions.includes('refresh'));
    assert.ok(labels().includes('Edit'));
    menuApi.close({ restoreFocus: true });

    session.mode = 'Horizontal dimension';
    selection = new Set();
    menuApi.open(140, 140, [0, 0]);
    assert.equal(labels()[0], 'Undo');
    menu.events.keydown[0]({ key: 'Escape', preventDefault() {} });
    assert.equal(menu.hidden, true);
});

test('Measure preview draws the live segment and keeps the final result', async () => {
    const measureKind = new FakeElement('select');
    measureKind.value = 'distance';
    fakeDocument({ 'measure-kind': measureKind });
    const calls = [];
    const context = {
        strokeStyle: '#3b82f6',
        fillStyle: '',
        font: '',
        textAlign: '',
        textBaseline: '',
        save() {
            calls.push(['save']);
        },
        restore() {
            calls.push(['restore']);
        },
        beginPath() {},
        arc(x, y, radius) {
            calls.push(['arc', x, y, radius]);
        },
        fill() {},
        fillText(text, x, y) {
            calls.push(['fillText', text, x, y]);
        },
    };
    const session = { mode: 'Measure', points: [[0, 0]], measurement: undefined };
    const pointer = { mouse: [3, 4] };
    const { createPreviewPainter } = await import(port + 'commands/preview.js');
    const paint = createPreviewPainter({
        hit: () => null,
        editing: { referenceCommands: new Set() },
        renderer: {
            context,
            screen: (point) => [point[0] * 4, -point[1] * 4],
            strokeLine: (a, b) => calls.push(['line', a, b]),
        },
        viewport: { zoom: 4 },
        store: {},
        session,
        pointer,
        measurements: { lengthText: (value) => String(value), displayUnit: 'mm' },
        inputs: {},
        transforms: {},
        arrays: {},
        entities: {},
        tell: (text) => calls.push(['tell', text]),
        clipboard: { preview: () => [] },
    });

    paint();
    assert.ok(calls.some(([op, text]) => op === 'fillText' && text === '5 mm'));
    assert.ok(calls.some(([op]) => op === 'line'));
    assert.ok(calls.some(([op, text]) => op === 'tell' && text === 'Distance 5 mm | ΔX 3 | ΔY 4'));

    calls.length = 0;
    session.points = [];
    session.measurement = { a: [0, 0], b: [3, 0] };
    pointer.mouse = [9, 9];
    paint();
    assert.ok(calls.some(([op, text]) => op === 'fillText' && text === '3 mm'));
    assert.ok(!calls.some(([op]) => op === 'tell'));
});

test('Paste insertion shows a ghost preview of the clipboard geometry', async () => {
    fakeDocument({});
    const { createPreviewPainter } = await import(port + 'commands/preview.js');
    const calls = [];
    const copied = {
        kind: 'line',
        vertices: [
            [0, 0, 0],
            [10, 0, 0],
        ],
        closed: false,
        layer: '0',
    };
    const paint = createPreviewPainter({
        hit: () => null,
        editing: {},
        renderer: {
            context: { strokeStyle: '#3b82f6' },
            screen: (point) => point,
            draw: (entity, dash, ghost) => calls.push([entity, dash, ghost]),
        },
        viewport: { zoom: 4 },
        store: {},
        session: { mode: 'Paste insertion point', points: [], measurement: undefined },
        pointer: { mouse: [5, 5] },
        measurements: {},
        inputs: {},
        transforms: {},
        arrays: {},
        entities: {},
        tell: () => {},
        clipboard: { preview: () => [copied] },
    });
    paint();
    assert.deepEqual(calls, [[copied, false, true]]);
});
