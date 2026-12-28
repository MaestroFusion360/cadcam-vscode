const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserPort, port } = require('./drawingPort.helpers.cjs');

test('command previews render transient leader, text, measurements, copies and transforms', async () => {
    const ui = await browserPort();
    const { createPreviewPainter } = await import(port + 'commands/preview.js');
    const drawn = [],
        strokes = [],
        labels = [],
        boxes = [];
    const shape = {
        kind: 'line',
        vertices: [
            [0, 0, 0],
            [1, 1, 0],
        ],
        closed: false,
    };
    const session = { mode: 'Leader', points: [[0, 0]] };
    const pointer = { mouse: [10, 10] };
    const preview = createPreviewPainter({
        session,
        pointer,
        renderer: {
            screen: (p) => p,
            draw: (shape, _, ghost) => {
                assert.ok(ghost);
                drawn.push(shape);
            },
            strokeLine: (...args) => strokes.push(args),
            context: {
                save() {},
                restore() {},
                beginPath() {},
                arc() {},
                fill() {},
                fillText: (...args) => labels.push(args),
                strokeRect: (...args) => boxes.push(args),
            },
        },
        viewport: { zoom: 1 },
        measurements: {
            mmToModel: (n) => n,
            leaderSizes: () => ({ height: 3 }),
            lengthText: String,
            displayUnit: 'mm',
            lengthField: () => 3,
        },
        store: { selectedEntities: () => [shape] },
        arrays: { copies: () => [shape] },
        clipboard: { preview: () => [shape] },
        transforms: { transformed: () => [shape] },
        editing: { referenceCommands: new Set() },
        inputs: { construct: () => shape },
        tell() {},
    });
    preview();
    assert.equal(drawn.at(-1).kind, 'leader');
    session.mode = 'Text';
    session.textDraft = { p: [0, 0], width: 10, boxHeight: 10 };
    ui.element('text-content').value = 'Test';
    preview();
    assert.equal(drawn.at(-1).text, 'Test');
    assert.equal(boxes.length, 1);
    delete session.textDraft;
    session.mode = 'Measure';
    ui.element('measure-kind').value = 'distance';
    preview();
    assert.ok(labels.at(-1)[0].endsWith('mm'));
    session.measurement = { a: [0, 0], b: [3, 4] };
    preview();
    assert.equal(labels.at(-1)[0], '5 mm');
    for (const mode of ['Rectangular Array', 'Paste insertion point', 'Move', 'Rotate']) {
        session.mode = mode;
        const before = drawn.length;
        preview();
        assert.equal(drawn.length, before + 1);
    }
    assert.deepEqual(session.points, [[0, 0]]);
});
