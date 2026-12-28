const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserPort, line, port, attachCanvasPicker } = require('./drawingPort.helpers.cjs');

test('quadrant, perpendicular and tangent snaps are analytic and respect finite curves', async () => {
    const { createSnapIndex, snapAt } = await import(port + 'snapping/snap-index.js');
    const circle = {
        kind: 'circle',
        vertices: [
            [-5, 0, 1],
            [5, 0, 1],
        ],
        closed: true,
    };
    const index = createSnapIndex([circle, line([0, 10], [10, 10])]);
    const snap = (p, mode, from = []) => snapAt(index, p, 0.3, new Set([mode]), from, 0);
    assert.deepEqual(snap([0.1, 5.1], 'Quadrants'), { kind: 'Quadrants', point: [0, 5] });
    assert.deepEqual(snap([3.1, 10.1], 'Perpendicular', [[3, 7]]), { kind: 'Perpendicular', point: [3, 10] });
    const target = [2.5, 5 * Math.sqrt(0.75)];
    const tangent = snap(target, 'Tangents', [[10, 0]]);
    assert.equal(tangent.kind, 'Tangents');
    assert.ok(Math.hypot(tangent.point[0] - target[0], tangent.point[1] - target[1]) < 1e-8);
    assert.equal(snap(target, 'Tangents', [[0, 0]]), null);
    const arc = {
        kind: 'arc',
        vertices: [
            [5, 0, 1],
            [-5, 0, 0],
        ],
        closed: false,
    };
    const arcIndex = createSnapIndex([arc]);
    assert.equal(snapAt(arcIndex, [0, -5], 0.3, new Set(['Quadrants']), [], 0), null);
});

test('ortho and polar constrain pointer points, but object snaps win', async () => {
    const ui = await browserPort();
    const picker = attachCanvasPicker(ui);
    ui.load();
    ui.editor.restoreViewState({ snap: [] });
    ui.element('ortho').checked = true;
    ui.tool('Line');
    picker.pick([0, 0]);
    picker.pick([10, 3]);
    assert.deepEqual(ui.document().entities[0].vertices, [
        [0, 0, 0],
        [10, 0, 0],
    ]);
    ui.load();
    ui.element('ortho').checked = false;
    ui.element('polar').checked = true;
    ui.element('polar-step').value = '45';
    ui.tool('Line');
    picker.pick([0, 0]);
    picker.pick([7, 6]);
    const [, end] = ui.document().entities[0].vertices;
    assert.ok(Math.abs(end[0] - end[1]) < 1e-9);
    ui.load([{ kind: 'point', p: [10, 3], layer: '0' }]);
    ui.editor.restoreViewState({ snap: ['Points'] });
    ui.tool('Line');
    picker.pick([0, 0]);
    picker.pick([10, 3]);
    assert.deepEqual(ui.document().entities[1].vertices[1], [10, 3, 0]);
    ui.element('polar').checked = false;
    picker.cleanup();
});

test('snap chunks follow local edits, undo, redo and layer visibility without retaining old geometry', async () => {
    await browserPort();
    const { createDrawingStore } = await import(port + 'document/document-store.js');
    const { createSnapController } = await import(port + 'snapping/controller.js');
    const { createEntityGeometry } = await import(port + 'document/entities.js');
    const store = createDrawingStore();
    const entities = createEntityGeometry({ measureLine: (text, height) => text.length * height });
    store.load({
        layers: { 0: { color: '#fff', visible: true, locked: false } },
        entities: Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, kind: 'point', layer: '0', p: [i * 20, 0] })),
    });
    const session = { mode: 'Line', points: [] };
    const controller = createSnapController({
        store,
        session,
        measurements: { lengthField: () => 10 },
        viewport: { zoom: 10 },
        pointer: {},
        entities,
        render: () => {},
    });
    store.subscribe(controller.invalidate);
    controller.setSnapKinds(['Points']);
    const snap = (x) => controller.snap([x, 0.5], { grid: false });
    assert.deepEqual(snap(6000), [6000, 0]);
    store.change(() => (store.find(301).p = [6005, 0]), [301]);
    assert.deepEqual(snap(6000), [6000, 0.5]);
    assert.deepEqual(snap(6005), [6005, 0]);
    store.travel(true);
    assert.deepEqual(snap(6000), [6000, 0]);
    assert.deepEqual(snap(6005), [6005, 0.5]);
    store.travel(false);
    assert.deepEqual(snap(6005), [6005, 0]);
    store.change(() => (store.document.layers[0].visible = false), []);
    assert.deepEqual(snap(6005), [6005, 0.5]);
    store.travel(true);
    assert.deepEqual(snap(6005), [6005, 0]);
});
