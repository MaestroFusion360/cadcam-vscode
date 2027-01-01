const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

class Element {
    constructor(tag = 'div') {
        this.tagName = tag.toUpperCase();
        this.children = [];
        this.parent = null;
        this.dataset = {};
        this.events = {};
        this.attributes = {};
        this.classes = new Set();
        this.value = '';
        this.checked = false;
        this.hidden = false;
        this.disabled = false;
        this.open = false;
        this.textContent = '';
        this.className = '';
        this.title = '';
        this.placeholder = '';
        this.type = '';
        this.id = '';
        this.offsetParent = {};
        this.style = {};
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

    get childElementCount() {
        return this.children.length;
    }

    addEventListener(name, callback) {
        (this.events[name] ??= []).push(callback);
    }

    setAttribute(name, value) {
        this.attributes[name] = value;
        if (name.startsWith('aria-')) this[name] = value;
    }

    focus() {
        globalThis.document.activeElement = this;
    }

    select() {}

    matches() {
        return false;
    }

    contains(node) {
        return node === this || this.children.some((child) => (child.contains ? child.contains(node) : false));
    }

    append(...nodes) {
        for (const node of nodes) {
            node.parent = this;
            this.children.push(node);
        }
    }

    prepend(...nodes) {
        for (const node of nodes) {
            node.parent = this;
            this.children.unshift(node);
        }
    }

    replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
    }

    remove() {
        if (!this.parent) return;
        this.parent.children = this.parent.children.filter((child) => child !== this);
        this.parent = null;
    }

    querySelector(selector) {
        const tags = [...selector.matchAll(/[a-z]+/g)].map((match) => match[0].toUpperCase());
        const find = (node) => {
            for (const child of node.children) {
                if (tags.includes(child.tagName)) return child;
                const nested = find(child);
                if (nested) return nested;
            }
            return null;
        };
        return find(this);
    }

    getBoundingClientRect() {
        return { left: 0, top: 0, width: 800, height: 600 };
    }
}

class InputElement extends Element {}
class TextAreaElement extends Element {}
class SelectElement extends Element {}

class FakeOption extends Element {
    constructor(text, value) {
        super('option');
        this.textContent = text;
        this.value = value;
    }
}

function sceneDom() {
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
    const elementEvents = [];
    globalThis.document = {
        activeElement: undefined,
        body: { dataset: {} },
        documentElement: { lang: 'en', addEventListener() {} },
        hidden: false,
        title: '',
        getElementById: element,
        createElement: (tag) => new Element(tag),
        querySelectorAll: () => [],
        addEventListener: (name, callback) => elementEvents.push([name, callback]),
    };
    globalThis.Option = FakeOption;
    globalThis.HTMLInputElement = InputElement;
    globalThis.HTMLTextAreaElement = TextAreaElement;
    globalThis.HTMLSelectElement = SelectElement;
    globalThis.HTMLElement = Element;
    globalThis.ResizeObserver = class {
        observe() {}
    };
    globalThis.window = {
        devicePixelRatio: 1,
        addEventListener: (name, callback) => elementEvents.push([name, callback]),
    };

    return { element, pagehide: () => elementEvents.filter(([name]) => name === 'pagehide').forEach(([, cb]) => cb()) };
}
async function sceneEditor() {
    const { element, pagehide } = sceneDom();
    const { startSceneEditor } = await import('../src/recipeEditor/scene-editor/app.js');
    const posted = [];
    let savedState;
    let receive;
    startSceneEditor({
        post: (value) => posted.push(structuredClone(value)),
        onMessage: (callback) => {
            receive = callback;
        },
        getState: () => savedState,
        setState: (value) => {
            savedState = structuredClone(value);
        },
    });
    assert.equal(typeof receive, 'function');
    function init() {
        const { publicCatalog } = require('../out/catalog/opCatalog');
        receive({
            type: 'init',
            mode: 'scene',
            title: 'Test Scene',
            labels: {},
            locale: 'en',
            catalog: publicCatalog(),
            recipeBase: '',
            three: '',
            cube: '',
        });
    }
    return {
        element,
        receive,
        posted,
        checkpoint: () => {
            pagehide();
            return savedState;
        },
        init,
    };
}

