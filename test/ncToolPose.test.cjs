const assert = require('node:assert/strict');
const { test } = require('node:test');
const { previewTrace } = require('../out/preview/trace/previewTrace');
const { importPreviewModule } = require('./previewModules.cjs');

function motion(index, extra = {}) {
    return {
        move: 1,
        x_scale: 1,
        start_x: index,
        start_y: 0,
        start_z: 0,
        end_x: index + 1,
        end_y: 0,
        end_z: 0,
        tool: 'T3',
        ...extra,
    };
}

test('NC tool pose preserves EGP 5-axis tool orientation for each motion', async () => {
    const c = Math.cos(Math.PI / 6);
    const s = Math.sin(Math.PI / 6);
    const orientation = [
        [1, 0, 0],
        [0, c, -s],
        [0, s, c],
    ];
    const trace = previewTrace({
        language: 'fanuc_mill',
        motions: [motion(0), motion(1, { tool_orientation: orientation, start_tool_orientation: orientation })],
    });
    assert.ok(trace.toolOrientations);
    const values = [...new Float32Array(trace.toolOrientations)];
    assert.equal(values.length, 18);
    assert.ok(values.slice(0, 9).every((value) => value === 0));
    [1, 0, 0, 0, c, -s, 0, s, c].forEach((value, index) => assert.ok(Math.abs(values[9 + index] - value) < 1e-6));
    assert.equal(previewTrace({ motions: [motion(0)] }).toolOrientations, undefined);

    const { toolOrientationMatrix, toolPoseMatrix } = await importPreviewModule('geometry/tool-pose.js');
    assert.equal(toolOrientationMatrix(trace.toolOrientations, 0), undefined);
    const parsed = toolOrientationMatrix(trace.toolOrientations, 1);
    assert.ok(parsed);
    parsed.forEach((value, index) => assert.ok(Math.abs(value - [1, 0, 0, 0, c, -s, 0, s, c][index]) < 1e-6));
    const pose = toolPoseMatrix(parsed, { x: 10, y: 20, z: 30 });
    [1, 0, 0, 10, 0, c, -s, 20, 0, s, c, 30, 0, 0, 0, 1].forEach((value, index) =>
        assert.ok(Math.abs(pose[index] - value) < 1e-6),
    );
    assert.equal(toolOrientationMatrix(trace.toolOrientations, 2), undefined);
});
