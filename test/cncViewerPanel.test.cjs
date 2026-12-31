const { importPreviewModule } = require('./previewModules.cjs');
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
    focus() {}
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
    const { operationPanel } = await importPreviewModule('cnc/cnc-viewer.js');
    const { defaultSetup, newTool } = await importPreviewModule('cam/cam-project.js');
    const project = {
        setup: structuredClone(defaultSetup),
        tools: [newTool(false, 1), newTool(false, 2)],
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
    let pathReturns = 0;
    let stockReturns = 0;
    const modes = {
        show: async () => {},
        paths: async () => {
            pathReturns++;
        },
        stock: async () => {
            stockReturns++;
        },
        reset: () => {},
    };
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
    const textButton = (text) =>
        button((node) => node.getAttribute('aria-label') === text || node.textContent === text);
    const parameter = (index) =>
        control(walk(panel).filter((node) => node.tag === 'label' && node.dataset.parameterKey === 'bottom')[index]);
    const projectField = (key) =>
        control(walk(panel).find((node) => node.tag === 'label' && node.dataset.projectField === key));

    const undo = icon('discard');
    const redo = icon('redo');
    assert.equal(undo.disabled, true);
    assert.equal(redo.disabled, true);

    const actionsMenu = walk(panel).find((node) => node.classes.has('cam-menu'));
    const [menuToggle, menuItems] = actionsMenu.children;
    assert.ok(menuItems.contains(undo));
    assert.ok(menuItems.contains(redo));
    assert.ok(menuItems.contains(icon('save')));
    assert.ok(menuItems.contains(icon('close')));
    const stock = textButton('Stock');
    assert.deepEqual(actionsMenu.parent.children.slice(1), [stock, actionsMenu]);
    assert.equal(menuItems.contains(stock), false);
    assert.equal(textButton('Toolpaths'), undefined);
    assert.equal(textButton('Recalculate'), undefined);
    assert.equal(icon('run-all'), undefined);
    assert.ok(menuItems.contains(textButton('Export Excel')));
    assert.ok(menuItems.contains(textButton('Postprocess')));
    assert.ok(menuItems.contains(textButton('Refresh')));
    assert.equal(textButton('Move up'), undefined);
    assert.equal(textButton('Move down'), undefined);
    assert.equal(walk(panel).filter((node) => node.classes.has('cam-panel-content')).length, 1);
    assert.equal(
        walk(panel).some((node) => node.classes.has('cam-view-modes')),
        false,
    );
    let menuFocused = false;
    menuToggle.focus = () => {
        menuFocused = true;
    };
    actionsMenu.open = true;
    actionsMenu.events.toggle[0]();
    assert.equal(menuItems.style.left, '8px');
    assert.equal(menuItems.style.top, '104px');
    listeners.get('keydown')[0]({ key: 'Escape' });
    assert.equal(actionsMenu.open, false);
    assert.equal(menuFocused, true);
    assert.equal(stock.getAttribute('aria-pressed'), 'false');

    textButton('Stock').onclick();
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

    const openFirst = walk(panel).find((node) => node.classes.has('cam-operation-expand'));
    assert.equal(
        walk(panel).some((node) => node.dataset.parameterKey),
        false,
    );
    openFirst.onclick();
    const bottom = parameter(0);
    const states = () =>
        walk(panel)
            .filter((node) => node.classes.has('cam-operation-state'))
            .map((node) => node.title);
    assert.deepEqual(states(), ['current', 'current']);
    bottom.value = '-5';
    bottom.valueAsNumber = -5;
    bottom.onchange();
    assert.deepEqual(states(), ['stale', 'current']);
    assert.deepEqual(sent.at(-1).draft, {
        operations: [{ id: 'op1', parameters: { bottom: -5 } }],
    });
    assert.equal(undo.disabled, false);
    bottom.value = '';
    bottom.valueAsNumber = NaN;
    bottom.onchange();
    assert.equal(bottom.value, '-5');
    undo.onclick();
    assert.deepEqual(states(), ['current', 'current']);
    assert.deepEqual(sent.at(-1).draft, { operations: [] });
    assert.equal(parameter(0).value, '-1');
    assert.equal(undo.disabled, true);
    assert.equal(redo.disabled, false);
    redo.onclick();
    assert.deepEqual(states(), ['stale', 'current']);
    assert.deepEqual(sent.at(-1).draft, {
        operations: [{ id: 'op1', parameters: { bottom: -5 } }],
    });
    assert.equal(parameter(0).value, '-5');

    const wcs = projectField('wcs');
    wcs.value = 'G55';
    wcs.onchange();
    assert.deepEqual(states(), ['stale', 'stale']);
    assert.equal(sent.at(-1).draft.setup.wcs, 'G55');
    assert.deepEqual(sent.at(-1).draft.operations, [{ id: 'op1', parameters: { bottom: -5 } }]);
    undo.onclick();
    assert.equal(projectField('wcs').value, 'G54');
    assert.deepEqual(states(), ['stale', 'current']);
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

    textButton('Stock').onclick();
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
                        verification: { material_removal_verified: false },
                    },
                },
            },
        });
    const status = walk(panel).find((node) => node.classes.has('cam-project-status'));
    assert.equal(status.textContent, '');
    assert.equal(status.childElementCount, 0);
    assert.deepEqual(states(), ['stale', 'current']);
    assert.equal(stock.getAttribute('aria-pressed'), 'true');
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
    await stock.onclick();
    assert.equal(stock.getAttribute('aria-pressed'), 'false');
    assert.equal(pathReturns, 1);
    assert.equal(status.textContent, '');
    const message = async (data) => {
        for (const listener of listeners.get('message') ?? []) await listener({ data });
    };
    await stock.onclick();
    assert.equal(stockReturns, 1);
    assert.equal(stock.getAttribute('aria-pressed'), 'true');
    assert.equal(sent.at(-1).type, 'camSaveStock');
    const escape = () => listeners.get('keydown')[0]({ key: 'Escape', preventDefault() {} });
    surface.events.contextmenu[0]({ clientX: 40, clientY: 50, preventDefault() {} });
    escape();
    assert.equal(menu.hidden, true);
    assert.equal(pathReturns, 1);
    actionsMenu.open = true;
    escape();
    assert.equal(actionsMenu.open, false);
    assert.equal(pathReturns, 1);
    escape();
    await Promise.resolve();
    assert.equal(pathReturns, 2);
    assert.equal(stock.getAttribute('aria-pressed'), 'false');
    const number = projectField('number');
    const save = icon('save');
    for (const value of ['1.5', '2', '0', '10000']) {
        number.value = value;
        number.onchange();
        assert.equal(number.checkValidity(), false);
        assert.equal(save.disabled, true);
    }
    number.value = '3';
    number.onchange();
    assert.deepEqual(states(), ['stale', 'stale']);
    assert.equal(save.disabled, false);
    save.onclick();
    const { previewWebviewRequest } = require('../out/preview/editor/previewMessages');
    assert.equal(previewWebviewRequest(sent.at(-1)), true);
    assert.equal(save.disabled, true);
    await message({ type: 'camIdle', message: 'Invalid CAM request' });
    assert.equal(save.disabled, false);
    assert.equal(number.disabled, false);
    for (const result of ['cancelled', 'error']) {
        actionsMenu.open = true;
        textButton('Export Excel').onclick();
        assert.equal(actionsMenu.open, false);
        const { id, draft } = sent.at(-1);
        assert.equal(undo.disabled, true);
        await message({
            type: 'camResult',
            id,
            status: result,
            action: 'excel',
            camState: { ...draft, unsaved: true },
        });
        assert.equal(undo.disabled, false);
        undo.onclick();
        assert.equal(projectField('number').value, '1');
        assert.equal(redo.disabled, false);
        redo.onclick();
        assert.equal(projectField('number').value, '3');
    }
    textButton('Refresh').onclick();
    assert.deepEqual(sent.at(-1), { type: 'camRefresh' });
    await message({ type: 'camIdle' });
    textButton('Postprocess').onclick();
    assert.deepEqual(sent.at(-1), { type: 'camPostprocess' });
    assert.equal(textButton('Postprocess').disabled, true);
    await message({ type: 'camIdle' });
    assert.equal(textButton('Postprocess').disabled, false);

    const operationList = walk(panel).find((node) => node.classes.has('cam-operation-list'));
    const [first, second] = operationList.children;
    const expand = walk(first).find((node) => node.classes.has('cam-operation-expand'));
    const parameters = first.children.find((node) => node.classes.has('cam-operation-body'));
    if (parameters.hidden) expand.onclick();
    assert.equal(parameters.hidden, false);
    assert.equal(parameters.parent, first);
    assert.ok(panel.contains(parameters));
    assert.equal(parameters.getAttribute('role'), undefined);
    expand.onclick();
    assert.equal(parameters.hidden, true);

    const source = walk(second).find((node) => node.classes.has('cam-operation-grip'));
    const target = first.children[0];
    const dataTransfer = { setData() {} };
    const event = { dataTransfer, clientY: 10, preventDefault() {} };
    source.ondragstart(event);
    target.ondragover(event);
    assert.ok(target.classes.has('cam-drop-before'));
    target.ondrop(event);
    assert.deepEqual(operationList.children, [second, first]);
    assert.deepEqual(sent.at(-1).draft.order, ['op2', 'op1']);
    assert.equal(target.classes.has('cam-drop-before'), false);
    undo.onclick();
    assert.equal(sent.at(-1).draft.order, undefined);
    redo.onclick();
    assert.deepEqual(sent.at(-1).draft.order, ['op2', 'op1']);
    save.onclick();
    assert.equal(sent.at(-1).action, 'save');
    assert.deepEqual(sent.at(-1).draft.order, ['op2', 'op1']);
    await message({ type: 'camIdle' });
    const handle = viewport.children.find((child) => child.classes.has('cam-panel-resize'));
    handle.events.keydown[0]({ key: 'Home', preventDefault() {} });
    assert.equal(panel.style.width, '220px');
    handle.events.keydown[0]({ key: 'End', preventDefault() {} });
    assert.equal(panel.style.width, '484px');
    assert.equal(handle.style.left, `${panel.getBoundingClientRect().right}px`);
    // Closing a preview mid-drag must release the global pointer handlers.
    handle.events.pointerdown[0]({ button: 0, clientX: 100, preventDefault() {} });
    listeners.get('pointermove')[0]({ clientX: 320 });
    assert.equal(panel.style.width, '320px');
    dispose();
    for (const type of ['pointermove', 'pointerup', 'pointercancel', 'pointerdown', 'resize', 'message', 'keydown']) {
        assert.equal(listeners.get(type)?.length, 0, type);
    }
    assert.equal(viewport.children.includes(handle), false);
    assert.equal(viewport.children.includes(panel), false);
    assert.equal(walk(body).includes(menu), false);
});

