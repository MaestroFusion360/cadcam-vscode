const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserPort, line, attachCanvasPicker } = require('./drawingPort.helpers.cjs');

test('canvas gestures select, subtract, pan, cancel and complete commands', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0]), line([30, 0], [40, 0])]);
    ui.click('command-cancel');
    const picker = attachCanvasPicker(ui);
    const canvas = ui.element('canvas');
    const event = (type, point, extras = {}) => {
        const [clientX, clientY] = ui.editor.worldToScreen(point);
        canvas.events[type]({
            button: 0,
            clientX,
            clientY,
            pointerId: 1,
            preventDefault() {},
            stopPropagation() {},
            ...extras,
        });
    };
    event('pointerdown', [-2, 2]);
    event('pointermove', [12, -2]);
    event('pointerup', [12, -2]);
    assert.deepEqual(ui.selection(), [1]);
    event('pointerdown', [42, 2], { ctrlKey: true });
    event('pointermove', [35, -2]);
    event('pointerup', [35, -2]);
    assert.deepEqual(ui.selection(), [1, 2]);
    event('pointerdown', [5, 0], { altKey: true });
    event('pointerup', [5, 0]);
    assert.deepEqual(ui.selection(), [2]);
    const oldOrigin = ui.editor.getViewport();
    event('pointerdown', [0, 0], { button: 1 });
    event('pointermove', [5, 5]);
    event('pointerup', [5, 5]);
    assert.notEqual(ui.editor.getViewport().ox, oldOrigin.ox);
    event('pointerdown', [0, 0], { button: 2 });
    event('pointermove', [5, 5]);
    event('pointerup', [5, 5], { button: 2 });
    event('pointerdown', [0, 0], { button: 2 });
    event('pointercancel', [0, 0]);
    event('contextmenu', [0, 0]);
    ui.load();
    ui.tool('Polyline');
    ui.points([
        [0, 0],
        [10, 0],
        [10, 10],
    ]);
    event('dblclick', [10, 10]);
    assert.equal(ui.document().entities[0].vertices.length, 3);
    picker.cleanup();
});