test('scene editor initializes, edits the scene, records history and posts file operations', async () => {
    const editor = await sceneEditor();
    const $ = editor.element;
    $('loading').hidden = false;
    editor.receive({ type: 'init', mode: 'create' });
    assert.equal($('loading').hidden, false);
    editor.init();

    assert.equal($('mode-title').textContent, 'Test Scene');
    assert.equal($('item-list').children.length, 0);
    assert.equal($('dirty').hidden, true);
    assert.equal($('operation-kind').value, 'primitives');
    assert.deepEqual(
        $('operation-kind').children.map(({ textContent }) => textContent),
        [
            'Select operation',
            'Base point',
            'Position',
            'Transform',
            'Primitives',
            'Boolean',
            'Fillet / Chamfer',
            'Circular array',
            'Rectangular array',
            'Section',
            'Holes',
        ],
    );
    assert.match($('three-status').textContent, /3D preview is unavailable/);
    assert.equal($('loading').hidden, true);

    editor.receive({
        type: 'loaded',
        kind: 'scene',
        document: { version: 1, objects: [{ name: 'Body 1', primitive: 'box' }], actions: [] },
        base: '',
        errors: [],
    });
    assert.equal($('item-list').children.length, 1);
    assert.equal($('item-count').textContent, '1');
    assert.equal(editor.checkpoint().document.objects.length, 1);

    const clickItem = (index) => $('item-list').children[index].children[0].children.at(-1).events.click[0]({});
    clickItem(0);
    assert.ok($('form').children.length > 0);
    assert.deepEqual(
        $('transform-tools').children.map(({ id }) => id),
        ['body-move', 'body-rotate', 'body-scale', 'body-mirror'],
    );

    const click = (id) => $(id).events.click[0]();
    assert.deepEqual(
        $('solid-tools').children.map(({ id }) => id),
        ['solid-box', 'solid-cylinder', 'solid-sphere', 'solid-cone', 'solid-thread', 'solid-section'],
    );
    for (const primitive of ['cylinder', 'sphere', 'cone']) {
        click(`solid-${primitive}`);
        assert.equal($('operation-form').children[0].value, primitive);
        assert.equal($(`solid-${primitive}`)['aria-pressed'], 'true');
    }
    click('solid-section');
    assert.equal($('operation-kind').value, 'section');
    for (const op of ['section', 'section', 'clear_section']) {
        $('operation-form')
            .children.at(op === 'section' ? -1 : -2)
            .events.click[0]();
        const request = editor.posted.at(-1);
        assert.equal(request.type, 'native-preview');
        assert.deepEqual(
            request.document.actions.map((action) => action.op),
            [op],
        );
        editor.receive({ type: 'native-preview', id: request.id, meshes: [], report: { objects: [] } });
        assert.deepEqual(editor.checkpoint().document.actions, []);
        assert.equal($('undo').disabled, true);
        assert.equal($('item-list').children[0].children.length, 1);
    }
    click('solid-thread');
    assert.equal($('operation-kind').value, 'hole');
    click('solid-box');
    assert.equal($('solid-box')['aria-pressed'], 'true');
    const [primitive, dimensions, offsets, planes, create] = $('operation-form').children;
    assert.equal(primitive.value, 'box');
    create.events.click[0]();
    assert.equal($('item-count').textContent, '1');
    assert.equal($('status').textContent, 'Enter valid primitive dimensions.');
    const setNumber = (section, index, value) => {
        const input = section.children[index + 1].querySelector('input');
        input.value = String(value);
        input.events.input[0]();
    };
    [30, 20, -10].forEach((value, index) => setNumber(dimensions, index, value));
    [1, 2, 3].forEach((value, index) => setNumber(offsets, index, value));
    const plane = planes.children[2];
    plane.value = 'XZ';
    plane.events.change[0]();
    create.events.click[0]();
    assert.equal($('item-count').textContent, '2');
    assert.equal($('undo').disabled, false);
    assert.deepEqual(editor.checkpoint().document.objects[1], {
        name: 'Body 2',
        primitive: 'box',
        size: [30, 20, -10],
        transform: { rotate: [['X', 90]], translate: [1, -3, 2] },
    });

    click('undo');
    assert.equal($('item-count').textContent, '1');
    click('redo');
    assert.equal($('item-count').textContent, '2');

    clickItem(0);
    const selectOperation = (value) => {
        $('operation-kind').value = value;
        $('operation-kind').events.change[0]();
    };
    selectOperation('feature');
    assert.deepEqual(
        $('operation-form').children[0].children.map(({ value }) => value),
        ['fillet', 'chamfer'],
    );
    click('body-move');
    assert.equal($('operation-kind').value, 'position');
    assert.equal($('body-move')['aria-pressed'], 'true');
    click('all');
    const [groupForm, groupApply] = $('operation-form').children;
    assert.match(groupForm.children[0].children[0].textContent, /Translation/);
    groupApply.events.click[0]();
    assert.equal($('status').textContent, 'Enter a group transformation.');
    clickItem(0);

    click('body-rotate');
    assert.equal($('operation-kind').value, 'transform');
    assert.equal($('operation-form').children[0].value, 'rotate');
    click('body-mirror');
    assert.equal($('operation-form').children[0].value, 'mirror');
    click('body-scale');
    const transformTool = $('operation-form').children[0];
    assert.deepEqual(
        transformTool.children.map(({ value }) => value),
        ['rotate', 'mirror', 'scale'],
    );
    assert.equal(transformTool.value, 'scale');
    assert.equal($('body-scale')['aria-pressed'], 'true');
    assert.equal($('body-mirror')['aria-pressed'], 'false');
    const scale = $('operation-form').children[1].children.at(-1).querySelector('input');
    scale.value = '2';
    scale.events.input[0]();
    $('operation-form').children.at(-1).events.click[0]();
    const actionPreview = editor.posted.at(-1);
    assert.equal(actionPreview.type, 'native-preview');
    assert.deepEqual(actionPreview.document.actions, [{ op: 'scale', object: 'Body 1', factor: 2 }]);
    editor.receive({ type: 'native-preview', id: actionPreview.id, meshes: [], report: { objects: [] } });
    assert.equal($('item-list').children.length, 2);
    assert.equal($('item-list').children[0].children[1].children.length, 1);
    assert.equal(editor.checkpoint().document.actions.length, 1);

    click('save');
    const saved = editor.posted.at(-1);
    assert.equal(saved.type, 'save');
    assert.equal(saved.document.actions.length, 1);
    assert.equal($('recipe-workspace').inert, true);
    const beforeApply = editor.posted.length;
    click('apply');
    assert.equal(editor.posted.length, beforeApply);
    editor.receive({ type: 'file-finished', id: saved.id + 1 });
    assert.equal($('recipe-workspace').inert, true);
    editor.receive({ type: 'saved', id: saved.id, snapshot: JSON.stringify(saved.document), path: '/tmp/saved.json' });
    editor.receive({ type: 'file-finished', id: saved.id });
    assert.equal($('recipe-workspace').inert, false);

    click('export-step');
    const exported = editor.posted.at(-1);
    assert.equal(exported.type, 'export-step');
    assert.deepEqual(exported.document, saved.document);
    editor.receive({ type: 'file-finished', id: exported.id, exported: '/tmp/model.step' });
    assert.match($('status').textContent, /model\.step/);
    click('apply');
    const applied = editor.posted.at(-1);
    assert.equal(applied.type, 'apply');
    assert.deepEqual(applied.document, saved.document);

    editor.receive({ type: 'apply-checked', id: applied.id });
    const confirmed = editor.posted.at(-1);
    assert.equal(confirmed.type, 'confirm-apply');
    assert.equal(confirmed.id, applied.id);

    editor.receive({
        type: 'loaded',
        kind: 'scene',
        document: {
            version: 1,
            objects: [{ name: 'Body 1', primitive: 'box' }],
            actions: [{ op: 'create', name: 'Copy' }],
        },
        base: '',
        errors: [],
    });
    const preview = editor.posted.at(-1);
    assert.equal(preview.type, 'native-preview');
    assert.equal($('status').textContent, 'Building OCCT preview…');
    editor.receive({ type: 'native-preview', id: preview.id, meshes: [], meshNames: [], report: { objects: [] } });
    assert.equal($('status').textContent, 'Recipe loaded.');

    editor.receive({ type: 'saved', snapshot: editor.checkpoint().savedSnapshot, path: '/tmp/scene.json' });
    assert.equal($('status').textContent, 'Saved JSON to /tmp/scene.json');
    assert.equal($('dirty').hidden, true);

    click('import-model');
    const imported = editor.posted.at(-1);
    assert.equal(imported.type, 'import-model');
    assert.equal($('recipe-workspace').inert, true);
    editor.receive({ type: 'model-imported', source: '/tmp/body.step' });
    editor.receive({ type: 'file-finished', id: imported.id });
    assert.equal(editor.checkpoint().document.objects.at(-1).source, '/tmp/body.step');
    assert.equal(editor.posted.at(-1).type, 'native-preview');
    editor.receive({ type: 'native-preview', id: editor.posted.at(-1).id, meshes: [] });
});

test('a native preview can insert a new action before earlier actions', async () => {
    const editor = await sceneEditor();
    const $ = editor.element;
    editor.init();
    editor.receive({
        type: 'loaded',
        kind: 'scene',
        document: {
            version: 1,
            objects: [{ name: 'Body', primitive: 'box', size: [10, 10, 10] }],
            actions: [{ op: 'scale', object: 'Body', factor: 2 }],
        },
        base: '',
        errors: [],
    });
    const initial = editor.posted.at(-1);
    assert.equal(initial.type, 'native-preview');
    editor.receive({ type: 'native-preview', id: initial.id, meshes: [], report: { objects: [] } });
    $('item-list').children[0].children[0].children.at(-1).events.click[0]({});
    $('body-scale').events.click[0]();
    const factor = $('operation-form').children[1].children.at(-1).querySelector('input');
    factor.value = '3';
    factor.events.input[0]();
    $('operation-form').children.at(-1).events.click[0]();
    const request = editor.posted.at(-1);
    assert.equal(request.type, 'native-preview');
    assert.deepEqual(request.document.actions, [
        { op: 'scale', object: 'Body', factor: 2 },
        { op: 'scale', object: 'Body', factor: 3 },
    ]);
    editor.receive({ type: 'native-preview', id: request.id, meshes: [], report: { objects: [] }, insertAt: 0 });
    assert.deepEqual(editor.checkpoint().document.actions, [
        { op: 'scale', object: 'Body', factor: 3 },
        { op: 'scale', object: 'Body', factor: 2 },
    ]);
});

