const assert = require('node:assert/strict');
const { test } = require('node:test');

test('outward cut offset preserves candidate segment counts and baseline areas', async () => {
    const { Geometry: G } = await import('../resources/recipe-editor/drawing-editor/geometry/geometry.js');
    for (const [mixed, areas] of [
        [false, [31647.048658, 31666.462117, 31667.675697]],
        [true, [31762.016713, 31778.869804, 31778.588773]],
    ]) {
        for (const [i, n] of [100, 400, 1600].entries()) {
            const contour = new G.Contour(
                Array.from({ length: n }, (_, j) => {
                    const angle = (2 * Math.PI * j) / n;
                    const radius = mixed ? 100 + 8 * Math.sin(5 * angle) : 100;
                    return [radius * Math.cos(angle), radius * Math.sin(angle), mixed && j % 3 === 0 ? 0.02 : 0];
                }),
                true,
            );
            const result = G.offset_contour(contour, -0.4, 'cut');
            assert.equal(result.length, 1);
            assert.equal([...result[0].segments()].length, n, `mixed=${mixed}; n=${n}`);
            assert.ok(Math.abs(result[0].signed_area() - areas[i]) < 1e-5);
        }
    }
});
