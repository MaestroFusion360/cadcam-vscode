const assert = require('node:assert/strict');
const { test } = require('node:test');
const { drawingLabelKeys } = require('../out/recipeEditor/drawingLabels');
const ru = require('../l10n/bundle.l10n.ru.json');

class Element {
    constructor(tag = 'div') {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.dataset = {};
        this.events = {};
        this.attributes = {};
        this.value = '';
        this.checked = false;
        this.open = false;
        this.hidden = false;
        this.disabled = false;
        this.textContent = '';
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
        return {
            save() {},
            restore() {},
            beginPath() {},
            moveTo() {},
            lineTo() {},
            arc() {},
            closePath() {},
            stroke() {},
            fill() {},
            fillRect() {},
            strokeRect() {},
            clearRect() {},
            setTransform() {},
            setLineDash() {},
            translate() {},
            rotate() {},
            clip() {},
            fillText() {},
            measureText: (text) => ({ width: text.length }),
        };
    }

    getBoundingClientRect() {
        return { left: 0, top: 0, width: 800, height: 600 };
    }
}

const MINIMAL_DXF = [
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    '0',
    'LINE',
    '8',
    '0',
    '10',
    '0',
    '20',
    '0',
    '11',
    '10',
    '21',
    '0',
    '0',
    'ENDSEC',
    '0',
    'EOF',
    '',
].join('\n');

async function startEditor(state) {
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
        events: {},
        addEventListener: Element.prototype.addEventListener,
        getElementById: element,
        createElement: () => new Element(),
        querySelectorAll: () => [],
        activeElement: undefined,
        documentElement: { lang: 'en' },
        title: '',
    };
    globalThis.Option = Element;
    globalThis.ResizeObserver = class {
        observe() {}
    };
    globalThis.window = { events: {}, addEventListener: Element.prototype.addEventListener, devicePixelRatio: 1 };
    globalThis.devicePixelRatio = 1;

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

    const posted = [];
    let receive;
    const { startDrawingEditor } = await import('../resources/recipe-editor/drawing-editor/vscode/editor-adapter.js');
    startDrawingEditor({
        getState: () => state?.value,
        setState: (value) => {
            if (state) {
                state.value = value;
                state.writes = (state.writes ?? 0) + 1;
            }
            return value;
        },
        post: (value) => posted.push(value),
        onMessage: (callback) => {
            receive = callback;
        },
    });
    const labels = Object.fromEntries(drawingLabelKeys.map((key) => [key, ru[key] ?? key]));
    return { element, posted, receive, labels };
}

function firstVertexFields(element) {
    const row = element('properties').children.find((child) => child.className === 'propRow');
    assert.ok(row, 'Expected a vertex row in Properties');
    const fields = row.children.slice(1);
    assert.equal(fields.length, 3);
    return fields;
}

