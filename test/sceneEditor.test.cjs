const assert = require('node:assert/strict');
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

let ui;
async function sceneEditor() {
    if (ui) return ui;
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

    const { startSceneEditor } = await import('../resources/recipe-editor/scene-editor/app.js');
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
    ui = { element, receive, posted, saved: () => savedState };
    return ui;
}

test('scene editor initializes, edits the scene, records history and posts file operations', async () => {
    const { publicCatalog } = require('../out/opCatalog');
    const editor = await sceneEditor();
    const $ = editor.element;
    $('loading').hidden = false;
    editor.receive({ type: 'init', mode: 'create' });
    assert.equal($('loading').hidden, false);
    editor.receive({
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
    assert.equal(editor.saved().document.objects.length, 1);

    const clickItem = (index) => $('item-list').children[index].children[0].children.at(-1).events.click[0]({});
    clickItem(0);
    assert.ok($('form').children.length > 0);
    assert.deepEqual(
        $('transform-tools').children.map(({ id }) => id),
        ['body-move', 'body-rotate', 'body-scale', 'body-mirror'],
    );

    const click = (id) => $(id).events.click[0]();
    $('operation-kind').value = 'primitives';
    $('operation-kind').events.change[0]();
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
    assert.deepEqual(editor.saved().document.objects[1], {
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
    assert.equal(editor.saved().document.actions.length, 1);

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
    assert.equal($('status').textContent, 'Building MiniCAD preview…');
    editor.receive({ type: 'native-preview', id: preview.id, meshes: [], meshNames: [], report: { objects: [] } });
    assert.equal($('status').textContent, 'Recipe loaded.');

    editor.receive({ type: 'saved', snapshot: editor.saved().savedSnapshot, path: '/tmp/scene.json' });
    assert.equal($('status').textContent, 'Saved JSON to /tmp/scene.json');
    assert.equal($('dirty').hidden, true);

    click('import-model');
    const imported = editor.posted.at(-1);
    assert.equal(imported.type, 'import-model');
    assert.equal($('recipe-workspace').inert, true);
    editor.receive({ type: 'model-imported', source: '/tmp/body.step' });
    editor.receive({ type: 'file-finished', id: imported.id });
    assert.equal(editor.saved().document.objects.at(-1).source, '/tmp/body.step');
    assert.equal(editor.posted.at(-1).type, 'native-preview');
});

test('native preview is rebuilt after an existing body is renamed and after history travel', async () => {
    const editor = await sceneEditor();
    const $ = editor.element;
    // Finish the preview from the previous test before opening a fresh document.
    const previous = editor.posted.at(-1);
    if (previous?.type === 'native-preview') editor.receive({ type: 'native-preview', id: previous.id, meshes: [] });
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
    assert.equal(editor.saved().document.objects.length, 1);
    assert.equal($('status').textContent, 'Remove dependent scene items first. Action 1: scale');
    $('undo').events.click[0]();
    const undone = editor.posted.at(-1);
    assert.equal(undone.type, 'native-preview');
    assert.equal(undone.document.objects[0].name, 'Base');
    assert.equal(undone.document.actions[0].object, 'Base');
    editor.receive({ type: 'native-preview', id: undone.id, meshes: [] });
});

test('group transform uses native preview even when no Three.js view exists', async () => {
    const { createGroupTransform } = await import('../resources/recipe-editor/scene-editor/scene/group-transform.js');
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
    const { validateScene } = require('../out/opCatalog');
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
        await import('../resources/recipe-editor/scene-editor/document/scene-document.js');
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

test('request watchdog warns only for an unresolved transaction', async () => {
    const { createRequestWatchdog } = await import('../resources/recipe-editor/js/core/request-watchdog.js');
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
    const { bindSceneEvents } = await import('../resources/recipe-editor/scene-editor/ui/scene-events.js');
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
    const { createCanvasPicking } = await import('../resources/recipe-editor/scene-editor/ui/canvas-picking.js');
    const editor = await sceneEditor();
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
    const { createSceneCommands } = await import('../resources/recipe-editor/scene-editor/scene/commands.js');
    const { createNativePreview } = await import('../resources/recipe-editor/scene-editor/vscode/native-preview.js');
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
    const { validateScene } = require('../out/opCatalog');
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
    const { createMeshPicking } = await import('../resources/recipe-editor/scene-editor/view3d/mesh-picking.js');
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
