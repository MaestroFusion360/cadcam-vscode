const { test } = require('node:test');
const assert = require('node:assert/strict');

class FakeElement {
    constructor(tag) {
        this.tag = String(tag).toLowerCase();
        this.children = [];
        this.parent = null;
        this.dataset = {};
        this.attributes = {};
        this.classes = new Set();
        this.events = {};
        this.style = {};
        this._text = '';
        this.value = '';
        this.checked = false;
        this.disabled = false;
        this.hidden = false;
        this.required = false;
        this.type = '';
        this.title = '';
        this.open = false;
        this.error = '';
        this.valueAsNumber = NaN;
        this.clientWidth = 800;
        this.scrollLeft = 0;
        this.scrollTop = 0;
        const self = this;
        this.classList = {
            add: (...names) => {
                for (const name of names) if (name) self.classes.add(name);
            },
            remove: (...names) => {
                for (const name of names) self.classes.delete(name);
            },
            contains: (name) => self.classes.has(name),
            toggle: (name, force) => {
                const on = force === undefined ? !self.classes.has(name) : force === true;
                if (on) self.classes.add(name);
                else self.classes.delete(name);
                return on;
            },
        };
    }
    get className() {
        return [...this.classes].join(' ');
    }
    set className(value) {
        this.classes = new Set(String(value).split(/\s+/).filter(Boolean));
    }
    get textContent() {
        return this._text;
    }
    set textContent(value) {
        this._text = value == null ? '' : String(value);
        for (const child of this.children) child.parent = null;
        this.children = [];
    }
    get options() {
        return this.children.filter((child) => child.tag === 'option');
    }
    get childElementCount() {
        return this.children.length;
    }
    append(...nodes) {
        for (const node of nodes) {
            if (typeof node === 'string') {
                this._text += node;
                continue;
            }
            if (!node) continue;
            if (node.parent) node.parent.children = node.parent.children.filter((child) => child !== node);
            node.parent = this;
            this.children.push(node);
        }
    }
    replaceChildren(...nodes) {
        for (const child of this.children) child.parent = null;
        this.children = [];
        this.append(...nodes);
    }
    setAttribute(name, value) {
        this.attributes[name] = String(value);
    }
    getAttribute(name) {
        return this.attributes[name];
    }
    addEventListener(type, listener) {
        (this.events[type] ??= []).push(listener);
    }
    removeEventListener(type, listener) {
        this.events[type] = (this.events[type] ?? []).filter((item) => item !== listener);
    }
    remove() {
        if (!this.parent) return;
        this.parent.children = this.parent.children.filter((child) => child !== this);
        this.parent = null;
    }
    setCustomValidity(message) {
        this.error = message;
    }
    checkValidity() {
        return !this.error && (!this.required || this.value !== '');
    }
    reportValidity() {
        return this.checkValidity();
    }
    getBoundingClientRect() {
        return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 };
    }
    querySelectorAll(selector) {
        return walk(this).filter((node) => matches(node, selector));
    }
    querySelector(selector) {
        return this.querySelectorAll(selector)[0];
    }
    contains(node) {
        return node === this || walk(this).includes(/** @type {FakeElement} */ (node));
    }
}

class FakeSelect extends FakeElement {
    constructor() {
        super('select');
    }
}

function walk(root, includeRoot = false) {
    const nodes = includeRoot ? [root] : [];
    for (const child of root.children) nodes.push(child, ...walk(child));
    return nodes;
}

function matches(node, selector) {
    return selector.split(',').some((part) => {
        const segments = part.trim().split(/\s+/);
        const leaf = segments.at(-1);
        if (leaf.startsWith('.')) {
            if (!node.classes.has(leaf.slice(1))) return false;
        } else if (node.tag !== leaf) return false;
        if (segments.length === 1) return true;
        const ancestor = segments[0];
        let parent = node.parent;
        while (parent) {
            if (ancestor.startsWith('.')) {
                if (parent.classes.has(ancestor.slice(1))) return true;
            } else if (parent.tag === ancestor) return true;
            parent = parent.parent;
        }
        return false;
    });
}