test('native preview is rebuilt after an existing body is renamed and after history travel', async () => {
    const editor = await sceneEditor();
    const $ = editor.element;
    editor.init();
    editor.receive({
        type: 'loaded',
        kind: 'scene',
        document: {
            version: 1,
            objects: [{ name: 'Base', primitive: 'box', size: [10, 10, 10] }],
            actions: [{ op: 'scale', object: 'Base', factor: 2 }],
        },
        errors: [],
    });
    const initial = editor.posted.at(-1);
    assert.equal(initial.type, 'native-preview');
    editor.receive({ type: 'native-preview', id: initial.id, meshes: [] });
    $('item-list').children[0].children[0].children.at(-1).events.click[0]({});
    const name = $('form').children[0].children[1].querySelector('input');
    name.value = 'Renamed';
    name.events.change[0]();
    const edited = editor.posted.at(-1);
    assert.equal(edited.type, 'native-preview');
    assert.equal(edited.document.actions[0].object, 'Renamed');
    assert.equal(edited.document.objects[0].name, 'Renamed');
    editor.receive({ type: 'native-preview', id: edited.id, meshes: [] });
    $('delete').events.click[0]();
    assert.equal(editor.checkpoint().document.objects.length, 1);
    assert.equal($('status').textContent, 'Remove dependent scene items first. Action 1: scale');
    $('undo').events.click[0]();
    const undone = editor.posted.at(-1);
    assert.equal(undone.type, 'native-preview');
    assert.equal(undone.document.objects[0].name, 'Base');
    assert.equal(undone.document.actions[0].object, 'Base');
    editor.receive({ type: 'native-preview', id: undone.id, meshes: [] });
});

test('group transform uses native preview even when no Three.js view exists', async () => {
    const { createGroupTransform } = await import('../src/recipeEditor/scene-editor/scene/group-transform.js');
    const state = { objects: [{ name: 'A' }, { name: 'B' }], view3d: null };
    const posted = [];
    const transform = createGroupTransform({
        state,
        L: (key) => key,
        model: { selectedIndices: () => [0, 1], bodyName: (body) => body.name },
        nativePreview: { requestNativePreview: (value) => posted.push(value) },
        status: (text) => assert.fail(text),
    });
    transform({ translate: [10, 0, 0], rotate: [['Z', 450]] });
    assert.deepEqual(posted, [
        {
            action: {
                op: 'group_transform',
                selection: ['A', 'B'],
                transform: { translate: [10, 0, 0], rotate: [['Z', 90]] },
            },
        },
    ]);
});

test('editor validator accepts a group without pivot and rejects ambiguous history', () => {
    const { validateEditorScene } = require('../out/recipeEditor/sceneTransform');
    const recipe = {
        version: 1,
        objects: ['A', 'B'].map((name) => ({ name, primitive: 'box', size: [10, 10, 10] })),
        actions: [{ op: 'group_transform', selection: ['A', 'B'], transform: { scale: 2 } }],
    };
    assert.deepEqual(validateEditorScene(recipe), []);
    assert.ok(validateEditorScene({ ...recipe, actions: [{ ...recipe.actions[0], pivot: [1, null, 2] }] }).length);
    assert.ok(
        validateEditorScene({
            ...recipe,
            actions: [...recipe.actions, { op: 'resolve', object: 'A', from_step: 0, kind: 'face', indices: [1] }],
        }).some((error) => error.includes('ambiguous')),
    );
});

test('native group planning obtains an implicit pivot from real reported bounds', async () => {
    const { resolveGroupTransforms } = require('../out/recipeEditor/sceneTransform');
    const { validateScene } = require('../out/catalog/opCatalog');
    const { readFile } = require('node:fs/promises');
    const recipe = {
        version: 1,
        objects: ['A', 'B'].map((name) => ({ name, primitive: 'box', size: [10, 10, 10] })),
        actions: [{ op: 'group_transform', selection: ['A', 'B'], transform: { scale: 2 } }],
    };
    let calls = 0;
    const inspect = async (args) => {
        const native = JSON.parse(await readFile(args.at(-1), 'utf8'));
        assert.ok(!native.actions.some(({ op }) => op === 'group_transform'));
        const positions = calls++ === 0 ? [0, 20] : [0, 0];
        return {
            objects: ['A', 'B'].map((name, i) => ({
                name,
                bounds: [
                    [positions[i], positions[i] + 10],
                    [0, 10],
                    [0, 10],
                ],
            })),
        };
    };
    const result = await resolveGroupTransforms(inspect, recipe, (document) =>
        assert.deepEqual(validateScene(document), []),
    );
    assert.deepEqual(result.actions, [
        { op: 'scale', object: 'A', factor: 2 },
        { op: 'position', object: 'A', point: [-15, -5, -5] },
        { op: 'scale', object: 'B', factor: 2 },
        { op: 'position', object: 'B', point: [25, -5, -5] },
    ]);
    assert.equal(calls, 2);
});

test('explicit dependencies include copy results and prevent forward/history references', async () => {
    const { renameBody, dependentItems, forwardReferences, changesHistoryIndices } =
        await import('../src/recipeEditor/scene-editor/document/scene-document.js');
    const state = {
        objects: [{ name: 'A' }],
        actions: [
            { op: 'copy', object: 'A', name: 'B' },
            { op: 'scale', object: 'B', factor: 2 },
        ],
    };
    assert.equal(renameBody(state, state.actions[0], 'C'), true);
    assert.equal(state.actions[1].object, 'C');
    assert.deepEqual(dependentItems(state, [0], false), [{ kind: 'action', index: 1, name: 'scale' }]);
    assert.deepEqual(forwardReferences(state.objects, state.actions), []);
    assert.equal(forwardReferences(state.objects, [...state.actions].reverse()).length, 1);
    assert.equal(renameBody(state, state.actions[0], 'A'), false);
    const history = [...state.actions, { op: 'resolve', object: 'C', from_step: 0 }];
    assert.equal(changesHistoryIndices(history, 0), true);
    assert.equal(changesHistoryIndices(history, 3), false);
});

test('feature arrays preserve their source action reference', async () => {
    const { isArraySource, changesHistoryIndices } =
        await import('../src/recipeEditor/scene-editor/document/scene-document.js');
    const history = [
        { op: 'hole', object: 'A' },
        { op: 'rectangular_array', object: 'A', source_action: 0, counts: [3, 2], steps: [20, 30] },
    ];
    assert.equal(isArraySource(history[0]), true);
    assert.equal(isArraySource(history[1]), false);
    assert.equal(changesHistoryIndices(history, 0), true);
    assert.equal(changesHistoryIndices(history, 1), false);
    assert.equal(changesHistoryIndices(history, 0, [0, 1]), false);
});

