const { importPreviewModule } = require('./previewModules.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');

test('35 degree insert touches the trace at the midpoint of the nose arc', async () => {
    const { turningToolPolygon } = await importPreviewModule('geometry/tool-geometry.js');
    for (const [application, orientation] of [
        ['id', 6],
        ['id', 7],
        ['od', 7],
        ['od', 8],
    ]) {
        const points = turningToolPolygon({
            shape: 'diamond_35',
            application,
            orientation,
            nose_radius: 0.4,
            insert_length: 16,
        });
        const axis = orientation === 7 ? 1 : 0;
        const offsets = points.map((p) => p[1 - axis]);
        assert.ok(Math.abs(Math.max(...offsets) + Math.min(...offsets)) < 1e-9);
        assert.ok(points.some(([x, z]) => Math.hypot(x, z) < 1e-9));
        assert.ok(points.every((p) => (orientation === 6 ? -1 : 1) * p[axis] >= -1e-9));
    }
});
