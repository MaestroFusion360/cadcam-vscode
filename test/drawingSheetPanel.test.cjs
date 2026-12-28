const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserPort, line } = require('./drawingPort.helpers.cjs');

test('sheet manager stages edits and title dialog applies values and suggestions', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0])]);
    const modal = ui.element('sheet-dialog');
    const Element = modal.constructor;
    globalThis.HTMLInputElement = Element;
    globalThis.KeyboardEvent = class {
        constructor(key) {
            this.key = key;
        }
        preventDefault() {}
        stopPropagation() {}
    };
    globalThis.innerHeight = 600;
    Element.prototype.removeAttribute = function (name) {
        delete this.attributes[name];
    };
    Element.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 20 });
    Element.prototype.scrollIntoView = () => {};
    const storage = new Map();
    globalThis.localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
    const body = () => modal.children[1];
    const apply = () => modal.children[3].children[0].onclick();
    const cancel = () => modal.children[3].children[1].onclick();
    const sheets = ui.editor.sheets;
    const before = sheets.inspect();
    sheets.manager();
    body().children[1].onclick(); // add staged sheet
    assert.deepEqual(sheets.inspect(), before);
    cancel();
    assert.equal(modal.open, false);
    sheets.manager();
    body().children[1].onclick();
    apply();
    assert.equal(sheets.inspect().sheets.length, 2);
    sheets.manager();
    const grid = body().children[0];
    grid.children[5].onclick();
    const active = body().children[0];
    active.children[8].checked = true;
    active.children[8].onchange();
    apply();
    assert.ok(sheets.inspect().sheets[0].enabled);
    sheets.title();
    const material = body().children[2].children[1].children[0];
    const list = body().children[2].children[1].children[2];
    material.onclick();
    assert.ok(list.children.length > 0);
    const choice = list.children[0].textContent;
    list.children[0].onclick();
    assert.equal(material.value, choice);
    material.value = 'custom';
    material.oninput();
    assert.equal(list.hidden, true);
    const scale = body().children[3].children[1].children[0];
    scale.onclick();
    scale.events.keydown(new globalThis.KeyboardEvent('ArrowDown'));
    scale.events.keydown(new globalThis.KeyboardEvent('Enter'));
    body().children[0].children[1].value = 'Test drawing';
    apply();
    assert.equal(sheets.inspect().sheets[0].title.DRAWING_NAME, 'Test drawing');
    assert.equal(sheets.inspect().sheets[0].title.MATERIAL, 'custom');
    ui.click('sheet-defaults');
    body().children[0].children[1].checked = true;
    body().children[1].children[1].checked = true;
    apply();
    assert.ok([...storage.values()][0].includes('"enabled":true'));
    ui.click('sheet-defaults');
    body().children[4].onclick();
    apply();
    assert.ok([...storage.values()][0].includes('"enabled":false'));
});