test('CAM panel edits string and enum parameters without losing unknown fields', async (t) => {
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
    const { operationPanel } = await importPreviewModule('cnc/cnc-viewer.js');
    const { defaultSetup, newTool } = await importPreviewModule('cam/cam-project.js');
    const project = {
        setup: structuredClone(defaultSetup),
        tools: [newTool(false, 1)],
        operations: [
            {
                id: 'op1',
                name: 'Contour',
                kind: 'contour',
                state: 'current',
                sheet: 0,
                parameters: {
                    tool: 1,
                    bottom: -1,
                    comment: 'Rough pass',
                    side: 'inside',
                    direction: 'cw',
                    custom_note: 'keep me',
                    custom_data: { kept: true },
                },
            },
            {
                id: 'op2',
                name: 'Face',
                kind: 'face',
                state: 'current',
                sheet: 0,
                parameters: { tool: 1, bottom: -2, direction: 'zigzag' },
            },
            {
                id: 'op3',
                name: 'Pocket',
                kind: 'pocket',
                state: 'current',
                sheet: 0,
                parameters: { tool: 1, entry_method: 'helix', helix_direction: 'ccw' },
            },
        ],
    };
    const sent = [];
    const modes = { show: async () => {}, paths: async () => {}, stock: async () => {}, reset: () => {} };
    const viewport = new FakeElement('main');
    viewport.append(new FakeElement('div'));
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
    const parameter = (key, index = 0) => {
        const label = walk(panel).filter((node) => node.tag === 'label' && node.dataset.parameterKey === key)[index];
        return label && control(label);
    };

    const toggles = walk(panel).filter((node) => node.classes.has('cam-operation-expand'));
    toggles[0].onclick();
    const comment = parameter('comment');
    assert.equal(comment.type, 'text');
    assert.equal(comment.value, 'Rough pass');
    toggles[2].onclick();
    const entry = parameter('entry_method');
    assert.equal(entry.tag, 'select');
    assert.equal(entry.value, 'helix');
    assert.deepEqual(
        entry.options.map((option) => option.value),
        ['plunge', 'linear_ramp', 'contour_ramp', 'helix'],
    );
    const helixDirection = parameter('helix_direction');
    assert.equal(helixDirection.tag, 'select');
    assert.equal(helixDirection.value, 'ccw');
    assert.deepEqual(
        helixDirection.options.map((option) => option.value),
        ['cw', 'ccw'],
    );
    toggles[0].onclick();
    comment.value = 'Finish pass';
    comment.onchange();
    assert.deepEqual(sent.at(-1).draft.operations, [{ id: 'op1', parameters: { comment: 'Finish pass' } }]);

    const side = parameter('side');
    assert.equal(side.tag, 'select');
    assert.deepEqual(
        side.options.map((option) => option.value),
        ['inside', 'outside', 'center', 'left', 'right'],
    );
    side.value = 'outside';
    side.onchange();
    assert.deepEqual(sent.at(-1).draft.operations, [
        { id: 'op1', parameters: { comment: 'Finish pass', side: 'outside' } },
    ]);

    const direction = parameter('direction');
    assert.equal(direction.tag, 'select');
    assert.deepEqual(
        direction.options.map((option) => option.value),
        ['keep', 'cw', 'ccw'],
    );
    direction.value = 'ccw';
    direction.onchange();
    assert.deepEqual(sent.at(-1).draft.operations, [
        { id: 'op1', parameters: { comment: 'Finish pass', side: 'outside', direction: 'ccw' } },
    ]);

    toggles[1].onclick();
    const faceDirection = parameter('direction', 1);
    assert.deepEqual(
        faceDirection.options.map((option) => option.value),
        ['zigzag', 'oneway'],
    );
    assert.equal(faceDirection.value, 'zigzag');
    assert.equal(parameter('custom_data'), undefined);
    toggles[0].onclick();
    const note = parameter('custom_note');
    assert.equal(note.type, 'text');
    note.value = 'updated note';
    note.onchange();
    assert.deepEqual(sent.at(-1).draft.operations, [
        {
            id: 'op1',
            parameters: { comment: 'Finish pass', side: 'outside', direction: 'ccw', custom_note: 'updated note' },
        },
    ]);

    const undo = icon('discard');
    const redo = icon('redo');
    undo.onclick();
    assert.equal(sent.at(-1).draft.operations[0].parameters.custom_note, undefined);
    assert.equal(sent.at(-1).draft.operations[0].parameters.comment, 'Finish pass');
    redo.onclick();
    assert.equal(sent.at(-1).draft.operations[0].parameters.custom_note, 'updated note');
    icon('save').onclick();
    assert.equal(sent.at(-1).type, 'camAction');
    assert.equal(sent.at(-1).action, 'save');
    assert.equal(sent.at(-1).draft.operations[0].parameters.side, 'outside');
    assert.equal(sent.at(-1).draft.operations[0].parameters.direction, 'ccw');
    const { previewWebviewRequest } = require('../out/preview/editor/previewMessages');
    assert.equal(previewWebviewRequest(sent.at(-1)), true);
    dispose();
});

test('turning mode switches relabel feed and speed without changing their numeric values', async (t) => {
    const old = globalThis.document;
    globalThis.document = { body: new FakeElement('body'), createElement: (tag) => new FakeElement(tag) };
    t.after(() => {
        globalThis.document = old;
    });
    const { renderOperationFields } = await importPreviewModule('cam/cam-operation-fields.js');
    const fields = new Map();
    const edits = [];
    renderOperationFields(
        new FakeElement('div'),
        { id: 'rough', kind: 'turn_rough' },
        { feed_mode: 'G99', feed: 0.2, spindle_mode: 'G97', speed: 800 },
        fields,
        () => {},
        (...args) => edits.push(args),
    );
    for (const [key, next, dependent, units] of [
        ['feed_mode', 'G98', 'feed', 'mm/min'],
        ['spindle_mode', 'G96', 'speed', 'm/min'],
    ]) {
        const select = fields.get(key).children[1];
        select.value = next;
        select.onchange();
        assert.ok(fields.get(dependent).children[0].textContent.includes(units));
    }
    assert.deepEqual(edits, [
        ['rough', 'feed_mode', 'G98'],
        ['rough', 'spindle_mode', 'G96'],
    ]);
});
