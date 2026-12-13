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
        post: (value) => posted.push(value),
        onMessage: (callback) => {
            receive = callback;
        },
        getState: () => savedState,
        setState: (value) => {
            savedState = value;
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

    const clickItem = (index) => $('item-list').children[index].events.click[0]({});
    clickItem(0);
    assert.ok($('form').children.length > 0);
    assert.deepEqual(
        $('transform-tools').children.map(({ id }) => id),
        ['body-move', 'body-rotate', 'body-scale', 'body-mirror'],
    );

    const click = (id) => $(id).events.click[0]();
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
    assert.match(groupForm.children[1].children[0].textContent, /Translation/);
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
    assert.equal($('step-list').children.length, 1);
    assert.equal(editor.saved().document.actions.length, 1);

    click('save');
    const saved = editor.posted.at(-1);
    assert.equal(saved.type, 'save');
    assert.equal(saved.document.actions.length, 1);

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
    assert.deepEqual(editor.posted.at(-1), { type: 'import-model' });
    editor.receive({ type: 'model-imported', source: '/tmp/body.step' });
    assert.equal(editor.saved().document.objects.at(-1).source, '/tmp/body.step');
    assert.equal(editor.posted.at(-1).type, 'native-preview');
});
