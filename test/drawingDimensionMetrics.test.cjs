const assert = require('node:assert/strict');
const { test } = require('node:test');
const port = '../resources/recipe-editor/drawing-editor/';

test('dimension placement uses glyph advances, stacked tolerance and multiline labels', async () => {
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const base = { kind: 'dimension', dim: 'horizontal', a: [0, 0], b: [20, 0], p: [0, 5], height: 5, arrowSize: 2 };
    const outside = (entity) => dimensionParts(entity).arrows[0][1][0] < 0;
    assert.equal(outside({ ...base, override: 'iiiiii' }), false);
    assert.equal(outside({ ...base, override: 'WWWWWW' }), true);
    assert.equal(outside({ ...base, override: 'WWWWWW', annotation: { placement: 'inside' } }), false);
    assert.equal(outside({ ...base, override: 'i', annotation: { placement: 'outside' } }), true);
    assert.equal(outside({ ...base, override: '10', annotation: { below: 'WWWWWW' } }), true);
    assert.equal(
        outside({
            ...base,
            override: '10',
            annotation: { fit: 'H7' },
            tolerance: { format: 'deviations', upper: 0.1234, lower: -0.1234 },
        }),
        true,
    );
});