function control(label) {
    return label.children[1];
}

test('CAM panel supports per-step undo/redo and cancelling stock', async (t) => {
    const previous = {
        document: globalThis.document,
        window: globalThis.window,
        select: globalThis.HTMLSelectElement,
        resize: globalThis.ResizeObserver,
    };
    const listeners = new Map();
    globalThis.HTMLSelectElement = FakeSelect;
    globalThis.ResizeObserver = undefined;
    const body = new FakeElement('body');
    body.dataset.camLabels = '{}';
    globalThis.document = {
        body,
        createElement: (tag) => (tag === 'select' ? new FakeSelect() : new FakeElement(tag)),
    };
    globalThis.window = {
        innerWidth: 900,
        innerHeight: 700,
        addEventListener(type, listener) {
            const list = listeners.get(type) ?? [];
            list.push(listener);
            listeners.set(type, list);
        },
        removeEventListener(type, listener) {
            listeners.set(
                type,
                (listeners.get(type) ?? []).filter((item) => item !== listener),
            );
        },
    };
    t.after(() => {
        globalThis.document = previous.document;
        globalThis.window = previous.window;
        globalThis.HTMLSelectElement = previous.select;
        globalThis.ResizeObserver = previous.resize;
    });
    const { operationPanel } = await import('../src/preview/webview/cnc-viewer.js');
    const { defaultSetup } = await import('../src/preview/webview/cam-project.js');
    const project = {
        setup: structuredClone(defaultSetup),
        tools: [],
        operations: [
            {
                id: 'op1',
                name: 'First face',
                kind: 'face',
                state: 'current',
                sheet: 0,
                parameters: { tool: 1, bottom: -1, stepover: 2 },
            },
            {
                id: 'op2',
                name: 'Second face',
                kind: 'face',
                state: 'current',
                sheet: 0,
                parameters: { tool: 1, bottom: -2, stepover: 2 },
            },
        ],
    };
    const sent = [];
    const modes = { show: async () => {}, paths: async () => {}, stock: async () => {}, reset: () => {} };
    const viewport = new FakeElement('main');
    const surface = new FakeElement('div');
    surface.className = 'cam-model-surface';
    viewport.append(surface);
    const dispose = operationPanel(
        viewport,
        project,
        modes,
        () => {},
        (message) => sent.push(message),
        undefined,
    );
    const panel = viewport.children.find((child) => child.classes.has('cam-operation-panel'));
    assert.ok(panel);
    const button = (predicate) => walk(panel).find((node) => node.tag === 'button' && predicate(node));
    const icon = (name) =>
        button((node) => node.children.some((child) => String(child.className).includes(`codicon-${name}`)));
    const textButton = (text) => button((node) => node.textContent === text);
    const parameter = (index) =>
        control(walk(panel).filter((node) => node.tag === 'label' && node.dataset.parameterKey === 'bottom')[index]);
    const projectField = (key) =>
        control(walk(panel).find((node) => node.tag === 'label' && node.dataset.projectField === key));

    const undo = icon('debug-step-back');
    const redo = icon('redo');
    assert.equal(undo.disabled, true);
    assert.equal(redo.disabled, true);

    textButton('Calculate stock').onclick();
    assert.deepEqual(sent.at(-1), { type: 'camStock', id: 1, ids: [], draft: { operations: [] } });
    const cancel = textButton('Cancel');
    assert.equal(cancel.hidden, false);
    cancel.onclick();
    assert.deepEqual(sent.at(-1), { type: 'camCancel', id: 1 });
    assert.equal(cancel.disabled, true);
    for (const listener of listeners.get('message') ?? [])
        await listener({
            data: {
                type: 'camResult',
                id: 1,
                action: 'stock',
                status: 'cancelled',
                message: 'Operation cancelled.',
                camState: { operations: [], unsaved: false },
            },
        });
    assert.equal(cancel.hidden, true);
    assert.equal(undo.disabled, true);

    const bottom = parameter(0);
    bottom.value = '-5';
    bottom.valueAsNumber = -5;
    bottom.onchange();
    assert.deepEqual(sent.at(-1).draft, {
        operations: [{ id: 'op1', parameters: { bottom: -5 } }],
    });
    assert.equal(undo.disabled, false);
    undo.onclick();
    assert.deepEqual(sent.at(-1).draft, { operations: [] });
    assert.equal(parameter(0).value, '-1');
    assert.equal(undo.disabled, true);
    assert.equal(redo.disabled, false);
    redo.onclick();
    assert.deepEqual(sent.at(-1).draft, {
        operations: [{ id: 'op1', parameters: { bottom: -5 } }],
    });
    assert.equal(parameter(0).value, '-5');

    const wcs = projectField('wcs');
    wcs.value = 'G55';
    wcs.onchange();
    assert.equal(sent.at(-1).draft.setup.wcs, 'G55');
    assert.deepEqual(sent.at(-1).draft.operations, [{ id: 'op1', parameters: { bottom: -5 } }]);
    undo.onclick();
    assert.equal(projectField('wcs').value, 'G54');
    assert.equal(sent.at(-1).draft.setup, undefined);
    assert.deepEqual(sent.at(-1).draft.operations, [{ id: 'op1', parameters: { bottom: -5 } }]);
    redo.onclick();
    assert.equal(projectField('wcs').value, 'G55');
    assert.equal(sent.at(-1).draft.setup.wcs, 'G55');

    const keydown = listeners.get('keydown')?.[0];
    assert.ok(keydown);
    let prevented = false;
    keydown({
        key: 'z',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        preventDefault: () => {
            prevented = true;
        },
    });
    assert.equal(prevented, true);
    assert.equal(projectField('wcs').value, 'G54');

    textButton('Calculate stock').onclick();
    const stockRequest = sent.at(-1);
    assert.equal(stockRequest.type, 'camStock');
    assert.equal(stockRequest.id, 2);
    for (const listener of listeners.get('message') ?? [])
        await listener({
            data: {
                type: 'camResult',
                id: stockRequest.id,
                action: 'stock',
                status: 'ok',
                camState: { operations: [], unsaved: true },
                stock: {
                    bytes: new ArrayBuffer(8),
                    report: {
                        remaining_volume_mm3: 10,
                        removed_volume_mm3: 5,
                        verification: { material_removal_verified: true },
                    },
                },
            },
        });
    let menuPrevented = false;
    surface.events.contextmenu[0]({
        clientX: 40,
        clientY: 50,
        preventDefault: () => {
            menuPrevented = true;
        },
    });
    assert.equal(menuPrevented, true);
    const menu = walk(body).find((node) => node.classes.has('cam-stock-menu'));
    assert.ok(menu);
    assert.equal(menu.hidden, false);
    const saveItem = walk(menu).find((node) => node.tag === 'button' && node.textContent === 'Save As STL');
    assert.ok(saveItem);
    saveItem.onclick();
    assert.equal(menu.hidden, true);
    assert.deepEqual(sent.at(-1), { type: 'camSaveStock', id: 3 });
    for (const listener of listeners.get('message') ?? [])
        await listener({
            data: {
                type: 'camSaveStockDone',
                id: 3,
                status: 'ok',
                message: 'Remaining stock saved as STL.',
            },
        });
    assert.equal(
        walk(panel).find((node) => node.classes.has('cam-project-status')).textContent,
        'Remaining stock saved as STL.',
    );
    dispose();
    assert.equal(viewport.children.includes(panel), false);
    assert.equal(walk(body).includes(menu), false);
});
