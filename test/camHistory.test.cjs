const { importPreviewModule } = require('./previewModules.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('CAM draft history undoes and redoes one snapshot at a time', async () => {
    const { CamHistory } = await importPreviewModule('cam/cam-history.js');
    const history = new CamHistory({ operations: [] });
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);
    assert.equal(history.record({ operations: [] }), false);

    const first = { operations: [{ id: 'op1', parameters: { bottom: -1 } }] };
    const second = { operations: [{ id: 'op1', parameters: { bottom: -2 } }] };
    assert.equal(history.record(first), true);
    assert.equal(history.record(first), false);
    assert.equal(history.record(second), true);
    assert.equal(history.canUndo, true);

    const undone = history.undo();
    assert.deepEqual(undone, first);
    undone.operations[0].parameters.bottom = -50;
    first.operations[0].parameters.bottom = -99;
    assert.deepEqual(history.redo(), second);
    assert.equal(history.undo().operations[0].parameters.bottom, -1);
    assert.deepEqual(history.undo(), { operations: [] });
    assert.equal(history.canUndo, false);
    assert.equal(history.undo(), undefined);
    assert.deepEqual(history.redo(), { operations: [{ id: 'op1', parameters: { bottom: -1 } }] });
    assert.deepEqual(history.redo(), second);
    assert.equal(history.canRedo, false);

    assert.deepEqual(history.undo(), { operations: [{ id: 'op1', parameters: { bottom: -1 } }] });
    const branch = { operations: [], setup: { wcs: 'G55' } };
    assert.equal(history.record(branch), true);
    assert.equal(history.canRedo, false);
    assert.deepEqual(history.redo(), undefined);
    assert.deepEqual(history.undo(), { operations: [{ id: 'op1', parameters: { bottom: -1 } }] });

    history.reset({ operations: [] });
    assert.equal(history.canUndo, false);
    assert.equal(history.canRedo, false);
    assert.deepEqual(history.snapshots, [JSON.stringify({ operations: [] })]);
});
