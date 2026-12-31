const { importPreviewModule } = require('./previewModules.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('STEP sections handle indexed and unindexed triangles, tangencies and disjoint parts', async () => {
    const { sectionSegments } = await importPreviewModule('geometry/section-geometry.js');
    const mesh = {
        position: Float32Array.of(-1, 0, 0, 1, 0, 0, 1, 2, 0),
        bounds: [
            [-1, 0, 0],
            [1, 2, 0],
        ],
    };
    const cut = (mesh, axis, at) => {
        const task = sectionSegments([mesh], axis, at);
        let result;
        do {
            result = task.next();
        } while (!result.done);
        return [...result.value];
    };
    assert.deepEqual(cut(mesh, 'x', 0), [0, 0, 0, 0, 1, 0]);
    assert.deepEqual(cut({ ...mesh, index: Uint32Array.of(0, 1, 2) }, 'x', 0), [0, 0, 0, 0, 1, 0]);
    assert.deepEqual(cut(mesh, 'y', 2), []);
    assert.deepEqual(cut(mesh, 'z', 0), []);
    assert.deepEqual(cut(mesh, 'x', 5), []);
});