test('drawing VS Code adapter loads, saves, applies and reopens the drawing', async () => {
    const { element, posted, receive, labels } = await startEditor();
    receive({ type: 'init', mode: 'scene', title: 'Unexpected mode' });
    receive({ type: 'saved', path: '/tmp/stale.json' });
    assert.equal(element('status').textContent, '');
    receive({ type: 'init', mode: 'create', title: 'Drawing', labels, native: undefined });
    assert.equal(element('mode-title').textContent, 'Drawing');
    assert.equal(element('apply-drawing').hidden, false);
    assert.equal(element('save').disabled, false);
    assert.equal(element('save').title, 'Сохранить редактируемый JSON');
    const tools = element('drawing-tool-groups').children.flatMap((section) => section.children[1].children);
    assert.equal(tools.find((button) => button.dataset.mode === 'Line').title, 'Отрезок');
    assert.equal(element('status').textContent, '');
    assert.equal(element('command-cancel').hidden, true);
    assert.equal(element('mode').textContent, 'Выбрать');
    assert.equal(element('count-field').hidden, true);
    const layerRow = element('layers').children[0];
    assert.equal(layerRow.children[0].textContent, '0');
    assert.deepEqual(
        layerRow.children.slice(1, 4).map((field) => field.title),
        ['Видимость', 'Блокировка', 'Цвет'],
    );

    receive({ type: 'loaded', source: 'drawing.dxf', drawing: MINIMAL_DXF });
    assert.equal(element('status').textContent, 'drawing.dxf');
    assert.equal(element('save').disabled, false);

    element('all').onclick();
    assert.equal(element('selection').textContent, 'Выбрано: 1 / объектов: 1');
    assert.equal(element('properties').children[0].textContent, 'ЛИНИЯ #1');
    assert.ok(element('properties').children.some((row) => row.textContent === 'Длина 10 mm'));

    tools.find((button) => button.dataset.mode === 'Rectangular Array').onclick();
    assert.equal(element('count-label').textContent, 'Столбцы');
    assert.equal(element('value-field').hidden, true);
    assert.equal(element('status').textContent, 'Задайте шаг или укажите две точки, затем завершите массив.');

    element('save').onclick();
    const saved = posted.at(-1);
    assert.equal(saved.type, 'save');
    assert.equal(saved.document.format, 'MiniCAD-JS');
    assert.match(saved.document.dxf, /LINE/);
    assert.equal(element('recipe-workspace').inert, true);
    const count = posted.length;
    element('apply-drawing').onclick();
    assert.equal(posted.length, count);
    receive({ type: 'saved', path: '/tmp/drawing.json' });
    assert.equal(element('status').textContent, 'JSON сохранён в /tmp/drawing.json');
    assert.equal(element('recipe-workspace').inert, true);
    receive({ type: 'save-finished' });
    assert.equal(element('recipe-workspace').inert, false);

    element('apply-drawing').onclick();
    const applied = posted.at(-1);
    assert.equal(applied.type, 'apply');
    assert.match(applied.dxf, /SECTION/);
    assert.equal(element('apply-drawing').disabled, true);
    receive({ type: 'apply-finished' });
    assert.equal(element('apply-drawing').disabled, false);
    receive({ type: 'apply-finished', error: 'apply failed' });
    assert.equal(element('status').textContent, 'apply failed');

    element('open').onclick();
    const opened = posted.at(-1);
    assert.equal(opened.type, 'open');
    assert.equal(opened.dirty, false);
    receive({ type: 'open-finished' });
    assert.equal(element('open').disabled, false);

    element('new').onclick();
    assert.equal(posted.at(-1).type, 'new');
    receive({ type: 'new-approved' });
    receive({ type: 'open-finished' });
    assert.match(element('selection').textContent, /0/);
});

test('drawing VS Code adapter saves DXF locally without marking the editable draft clean', async () => {
    const { element, posted, receive, labels } = await startEditor();
    receive({ type: 'init', mode: 'create', title: 'Drawing', labels });
    receive({ type: 'loaded', source: 'drawing.dxf', drawing: MINIMAL_DXF });
    receive({ type: 'open-finished' });
    element('all').onclick();
    const [, , bulge] = firstVertexFields(element);
    bulge.value = '0.5';
    bulge.onchange();
    element('save-dxf').onclick();
    const saved = posted.at(-1);
    assert.equal(saved.type, 'save-dxf');
    assert.match(saved.dxf, /SECTION/);
    assert.match(saved.dxf, /ENTITIES/);
    assert.match(saved.dxf, /ARC/);
    assert.equal(element('recipe-workspace').inert, true);
    receive({ type: 'saved', path: '/tmp/drawing.dxf' });
    assert.equal(element('status').textContent, 'DXF сохранён в /tmp/drawing.dxf');
    receive({ type: 'save-dxf-finished' });
    assert.equal(element('recipe-workspace').inert, false);
    element('open').onclick();
    assert.equal(posted.at(-1).type, 'open');
    assert.equal(posted.at(-1).dirty, true);
    receive({ type: 'open-finished' });
});