test('request watchdog warns only for an unresolved transaction', async () => {
    const { createRequestWatchdog } = await import('../src/recipeEditor/shared/core/request-watchdog.js');
    let warnings = 0;
    const watch = createRequestWatchdog(() => warnings++, 5);
    watch(true);
    watch(false);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(warnings, 0);
    watch(true);
    watch(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(warnings, 1);
    watch(false);
});

test('scene inspection fit shortcut accepts a key event dispatched on window', async () => {
    const { bindSceneEvents } = await import('../src/recipeEditor/scene-editor/ui/scene-events.js');
    const original = { window: globalThis.window, document: globalThis.document, HTMLElement: globalThis.HTMLElement };
    let keydown;
    let fits = 0;
    try {
        globalThis.HTMLElement = Element;
        globalThis.document = { getElementById: () => new Element(), querySelectorAll: () => [] };
        globalThis.window = {
            addEventListener: (name, listener) => {
                if (name === 'keydown') keydown = listener;
            },
        };
        bindSceneEvents({
            state: { inspecting: true },
            threeView: { fit3d: () => fits++ },
            actions: { save() {} },
            jsonPanel: { copyJson() {} },
        });
        keydown({ key: 'f', target: globalThis.window });
        assert.equal(fits, 1);
    } finally {
        Object.assign(globalThis, original);
    }
});

test('canvas selection infers the body and makes no MiniCAD request on a face or edge click', async () => {
    const { createCanvasPicking } = await import('../src/recipeEditor/scene-editor/ui/canvas-picking.js');
    const editor = sceneDom();
    const state = {
        nativePreview: null,
        view3d: {},
        recipeBase: '/models',
        documentFields: { version: 1 },
        objects: [
            { name: 'A', primitive: 'cylinder' },
            { name: 'B', source: 'body.step' },
        ],
        actions: [],
        requestId: 0,
    };
    const picking = createCanvasPicking({
        state,
        L: (key) => key,
        status() {},
        redraw() {},
    });
    picking.activateTopology();
    assert.equal(editor.element('canvas-pick-tools').hidden, false);
    assert.equal(state.canvasPick.selection(), undefined);
    editor.element('pick-faces').onclick();
    const top = new Float32Array([0, 0, 5, 5, 0, 5, 5, 5, 5]);
    const front = new Float32Array([0, 0, 0, 5, 0, 0, 5, 0, 5]);
    state.canvasPick.pick('A', [2, 3, 5], top);
    state.canvasPick.pick('A', [2, 0, 3], front);
    assert.deepEqual(state.canvasPick.regions, [top, front]);
    assert.deepEqual(state.canvasPick.selection(), {
        object: 'A',
        kind: 'face',
        points: [
            [2, 3, 5],
            [2, 0, 3],
        ],
    });
    state.canvasPick.pick('A', [2, 3, 5], top);
    assert.deepEqual(state.canvasPick.regions, [front]);
    state.canvasPick.pick('B', [22, 3, 5], top);
    assert.deepEqual(state.canvasPick.selection(), { object: 'B', kind: 'face', points: [[22, 3, 5]] });
    assert.deepEqual(state.canvasPick.regions, [top]);
    editor.element('pick-edges').onclick();
    const line = new Float32Array([0, 0, 5, 0, 5, 5]);
    state.canvasPick.pick('A', [0, 3, 5], line);
    assert.deepEqual(state.canvasPick.regions, [line]);
    assert.deepEqual(state.canvasPick.selection(), { object: 'A', kind: 'edge', points: [[0, 3, 5]] });
    assert.equal(state.requestId, 0);
    let pivot;
    picking.activatePoint('pivot', 'A', (point) => {
        pivot = point;
    });
    state.canvasPick.pick([77, 21, 5]);
    assert.deepEqual(pivot, [77, 21, 5]);
    assert.equal(state.requestId, 0);
});

test('feature Apply posts exactly one request with the picked body and points', async () => {
    const { createSceneCommands } = await import('../src/recipeEditor/scene-editor/scene/commands.js');
    const { createNativePreview } = await import('../src/recipeEditor/scene-editor/vscode/native-preview.js');
    const state = {
        objects: [{ name: 'A' }, { name: 'B' }],
        actions: [],
        recipeBase: '/models',
        requestId: 0,
    };
    const posted = [];
    const documentValue = () => ({ version: 1, objects: state.objects, actions: state.actions });
    const nativePreview = createNativePreview({
        state,
        post: (request) => posted.push(structuredClone(request)),
        L: (key) => key,
        documentValue,
        documentSnapshot: () => JSON.stringify(documentValue()),
        status() {},
        flushEdit() {},
        updateButtons() {},
    });
    const commands = createSceneCommands({
        state,
        model: { opDef: () => true },
        L: (key) => key,
        nativePreview,
        status: (text) => assert.fail(text),
    });
    const action = { op: 'chamfer', object: 'A', size: 1 };
    const selection = {
        object: 'B',
        kind: 'edge',
        points: [
            [0, 3, 0],
            [4, 0, 0],
        ],
    };
    commands.applyOperation(action, selection);
    commands.applyOperation(action, selection);
    assert.equal(posted.length, 1);
    assert.deepEqual(posted[0].document.actions, [{ ...action, object: 'B' }]);
    assert.deepEqual(posted[0].selection, { kind: 'edge', points: selection.points });
    assert.deepEqual(state.actions, []);
});

test('feature selection uses the native selector without an extra stats request', async () => {
    const { resolveSceneFeatureSelection } = require('../out/recipeEditor/scenePicking');
    const { validateScene } = require('../out/catalog/opCatalog');
    const recipe = { version: 1, objects: [{ name: 'A', primitive: 'box', size: [10, 10, 10] }] };
    const points = [
        [0, 3, 0],
        [0, 3, 0],
        [4, 0, 0],
    ];
    const inspect = async () => assert.fail('An untransformed box needs no coordinate query');
    for (const op of ['fillet', 'chamfer']) {
        const feature = { op, object: 'A', size: 1 };
        for (const kind of ['edge', 'face']) {
            const select = await resolveSceneFeatureSelection(inspect, recipe, feature, { kind, points });
            assert.deepEqual(select, {
                kind,
                selector: {
                    kind: 'union',
                    left: { kind: 'nearest', value: points[0] },
                    right: { kind: 'nearest', value: points[2] },
                },
            });
            assert.deepEqual(validateScene({ ...recipe, actions: [{ ...feature, select }] }), []);
        }
    }
});

test('mesh picking joins the triangles of each box face and excludes tessellation diagonals', async () => {
    const THREE = await import('three');
    const { createMeshPicking } = await import('../src/recipeEditor/scene-editor/view3d/mesh-picking.js');
    const geometry = new THREE.BoxGeometry(5, 5, 5).toNonIndexed();
    const mesh = new THREE.Mesh(geometry);
    mesh.position.set(10, 20, 30);
    const picking = createMeshPicking(THREE, mesh);
    assert.equal(picking.face(0), picking.face(1));
    assert.notEqual(picking.face(0), picking.face(2));
    const face = picking.face(0);
    assert.equal(face.length, 18);
    assert(face.every((value, offset) => offset % 3 !== 0 || value === 12.5));
    assert.equal(picking.segments.length, 12 * 6);
    for (let i = 0; i < 12; i++) assert.equal(picking.edge(i).length, 6);
});

async function historyFixture() {
    const { element } = sceneDom();
    const { createEditorState } = await import('../src/recipeEditor/scene-editor/state/editor-state.js');
    const { createHistory } = await import('../src/recipeEditor/scene-editor/document/history.js');
    const state = createEditorState();
    state.loading = false;
    state.objects = [{ source: 'original.step' }];
    let refreshes = 0;
    const noop = () => {};
    const history = createHistory({
        state,
        model: { setSelection: noop, selectedIndices: () => [] },
        nativePreview: {
            clearSceneResult: noop,
            compatiblePreview: () => null,
            refreshIfNeeded: () => refreshes++,
            needsNativePreview: () => true,
        },
        persistDraft: noop,
        refreshDirty: noop,
        renderAll: () => history.updateHistory(),
        renderEditViews: () => history.updateHistory(),
    });
    history.updateHistory();
    return {
        state,
        element,
        history,
        refreshes: () => refreshes,
        edit: (source) =>
            history.edit(() => {
                state.objects[0].source = source;
            }),
    };
}

test('pending edits are immediately undoable as one batch and file requests lock history', async () => {
    const { state, element, history, edit } = await historyFixture();
    edit('first.step');
    edit('second.step');
    const disabled = element('undo').disabled;
    history.undo();
    assert.equal(disabled, false);
    assert.equal(state.objects[0].source, 'original.step');
    assert.equal(state.history.length, 0);
    state.fileRequest = { id: 1 };
    history.updateHistory();
    assert.equal(element('redo').disabled, true);
    history.redo();
    assert.equal(state.objects[0].source, 'original.step');
    state.fileRequest = null;
    history.redo();
    assert.equal(state.objects[0].source, 'second.step');
});

test('redo during a new edit keeps the new branch and refreshes its preview once', async () => {
    const { state, element, history, edit, refreshes } = await historyFixture();
    edit('first.step');
    history.undo();
    edit('replacement.step');
    const disabled = element('redo').disabled;
    history.redo();
    assert.equal(refreshes(), 2);
    assert.equal(disabled, true);
    assert.equal(state.future.length, 0);
    assert.equal(state.objects[0].source, 'replacement.step');
});

test('face tools, reference faces and mixed measurements share local picks without losing edges', async () => {
    const { createCanvasPicking } = await import('../src/recipeEditor/scene-editor/ui/canvas-picking.js');
    const { element } = sceneDom();
    const state = { objects: [{ name: 'A' }, { name: 'B' }], actions: [], requestId: 0, operation: 'hole' };
    const picking = createCanvasPicking({ state, L: (key) => key, status() {}, redraw() {} });
    const edge = new Float32Array(6),
        top = new Float32Array(9),
        side = new Float32Array(9);
    const a = [1, 2, 3],
        b = [1, 0, 3],
        c = [4, 5, 6];
    picking.activateTopology('face');
    assert.equal(element('canvas-pick-tools').hidden, true);
    state.canvasPick.pick('A', a, top);
    state.canvasPick.pick('B', c, side);
    assert.deepEqual(state.canvasPick.faces, [side]);
    assert.deepEqual(state.canvasPick.selection(), { object: 'B', kind: 'face', points: [c] });
    state.operation = 'feature';
    picking.activateTopology();
    state.canvasPick.pick('A', b, edge);
    picking.activateTopology('chamfer');
    element('pick-faces').onclick();
    state.canvasPick.pick('A', a, top);
    state.canvasPick.pick('B', c, side);
    assert.deepEqual(state.canvasPick.selection(), { object: 'A', kind: 'edge', points: [b], reference: a });
    state.canvasPick.pick('A', c, side);
    element('pick-edges').onclick();
    assert.deepEqual(state.canvasPick.faces, [side]);
    assert.deepEqual(state.canvasPick.edges, [edge]);
    picking.activateTopology();
    assert.deepEqual(state.canvasPick.selection(), { object: 'A', kind: 'edge', points: [b] });
    state.operation = 'measure';
    picking.activateTopology('measure');
    element('pick-edges').onclick();
    state.canvasPick.pick('A', b, edge);
    element('pick-faces').onclick();
    state.canvasPick.pick('B', a, top);
    assert.deepEqual(state.canvasPick.selection(), {
        object: 'A',
        kind: 'edge',
        points: [b],
        second: { object: 'B', kind: 'face', point: a },
    });
    state.objects[0].name = 'Changed';
    assert.equal(state.canvasPick.selection(), undefined);
    assert.equal(state.requestId, 0);
});

test('Apply resolves only index fields, batches measurement probes and rejects ambiguous hits', async () => {
    const { readFile } = require('node:fs/promises');
    const { resolvePickedAction } = require('../out/recipeEditor/scenePicking');
    const { validateScene } = require('../out/catalog/opCatalog');
    const recipe = { version: 1, objects: ['A', 'B'].map((name) => ({ name, primitive: 'box', size: [10, 10, 10] })) };
    const requests = [];
    const inspect = async (args) => {
        const { actions } = JSON.parse(await readFile(args.at(-1), 'utf8'));
        requests.push(actions);
        return {
            actions: actions.map(({ op, object, select }, i) => ({ op, object, kind: select.kind, indices: [6 - i] })),
        };
    };
    const point = [2, 3, 10],
        face = { kind: 'face', points: [point] };
    const resolve = (action, selection = face) =>
        resolvePickedAction(inspect, recipe, { object: 'A', ...action }, selection);
    const hole = await resolve({ op: 'hole', diameter: 2, through: true });
    const created = await resolve({
        op: 'create',
        primitive: 'box',
        name: 'C',
        parameters: { size: [1, 2, 3] },
        offsets: [1, 2, 3],
    });
    assert.equal(hole.face, 6);
    assert.equal(created.face, 6);
    assert.deepEqual(created.offsets, [1, 2, 3]);
    const chamfer = await resolve(
        { op: 'chamfer', size: 1, size2: 2 },
        { kind: 'edge', points: [[1, 0, 10]], reference: point },
    );
    assert.equal(chamfer.reference_face, 6);
    assert.deepEqual(chamfer.select, { kind: 'edge', selector: { kind: 'nearest', value: [1, 0, 10] } });
    const measured = await resolve(
        { op: 'measure' },
        { ...face, second: { object: 'B', kind: 'edge', point: [1, 0, 10] } },
    );
    assert.deepEqual(measured, {
        op: 'measure',
        first: { object: 'A', kind: 'face', index: 6 },
        second: { object: 'B', kind: 'edge', index: 5 },
    });
    assert.deepEqual(
        requests.map((list) => list.length),
        [1, 1, 1, 2],
    );
    for (const action of [hole, created, chamfer, measured])
        assert.deepEqual(validateScene({ ...recipe, actions: [action] }), []);
    assert.equal(recipe.actions, undefined);
    await assert.rejects(
        resolvePickedAction(
            async () => ({ actions: [{ op: 'select', object: 'A', kind: 'face', indices: [1, 2] }] }),
            recipe,
            { op: 'hole', object: 'A' },
            face,
        ),
    );
});

test('canvas pivot stages world coordinates and waits for explicit confirmation', async () => {
    const { createOperationPanel } = await import('../src/recipeEditor/scene-editor/ui/operation-panel.js');
    const { createSceneModel } = await import('../src/recipeEditor/scene-editor/document/scene-model.js');
    const { element } = sceneDom();
    const state = {
        objects: [{ name: 'A' }, { name: 'B' }],
        actions: [],
        sceneList: 'actions',
        operation: 'hole',
        showProperties: true,
    };
    const model = createSceneModel({ state, L: (key) => key });
    const applied = [];
    const panel = createOperationPanel({
        state,
        model,
        canvasPicking: { clear() {} },
        view: { renderAll: () => panel.render() },
        commands: { applyOperation: (...args) => applied.push(args) },
        fields: {
            editorButton(label, click) {
                const button = new Element('button');
                button.addEventListener('click', click);
                return button;
            },
        },
        formPanel: {
            renderActionForm(form, action, change, options) {
                assert.equal(options.worldPivot, true);
            },
        },
    });
    panel.pickPivot('B', [2, 3, 4]);
    assert.equal(state.selected, 1);
    assert.equal(state.operation, 'pivot');
    assert.equal(applied.length, 0);
    element('operation-form').children.at(-1).events.click[0]();
    assert.deepEqual(applied, [[{ op: 'pivot', object: 'B', mode: 'custom', point: [2, 3, 4] }, undefined, true]]);
});

test('Measure uses the drawing toolbar icon, defaults to faces and never starts a query on activation', async () => {
    const editor = await sceneEditor();
    editor.init();
    const $ = editor.element;
    assert.match($('measure').querySelector('img').src, /\/icons\/distance_point_to_point\.svg$/);
    assert.ok(!$('operation-kind').children.some((item) => item.value === 'measure'));
    $('measure').events.click[0]();
    assert.equal($('measure').attributes['aria-pressed'], 'true');
    assert.equal($('pick-faces').attributes['aria-pressed'], 'true');
    assert.equal($('operation-form').children.at(-1).textContent, 'Measure');
    assert.equal(editor.posted.length, 0);
    $('select').events.click[0]();
    assert.equal($('measure').attributes['aria-pressed'], 'false');
});

test('measurement dialog formats the native report, including zero and single-element properties', async () => {
    const { showMeasurement } = await import('../src/recipeEditor/scene-editor/ui/measurement.js');
    const { element } = sceneDom();
    const modal = element('measurement-dialog');
    let shown = 0;
    modal.show = () => {
        shown++;
        modal.open = true;
    };
    const first = { object: 'Box', kind: 'face', index: 4 };
    const properties = { area: 999.9999999999998, normal: [0, 1, 0] };
    showMeasurement(
        {
            measurement: {
                distance: 100,
                delta: [0, -100, 0],
                angle: 0,
                supplementary_angle: 180,
                normal_distance: 100,
                first_properties: properties,
                second_properties: properties,
            },
        },
        { op: 'measure', first, second: { ...first, index: 3 } },
        (key) => key,
    );
    const values = () =>
        element('measurement-values').children.flatMap((child) => child.children.map((row) => row.textContent));
    assert.equal(modal.open, true);
    assert.equal(shown, 1);
    assert.deepEqual(values().slice(0, 8), [
        'Distance',
        '100 mm',
        'Normal distance',
        '100 mm',
        'Angle',
        '0°',
        'Supplementary angle',
        '180°',
    ]);
    assert.equal(values().filter((v) => v === '1000 mm²').length, 2);
    assert.equal(element('native-report').open, false);
    showMeasurement(
        {
            properties: { length: 2.5, radius: 1 },
            holes: [{ subtype: 'through', diameter: 8, depth: 12, through: true }],
        },
        { op: 'measure', first: { ...first, kind: 'edge' } },
        (key) => key,
    );
    assert.deepEqual(values(), ['Length', '2.5 mm', 'Radius', '1 mm', 'Diameter', '8 mm', 'Hole depth', '12 mm']);
    assert.ok(element('measurement-values').children.some((child) => child.textContent === 'Hole · Through hole'));
    assert.equal(shown, 1);
});

test('measure picks submit immediately and a second pick still measures the pair', async () => {
    const { createCanvasPicking } = await import('../src/recipeEditor/scene-editor/ui/canvas-picking.js');
    const { element } = sceneDom();
    const state = { objects: [{ name: 'A' }, { name: 'B' }], actions: [], operation: 'measure' };
    const picked = [];
    const picking = createCanvasPicking({
        state,
        L: (key) => key,
        status() {},
        redraw() {},
    });
    picking.activateTopology('measure', (selection) => picked.push(selection));
    state.canvasPick.pick('A', [1, 2, 3], new Float32Array(9));
    assert.deepEqual(picked, [{ object: 'A', kind: 'face', points: [[1, 2, 3]] }]);
    state.canvasPick.pick('B', [4, 5, 6], new Float32Array(9));
    assert.deepEqual(picked.at(-1), {
        object: 'A',
        kind: 'face',
        points: [[1, 2, 3]],
        second: { object: 'B', kind: 'face', point: [4, 5, 6] },
    });
    assert.equal(element('canvas-pick-tools').hidden, false);
});

test('hole presets use explicit drill values, restore manual diameter and remove inactive dimensions', async () => {
    const { createFieldRenderer } = await import('../src/recipeEditor/scene-editor/ui/field-renderer.js');
    const { renderHolePanel, threads } = await import('../src/recipeEditor/scene-editor/ui/hole-panel.js');
    const { publicCatalog, validateScene } = require('../out/catalog/opCatalog');
    const { element } = sceneDom();
    const L = (key) => key;
    const fields = createFieldRenderer({ L, nextId: (key) => key, num: Number });
    const action = {
        op: 'hole',
        face: 6,
        object: 'Box',
        diameter: 7,
        depth: 5,
        drill_angle: 135,
        kind: 'chamfer',
        chamfer_width: 1,
    };
    const change = (key, value) => {
        if (value === undefined) delete action[key];
        else action[key] = value;
    };
    const definition = publicCatalog().sceneActions.find((op) => op.op === 'hole');
    const section = element('form');
    renderHolePanel(section, action, change, definition, fields, L);
    const choose = (key, value) => {
        const select = element('hole-' + key);
        select.value = value;
        select.events.change[0]();
    };
    assert.equal(threads.length, 124);
    assert.ok(!threads.some((item) => item.diameter === 68 && item.pitch === 1.5));
    choose('thread', 'M6 × 0.75');
    assert.deepEqual(action.thread, { diameter: 6, pitch: 0.75 });
    assert.equal(action.diameter, 5.2);
    assert.equal(action.chamfer_width, 1);
    const drill = () => section.children.find((row) => row.querySelector('input')?.readOnly);
    assert.equal(drill().querySelector('input').value, '5.2');
    choose('type', 'simple');
    choose('extent', 'through');
    assert.equal(action.depth, undefined);
    assert.equal(action.drill_angle, undefined);
    assert.equal(action.chamfer_width, undefined);
    assert.deepEqual(
        validateScene({
            version: 1,
            objects: [{ name: 'Box', primitive: 'box', size: [20, 20, 20] }],
            actions: [action],
        }),
        [],
    );
    choose('thread', 'M6 × 1');
    assert.equal(action.diameter, 5);
    assert.equal(action.kind, 'chamfer');
    assert.equal(action.chamfer_width, 0.5);
    assert.equal(action.chamfer_angle, 90);
    assert.equal(element('hole-type').value, 'chamfer');
    choose('thread', 'custom');
    assert.equal(action.thread, undefined);
    assert.equal(action.diameter, 7);
    assert.equal(drill(), undefined);
});

// A real child process exercises pipe framing, asynchronous cancellation and
// lifecycle handling without requiring the MiniCAD installation on CI.
function workerFixture(t, timeout, script) {
    const { SceneWorker } = require('../out/minicad/sceneWorker');
    const worker = new SceneWorker(
        {
            path: process.execPath,
            args: [
                '-e',
                script ??
                    String.raw`
        const write=value=>process.stdout.write(JSON.stringify(value)+'\n');
        write({ready:1});
        let busy=false;
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
            const {id,scene}=JSON.parse(line);
            if(busy)process.exit(3);
            if(scene==='hang')return;
            if(scene==='crash')process.exit(5);
            if(scene==='bad-id')return write({id:id+1,result:{}});
            if(scene==='invalid')return write({id,error:'bad recipe'});
            busy=true;
            setTimeout(()=>{
                busy=false;
                const text=JSON.stringify({id,result:{pid:process.pid,id,scene}})+'\n';
                process.stdout.write(text.slice(0,5));
                setImmediate(()=>process.stdout.write(text.slice(5)));
            },10);
        });
    `,
            ],
        },
        process.cwd(),
        timeout,
    );
    t.after(() => worker.dispose());
    return {
        worker,
        query: (scene, signal = new AbortController().signal) => worker.request({ method: 'stats', scene }, signal),
    };
}

test('scene worker prewarms without a request and reuses the process across editors', async (t) => {
    const { SceneWorkers } = require('../out/minicad/sceneWorkers');
    const { mkdtempSync, readFileSync } = require('node:fs');
    const { rm } = require('node:fs/promises');
    const { tmpdir } = require('node:os');
    const path = require('node:path');
    const cwd = mkdtempSync(path.join(tmpdir(), 'cadcam-worker-'));
    const workers = new SceneWorkers();
    t.after(async () => {
        workers.dispose();
        // On Windows taskkill releases the child's working directory asynchronously.
        await rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const script = String.raw`
        require('node:fs').appendFileSync('starts', process.pid+'\n');
        const write=value=>process.stdout.write(JSON.stringify(value)+'\n');
        setTimeout(()=>write({ready:1}),100);
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
            const {id,scene}=JSON.parse(line);
            write({id,result:{pid:process.pid,scene}});
        });
    `;
    const settings = {
        workspaceFolder: cwd,
        workingDirectory: cwd,
        launchers: { minicad: { path: process.execPath, args: ['-e', script] } },
    };
    const worker = workers.get(settings);
    const warming = worker.warmUp();
    assert.equal(workers.get(settings, '.'), worker);
    assert.equal(worker.warmUp(), warming);
    const closingPanel = new AbortController();
    const cancelled = worker.request({ method: 'stats', scene: 'cancelled' }, closingPanel.signal);
    const early = workers.get(settings).request({ method: 'stats', scene: 'early' }, new AbortController().signal);
    closingPanel.abort();
    await assert.rejects(cancelled, /cancelled/);
    await warming;
    const first = await early;
    const reopened = await workers
        .get(settings)
        .request({ method: 'stats', scene: 'reopened' }, new AbortController().signal);
    assert.equal(first.pid, reopened.pid);
    assert.equal(readFileSync(path.join(cwd, 'starts'), 'utf8').trim(), String(first.pid));
    assert.notEqual(workers.get(settings, 'other'), worker);
    workers.dispose();
    await assert.rejects(
        worker.request({ method: 'stats', scene: 'closed' }, new AbortController().signal),
        /cancelled/,
    );
});

test('idle warm-up handles ready, unsupported CLI and startup timeout', async (t) => {
    const ready = workerFixture(t, 5000);
    await ready.worker.warmUp();
    assert.equal((await ready.query('first')).id, 1);
    const legacy = workerFixture(t, 5000, "console.error('invalid choice: worker'); process.exitCode=2;");
    await legacy.worker.warmUp();
    assert.equal(await legacy.query('fallback'), undefined);
    const stuck = workerFixture(t, 300, 'setInterval(()=>{},1000);');
    await assert.rejects(stuck.worker.warmUp(), /timed out/);
});

test('scene worker serializes requests, isolates recipe errors and restarts after process and protocol failures', async (t) => {
    const { query } = workerFixture(t);
    const [a, b] = await Promise.all([query('one'), query('two')]);
    assert.equal(a.pid, b.pid);
    assert.deepEqual([a.id, b.id], [1, 2]);
    await assert.rejects(query('invalid'), /bad recipe/);
    assert.equal((await query('next')).pid, b.pid);
    await assert.rejects(query('crash'), /stopped/);
    const fresh = await query('fresh');
    assert.notEqual(fresh.pid, b.pid);
    await assert.rejects(query('bad-id'), /Invalid MiniCAD/);
    assert.notEqual((await query('restart')).pid, fresh.pid);
});

test('queued cancellation leaves the running request alone and active cancellation discards the child', async (t) => {
    const { query, worker } = workerFixture(t);
    const start = await query('first');
    const active = new AbortController(),
        queued = new AbortController();
    const current = query('hang', active.signal);
    const skipped = query('skip', queued.signal);
    queued.abort();
    await assert.rejects(skipped, /cancelled/);
    const follow = query('later');
    active.abort();
    await assert.rejects(current, /cancelled/);
    assert.notEqual((await follow).pid, start.pid);
    const pending = [query('hang'), query('queued')];
    worker.dispose();
    await Promise.all(pending.map((p) => assert.rejects(p, /cancelled/)));
    await assert.rejects(query('after close'), /cancelled/);
});

test('worker deadlines and extension deactivation release outstanding requests', async (t) => {
    const { query } = workerFixture(t, 1500);
    await assert.rejects(query('hang'), /timed out/);
    assert.equal((await query('ok')).scene, 'ok');
    const pending = query('hang');
    require('../out/runtime/processRunner').stopRunningProcesses();
    await assert.rejects(pending, /cancelled/);
});

test('only unsupported worker commands fall back to the original CLI path', async (t) => {
    const { query } = workerFixture(t, 5000, "console.error('invalid choice: worker'); process.exitCode=2;");
    assert.equal(await query('first'), undefined);
    assert.equal(await query('next'), undefined);
});

test('native preview requests all meshes once and does not repeat failed requests', async () => {
    const { nativeScenePreview } = require('../out/minicad/nativeRecipe');
    const { readFile } = require('node:fs/promises');
    const recipe = { version: 1, objects: [{ name: 'a' }, { name: 'b' }] };
    const inspect = () => assert.fail('unexpected CLI invocation');
    const preview = { report: { objects: recipe.objects }, meshes: ['AA', 'BB'], meshNames: ['a', 'b'] };
    let calls = 0;
    inspect.query = async (request) => {
        calls++;
        assert.equal(request.method, 'preview');
        assert.deepEqual(JSON.parse(await readFile(request.scene, 'utf8')), recipe);
        return preview;
    };
    assert.deepEqual(await nativeScenePreview(inspect, recipe, { separate: true }), preview);
    assert.equal(calls, 1);
    inspect.query = async () => {
        throw new Error('failed');
    };
    await assert.rejects(nativeScenePreview(inspect, recipe, { separate: true }), /failed/);
    const legacy = [];
    inspect.query = undefined;
    const fallback = async (args) => {
        legacy.push(args[1]);
        return { objects: [] };
    };
    fallback.query = async () => undefined;
    await nativeScenePreview(fallback, recipe, { separate: true });
    assert.deepEqual(legacy, ['stats']);
});

test('scene list rows are transparent until selected, then use the blue selected color', () => {
    const css = readFileSync(path.join(__dirname, '../src/shared/ui/styles/layouts/scene-editor.css'), 'utf8');
    const tokens = readFileSync(path.join(__dirname, '../src/shared/ui/styles/base/tokens.css'), 'utf8');
    assert.match(css, /\.scene-tree\s*\{\s*background:\s*transparent;\s*\}/);
    assert.match(
        css,
        /\.scene-tree \.scene-tree-row\.selected,\s*\.scene-tree \.scene-tree-row\.selected:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--recipe-selected\);/,
    );
    assert.match(tokens, /--recipe-selected:\s*#245ba8;/i);
});

test('the measurement dialog uses the recipe panel theme and backdrop', () => {
    const css = readFileSync(path.join(__dirname, '../src/shared/ui/styles/layouts/scene-editor.css'), 'utf8');
    assert.match(css, /#measurement-dialog\s*\{[^}]*background:\s*var\(--recipe-panel\)/s);
    assert.match(css, /#measurement-dialog\s*\{[^}]*color:\s*var\(--recipe-foreground\)/s);
    assert.match(css, /#measurement-dialog::backdrop\s*\{[^}]*background:/s);
});

// A request sitting behind another one must receive the full operation deadline.
test('scene worker starts an operation timeout only when the queued request is sent', async (t) => {
    const script = String.raw`
        const write=value=>process.stdout.write(JSON.stringify(value)+'\n');
        write({ready:1});
        require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
            const {id,scene}=JSON.parse(line);
            setTimeout(()=>write({id,result:{pid:process.pid,scene}}),600);
        });
    `;
    const { worker, query } = workerFixture(t, 1000, script);
    await worker.warmUp();
    const [a, b] = await Promise.all([query('one'), query('two')]);
    assert.equal(a.pid, b.pid);
    assert.deepEqual([a.scene, b.scene], ['one', 'two']);
});

test('scene deletion and rename track group selections and both measurement operands', async () => {
    const { renameBody, deletionBreaksReferences, dependentItems } =
        await import('../src/recipeEditor/scene-editor/document/scene-document.js');
    const state = {
        objects: [{ name: 'A' }, { name: 'B' }],
        actions: [
            { op: 'group_transform', selection: ['A', 'B'] },
            { op: 'measure', first: { object: 'B' }, second: { object: 'A' } },
        ],
    };
    assert.equal(renameBody(state, state.objects[0], 'C'), true);
    assert.deepEqual(state.actions[0].selection, ['C', 'B']);
    assert.equal(state.actions[1].second.object, 'C');
    assert.equal(deletionBreaksReferences(state, [0], true), true);
    assert.equal(deletionBreaksReferences(state, [0, 1], false), false);
    assert.deepEqual(
        dependentItems(state, [1], true).map((item) => item.name),
        ['group_transform', 'measure'],
    );
});

test('deleting a boolean body feature keeps downstream features and removes its tool', async () => {
    const editor = await sceneEditor();
    editor.init();
    const recipe = JSON.parse(readFileSync(path.join(__dirname, '../examples/bearing-housing.json'), 'utf8'));
    editor.receive({ type: 'loaded', kind: 'scene', document: recipe, base: '', errors: [] });
    const $ = editor.element;
    const rows = [];
    (function walk(node) {
        for (const child of node.children ?? []) {
            if (String(child.className).split(/\s+/).includes('scene-tree-row')) rows.push(child);
            walk(child);
        }
    })($('item-list'));
    const body = rows.find((item) => item.children.some((child) => child.textContent === 'Flange hole 4'));
    body.events.click[0]({});
    $('delete').events.click[0]();
    const saved = editor.checkpoint();
    const document = saved.document;
    assert.equal(document.objects.length, 63);
    assert.equal(document.actions.length, 62);
    const names = document.objects.map((item) => item.name);
    assert.ok(!names.includes('Flange hole 4'));
    assert.ok(!names.includes('Bolt drill 4'));
    const next = document.objects.find((item) => item.name === 'Flange hole 5');
    assert.equal(next.base, 'Flange hole 3');
    assert.equal(next.tool, 'Bolt drill 5');
    assert.ok(
        !document.actions.some(
            (action) => action.op === 'visible' && ['Flange hole 4', 'Bolt drill 4'].includes(action.object),
        ),
    );
    assert.deepEqual(require('../out/catalog/opCatalog').validateScene(document), []);
});

test('body feature deletion remaps array sources but refuses to drop a feature on another body', async () => {
    const { planBodyFeatureDeletion } =
        await import('../src/recipeEditor/scene-editor/document/scene-feature-delete.js');
    const objects = [
        { name: 'Base', primitive: 'box' },
        { name: 'Drill', primitive: 'cylinder' },
        { name: 'Cut', boolean: 'cut', base: 'Base', tool: 'Drill' },
    ];
    const array = { op: 'rectangular_array', object: 'Base', counts: [2, 1], steps: [5, 0], source_action: 1 };
    const actions = [
        { op: 'visible', object: 'Cut', value: false },
        { op: 'fillet', object: 'Base', size: 1, select: { kind: 'edge', indices: [1] } },
        array,
    ];
    const plan = planBodyFeatureDeletion(objects, actions, [2]);
    assert.deepEqual(
        plan.removeObjects.sort((a, b) => a - b),
        [1, 2],
    );
    assert.deepEqual(plan.removeActions, [0]);
    assert.deepEqual(plan.sourceActions, [{ action: array, source_action: 0 }]);
    assert.equal(plan.next, 0);
    const resolve = { op: 'resolve', object: 'Base', from_step: 1, kind: 'face', indices: [1] };
    const resolvedPlan = planBodyFeatureDeletion(objects, [...actions, resolve], [2]);
    assert.ok(resolvedPlan);
    assert.equal(resolve.from_step, 1);
    assert.ok(!resolvedPlan.removeActions.includes(actions.length));
    assert.equal(
        planBodyFeatureDeletion(
            objects,
            [{ op: 'fillet', object: 'Cut', size: 1, select: { kind: 'edge', indices: [1] } }],
            [2],
        ),
        undefined,
    );
});
