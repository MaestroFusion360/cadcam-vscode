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

test('radial and diameter captions follow their measured axis and have a full supporting line', async () => {
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const { inscriptionWidth } = await import(port + 'geometry/text-metrics.js');
    for (const dim of ['radius', 'diameter']) {
        for (const sign of [-1, 1]) {
            const entity = {
                kind: 'dimension',
                dim,
                a: [0, 0],
                b: [20 * sign, 10 * sign],
                p: [35 * sign, 17.5 * sign],
                height: 5,
                arrowSize: 2,
                textGap: 0.625,
                override: dim === 'diameter' ? '%%c44.72' : 'R22.36',
            };
            const parts = dimensionParts(entity);
            assert.ok(Math.abs(parts.text.angle - Math.atan2(10, 20)) < 1e-8);
            const axis = [Math.cos(parts.text.angle), Math.sin(parts.text.angle)];
            const project = ([x, y]) => x * axis[0] + y * axis[1];
            const center = project(parts.text.p);
            const half = inscriptionWidth(parts.text) / 2 + entity.textGap;
            const [begin, end] = parts.lines[0].map(project).sort((a, b) => a - b);
            assert.ok(begin <= center - half + 1e-8);
            assert.ok(end >= center + half - 1e-8);
            assert.ok(Math.abs(-parts.text.p[0] * axis[1] + parts.text.p[1] * axis[0] - entity.textGap) < 1e-8);
            assert.equal(dimensionParts({ ...entity, annotation: { shelf_direction: 'right' } }).text.angle, 0);
        }
    }
});

test('angular dimensions place their caption tangentially and short linear dimensions extend under the text', async () => {
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const { inscriptionWidth } = await import(port + 'geometry/text-metrics.js');
    const arc = dimensionParts({
        kind: 'dimension',
        dim: 'angular',
        center: [0, 0],
        a: [20, 0],
        b: [0, 20],
        p: [20, 20],
        height: 3,
        annotation: { placement: 'inside' },
    });
    assert.ok(Math.abs(arc.text.angle + Math.PI / 4) < 1e-8);
    const line = dimensionParts({
        kind: 'dimension',
        dim: 'horizontal',
        a: [0, 0],
        b: [5, 0],
        p: [0, 10],
        height: 5,
        override: 'WWWWWW',
        annotation: { placement: 'outside' },
    });
    assert.ok(line.text.p[0] > 5);
    assert.ok(line.lines[2][1][0] >= line.text.p[0] + inscriptionWidth(line.text) / 2);
});