test('drawing inspection keeps visibility interactive after a redraw and disables editing controls', async () => {
    const { element, posted, receive, labels } = await startEditor();
    receive({ type: 'init', mode: 'inspect', title: 'Inspection', labels, locale: 'ru' });
    receive({ type: 'loaded', source: 'drawing.dxf', drawing: MINIMAL_DXF });
    receive({ type: 'open-finished' });
    assert.equal(element('save-dxf').hidden, true);

    element('all').onclick();
    const [, visibility, lock, color] = element('layers').children[0].children;
    assert.equal(visibility.disabled, false);
    assert.equal(lock.disabled, true);
    assert.equal(color.disabled, true);
    assert.ok(firstVertexFields(element).every((field) => field.disabled));

    visibility.checked = false;
    visibility.onchange();
    const redrawn = element('layers').children[0].children[1];
    assert.equal(redrawn.disabled, false);
    assert.equal(redrawn.checked, false);
    element('save').onclick();
    assert.equal(posted.at(-1).document.entity_count, 1);
    assert.equal(posted.at(-1).document.layers[0].visible, false);
});

test('drawing file acknowledgements do not mark cancelled saves clean', async () => {
    const { element, posted, receive, labels } = await startEditor();
    receive({ type: 'init', mode: 'create', title: 'Drawing', labels });
    receive({ type: 'loaded', source: 'drawing.dxf', drawing: MINIMAL_DXF });
    element('all').onclick();
    const [, , bulge] = firstVertexFields(element);
    bulge.value = '0.5';
    bulge.onchange();
    element('save').onclick();
    assert.equal(posted.at(-1).type, 'save');
    receive({ type: 'save-finished' });
    element('open').onclick();
    assert.equal(posted.at(-1).dirty, true);
    receive({ type: 'open-finished' });
    element('save').onclick();
    receive({ type: 'saved', path: '/tmp/drawing.json' });
    receive({ type: 'save-finished' });
    element('open').onclick();
    assert.equal(posted.at(-1).dirty, false);
    receive({ type: 'open-finished' });
    element('undo').onclick();
    element('open').onclick();
    assert.equal(posted.at(-1).dirty, true);
    receive({ type: 'open-finished' });
    element('redo').onclick();
    element('open').onclick();
    assert.equal(posted.at(-1).dirty, false);
    receive({ type: 'open-finished' });
});

