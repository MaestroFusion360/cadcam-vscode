const assert = require('node:assert/strict');
const { test } = require('node:test');
const { attachCanvasPicker, browserPort, line, linePoints, polygon } = require('./drawingPort.helpers.cjs');

/** @param {object} ui */
function canvasEvents(ui) {
    const canvas = ui.element('canvas');
    return (type, point, modifiers = {}) => {
        const [clientX, clientY] = ui.editor.worldToScreen(point);
        canvas.events[type]({ button: 0, clientX, clientY, pointerId: 1, preventDefault() {}, ...modifiers });
    };
}

test('Extend changes only the picked line end, keeps the ID and supports history and Escape', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [5, 0]), line([10, -5], [10, 5])]);
    const before = ui.document();
    ui.tool('Extend');
    ui.points([[4, 0]]);
    ui.key('Escape');
    assert.deepEqual(ui.document(), before);
    ui.tool('Extend');
    ui.points([
        [4, 0],
        [10, 0],
    ]);
    assert.equal(ui.document().entities[0].id, before.entities[0].id);
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [10, 0],
    ]);
    const after = ui.document();
    ui.click('undo');
    assert.deepEqual(ui.document(), before);
    ui.click('redo');
    assert.deepEqual(ui.document(), after);
});

test('Shift+drag stretches only vertices inside the frame and is one undo operation', async () => {
    const ui = await browserPort();
    ui.load([
        line([0, 0], [10, 0]),
        polygon([
            [0, 10],
            [10, 10],
            [10, 20],
            [0, 20],
        ]),
    ]);
    const before = ui.document();
    const picker = attachCanvasPicker(ui);
    ui.editor.restoreViewState({ snap: [] });
    const event = canvasEvents(ui);
    event('pointerdown', [8, -2], { shiftKey: true });
    event('pointermove', [12, 12]);
    event('pointerup', [12, 12]);
    event('pointermove', [15, 14]);
    event('pointerdown', [15, 14]);
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [13, 2],
    ]);
    assert.deepEqual(linePoints(ui.document().entities[1]), [
        [0, 10],
        [13, 12],
        [10, 20],
        [0, 20],
    ]);
    const after = ui.document();
    ui.click('undo');
    assert.deepEqual(ui.document(), before);
    ui.click('redo');
    assert.deepEqual(ui.document(), after);
    picker.cleanup();
});

test('Extend preserves the circular support and chooses the clicked endpoint', async () => {
    const { Geometry: G } = await import('../resources/recipe-editor/drawing-editor/geometry/geometry.js');
    const { extendSegment } = await import('../resources/recipe-editor/drawing-editor/geometry/extend.js');
    const quarter = new G.Segment([5, 0], [0, 5], Math.tan(Math.PI / 8));
    const boundary = new G.Segment([-6, 0], [-4, 0]);
    const extended = extendSegment(quarter, boundary, [0, 5]);
    const arc = G.arc_from_bulge(extended.start, extended.end, extended.bulge);
    assert.ok(G.dist(arc.center, [0, 0]) < 1e-8);
    assert.ok(Math.abs(arc.radius - 5) < 1e-8);
    assert.ok(Math.abs(arc.sweep - Math.PI) < 1e-8);
    const reverse = extendSegment(quarter, new G.Segment([0, -6], [0, -4]), [5, 0]);
    assert.deepEqual(reverse.end, [0, 5]);
    assert.ok(G.dist(reverse.start, [0, -5]) < 1e-8);
});

test('Shift+drag moves a fully enclosed entity and Escape cancels a pending stretch', async () => {
    const ui = await browserPort();
    ui.load([line([0, 20], [10, 20])]);
    const before = ui.document();
    const picker = attachCanvasPicker(ui);
    ui.editor.restoreViewState({ snap: [] });
    const event = canvasEvents(ui);
    event('pointerdown', [-2, 18], { shiftKey: true });
    event('pointermove', [12, 22]);
    event('pointerup', [12, 22]);
    event('pointermove', [14, 25]);
    ui.key('Escape');
    assert.deepEqual(ui.document(), before);
    event('pointerdown', [-2, 18], { shiftKey: true });
    event('pointermove', [12, 22]);
    event('pointerup', [12, 22]);
    event('pointermove', [14, 25]);
    event('pointerdown', [14, 25]);
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [2, 23],
        [12, 23],
    ]);
    picker.cleanup();
});

test('Shift+click still toggles entities in the selection', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0])]);
    const picker = attachCanvasPicker(ui);
    ui.editor.restoreViewState({ snap: [] });
    const event = canvasEvents(ui);
    event('pointerdown', [5, 0], { shiftKey: true });
    event('pointerup', [5, 0]);
    assert.deepEqual(ui.selection(), [1]);
    event('pointerdown', [5, 0], { shiftKey: true });
    event('pointerup', [5, 0]);
    assert.deepEqual(ui.selection(), []);
    picker.cleanup();
});