test('abort stops a hanging DWG worker', async () => {
    const { mkdtemp, mkdir, writeFile, rm, stat } = require('node:fs/promises');
    const os = require('node:os');
    const path = require('node:path');
    const { readDrawingSource } = require('../out/recipeEditor/drawingSource');
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam-dwg-abort-'));
    const revision = '0123456789abcdef';
    const preview = path.join(root, 'out', 'preview');
    const workerDir = path.join(preview, 'webview', revision, 'cad');
    const started = path.join(root, 'started');
    const controller = new AbortController();
    try {
        await mkdir(workerDir, { recursive: true });
        await writeFile(path.join(preview, 'webview-revision'), revision);
        await writeFile(
            path.join(workerDir, 'dwg-to-dxf.mjs'),
            `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(started)}, ''); setInterval(() => {}, 100);`,
        );
        const drawing = path.join(root, 'test.dwg');
        await writeFile(drawing, 'test');
        const result = readDrawingSource(root, drawing, controller.signal);
        const rejection = assert.rejects(result, /test abort/);
        const deadline = Date.now() + 3000;
        while (
            !(await stat(started).then(
                () => true,
                () => false,
            ))
        ) {
            assert.ok(Date.now() < deadline, 'worker did not start');
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        controller.abort(new Error('test abort'));
        await rejection;
    } finally {
        controller.abort();
        await rm(root, { recursive: true, force: true });
    }
});

test('drawing reload restores a dirty draft and cancel keeps the discard decision with the host', async () => {
    const state = {};
    const first = await startEditor(state);
    const init = { type: 'init', mode: 'edit', title: 'Drawing', documentSource: 'a.dxf', labels: first.labels };
    first.receive(init);
    first.receive({ type: 'loaded', documentSource: 'a.dxf', drawing: MINIMAL_DXF });
    first.receive({ type: 'open-finished' });
    first.element('all').onclick();
    const [, , bulge] = firstVertexFields(first.element);
    bulge.value = '0.5';
    bulge.onchange();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    assert.equal(state.value.dirty, true);
    assert.equal(state.value.history, undefined);
    globalThis.window.events.pagehide[0]();
    assert.ok(state.value.history.undo.length);
    const next = await startEditor(state);
    next.receive(init);
    next.receive({ type: 'loaded', documentSource: 'a.dxf', drawing: MINIMAL_DXF });
    next.receive({ type: 'open-finished' });
    next.element('close-drawing').onclick();
    assert.deepEqual(next.posted.at(-1), { type: 'cancel', dirty: true });
    next.receive({ type: 'cancel-finished' });
    next.element('open').onclick();
    assert.deepEqual(next.posted.at(-1), { type: 'open', dirty: true });
    next.receive({ type: 'loaded', documentSource: 'bad.json', document: { entities: [] } });
    next.receive({ type: 'open-finished' });
    assert.equal(state.value.source, 'a.dxf');
    assert.ok(!next.posted.some((m) => m.type === 'opened' && m.documentSource === 'bad.json'));
});

test('five seconds of zoom on 10000 lines serialize at most one document', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const storage = new Map();
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        value: {
            setItem: (k, v) => storage.set(k, v),
            getItem: (k) => storage.get(k),
            removeItem: (k) => storage.delete(k),
        },
    });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'sessionStorage', previous);
        else delete globalThis.sessionStorage;
    });
    const state = {};
    const editor = await startEditor(state);
    const init = { type: 'init', mode: 'edit', title: 'Drawing', labels: editor.labels, debug: true };
    editor.receive(init);
    const entities = Array.from({ length: 10000 }, (_, i) => ({
        id: i + 1,
        layer: '0',
        kind: 'line',
        closed: false,
        vertices: [
            [0, i, 0],
            [1, i, 0],
        ],
    }));
    editor.receive({
        type: 'loaded',
        document: { layers: { 0: { color: '#ffffff', locked: false, visible: true } }, entities },
    });
    editor.receive({ type: 'open-finished' });
    const canvas = editor.element('canvas');
    for (let i = 0; i < 50; i++) {
        canvas.events.wheel[0]({ preventDefault() {}, clientX: 300, clientY: 200, deltaY: -1 });
        globalThis.document.events.wheel[0]();
        t.mock.timers.tick(100);
    }
    assert.equal(state.writes, 1);
    assert.equal(state.value.file.entities.length, 10000);
    assert.equal(state.value.history, undefined);
    const camera = JSON.parse(storage.get(state.value.viewKey + '-camera'));
    assert.deepEqual(Object.keys(camera), ['view']);
    assert.notEqual(camera.view.zoom, state.value.view.zoom);
    // VS Code can seed the replacement frame before the old frame gets pagehide.
    const replacement = { value: state.value };
    editor.element('all').onclick();
    globalThis.window.events.pagehide[0]();
    assert.deepEqual(state.value.view, camera.view);
    const checkpoint = state.value.viewKey + '-checkpoint';
    assert.ok(storage.has(checkpoint));
    const next = await startEditor(replacement);
    next.receive(init);
    assert.equal(storage.has(checkpoint), false);
    next.receive({ type: 'debug-request', action: 'snapshot', id: 1 });
    const restored = next.posted.at(-1).state.view;
    assert.equal(restored.selection.length, 10000);
    for (const key of ['view', 'tool', 'history']) assert.deepEqual(restored[key], state.value[key]);
});
