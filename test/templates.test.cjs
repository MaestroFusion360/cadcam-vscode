const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { evaluateExpression } = require('../out/templates/expression');
const { expand } = require('../out/templates/expand');
const { expandCadArrays } = require('../out/templates/cadArrays');
const { getTemplate, listTemplates, loadLibrary, readTemplate } = require('../out/templates/library');

const root = path.resolve(__dirname, '..');
const rectangleTemplate = () => readTemplate(structuredClone(require('./fixtures/rectangle-template.json')), 'drawing');
const load = () => loadLibrary(path.join(root, 'templates'));
const read = async (file) => JSON.parse(await readFile(path.join(root, file), 'utf8'));

test('template arithmetic has precedence, finite values and bounded comparisons', () => {
    const values = { width: 12, depth: 3 };
    assert.equal(evaluateExpression('width-2*depth', values), 6);
    assert.equal(evaluateExpression('-(width + depth)/3', values), -5);
    assert.equal(evaluateExpression('max(min(width, 5), abs(-depth))', values), 5);
    assert.equal(evaluateExpression('width >= 4*depth', values, true), true);
    assert.equal(evaluateExpression('width < 4*depth', values, true), false);
    assert.equal(evaluateExpression('1e-3 + .5', values), 0.501);
    for (const expression of ['1/0', '1e309', 'width + missing', 'NaN', '1<2', 'min(1)', 'abs(1,2)']) {
        assert.throws(() => evaluateExpression(expression, values), expression);
    }
    assert.throws(() => evaluateExpression('1 < 2 < 3', {}, true));
    assert.throws(() => evaluateExpression('('.repeat(25) + '1' + ')'.repeat(25), {}));
    assert.throws(() => evaluateExpression('1+'.repeat(130) + '1', {}));
});

test('expression grammar rejects code injection and inherited properties', () => {
    for (const expression of [
        'process.exit()',
        'globalThis',
        'constructor',
        'constructor.constructor("return process")()',
        'width.toString()',
        '1;2',
        '1/**/+2',
        '1**2',
        'Math.max(1,2)',
        'import("fs")',
        '1 || 2',
        '1[0]',
        '`1`',
    ]) {
        assert.throws(() => evaluateExpression(expression, { width: 1 }), expression);
    }
    assert.throws(() => evaluateExpression('width', Object.create({ width: 1 })));
});

test('template library expands every golden and preserves all original examples', async () => {
    const library = await load();
    assert.equal(library.size, 12);
    let originals = 0;
    for (const [id, template] of library) {
        const golden = await read(`templates/${id}/golden.json`);
        const result = expand(template);
        assert.deepEqual(result.errors, [], id);
        assert.deepEqual(result.recipe, golden.recipe, id);
        assert.deepEqual(
            Object.fromEntries(result.parameters.map(({ name, value }) => [name, value])),
            golden.parameters,
        );
        assert.equal(result.nativeValidated, false);
        if (golden.example) {
            originals++;
            assert.deepEqual(result.recipe, await read(golden.example), id);
        }
        const reversed = Object.fromEntries(Object.entries(golden.parameters).reverse());
        assert.equal(JSON.stringify(result.recipe), JSON.stringify(expand(template, reversed).recipe), id);
    }
    assert.equal(originals, 3);
});

test('template values are deterministic, bounded and typed', async () => {
    const library = await load();
    const template = rectangleTemplate();
    const result = expand(template, { width: 10.1234567894 });
    assert.deepEqual(result.recipe.actions[1].end, [10.123456789, 50]);
    assert.equal(result.parameters[0].source, 'supplied');
    assert.equal(result.parameters[1].source, 'default');
    assert.deepEqual(expand(template, { width: 0.001, height: 10000 }).errors, []);
    for (const values of [
        { width: 0 },
        { width: 10001 },
        { width: '10' },
        { width: NaN },
        { width: Infinity },
        { bogus: 1 },
        JSON.parse('{"__proto__":1}'),
        null,
        [],
    ]) {
        assert.throws(() => expand(template, values));
    }
    const pattern = getTemplate(library, 'plate-with-holes');
    for (const values of [{ nx: 2.5 }, { nx: 1, ny: 1 }, { nx: 32 }, { edge_offset: 2 }]) {
        assert.throws(() => expand(pattern, values));
    }
    assert.deepEqual(expand(pattern, { nx: 2, ny: 3, pitch_y: 15 }).errors, []);
});

test('boolean and choice substitutions preserve JSON types; rounding removes negative zero', async () => {
    const template = structuredClone(getTemplate(await load(), 'scene-actions'));
    const description = { en: 'Parameter', ru: 'Параметр' };
    template.parameters.positive = { type: 'boolean', unit: '', default: true, description };
    template.parameters.section_axis = { type: 'choice', unit: '', choices: ['X', 'Z'], default: 'Z', description };
    const section = template.recipe.actions[4];
    section.positive = '${positive}';
    section.axis = '${section_axis}';
    section.offset = '${-0.0000000001}';
    const result = expand(readTemplate(template, template.id), { positive: false, section_axis: 'X' });
    assert.deepEqual(result.errors, []);
    assert.equal(result.recipe.actions[4].positive, false);
    assert.equal(result.recipe.actions[4].axis, 'X');
    assert.equal(Object.is(result.recipe.actions[4].offset, -0), false);
    assert.throws(() => expand(template, { positive: 0 }));
    assert.throws(() => expand(template, { section_axis: 'Y' }));
});

test('library rejects malformed schemas, unknown operations and template key injection', async () => {
    const original = rectangleTemplate();
    for (const mutate of [
        (template) => {
            template.requires.push('execute_shell');
        },
        (template) => {
            template.requires.pop();
        },
        (template) => {
            template.parameters.width.min = 999999;
        },
        (template) => {
            template.recipe.actions[1].end[0] = '${process.exit()}';
        },
        (template) => {
            template.recipe.actions[1].end[0] = 'prefix ${width}';
        },
        (template) => {
            Object.defineProperty(template.recipe, '__proto__', { value: {}, enumerable: true });
        },
        (template) => {
            template.category = ['cad'];
        },
    ]) {
        const template = structuredClone(original);
        mutate(template);
        assert.throws(() => readTemplate(template, template.id));
    }
});

test('template search is localized and filters by category and tags', async () => {
    const library = await load();
    assert.equal(listTemplates(library, {}).length, 12);
    assert(listTemplates(library, { query: 'фланец' }).some(({ id }) => id === 'flange-3d'));
    assert.deepEqual(
        listTemplates(library, { query: 'flange', category: 'cad' }).map(({ id }) => id),
        ['flange-2d'],
    );
    assert.deepEqual(
        listTemplates(library, { tags: ['grid'], category: 'cad' }).map(({ id }) => id),
        ['plate-with-hole-grid'],
    );
    assert.throws(() => getTemplate(library, '../plate'));
    assert.throws(() => listTemplates(library, { tags: 'cad' }));
});

test('2D templates generate variable rectangular and circular hole arrays as native v1 circles', async () => {
    const library = await load();
    const grid = getTemplate(library, 'plate-with-hole-grid');
    const flange = getTemplate(library, 'flange-2d');
    const holes = (result) => {
        assert.deepEqual(result.errors, []);
        assert(!result.recipe.actions.some((action) => action.op === 'array'));
        return result.recipe.actions.filter((action) => action.op === 'circle' && action.layer === 'HOLES');
    };
    const result = expand(grid, { nx: 3, ny: 2 });
    assert.deepEqual(
        holes(result).map(({ center }) => center),
        [
            [12, 12],
            [50, 12],
            [88, 12],
            [12, 48],
            [50, 48],
            [88, 48],
        ],
    );
    assert.deepEqual(
        holes(expand(grid, { nx: 1, ny: 3 })).map(({ center }) => center),
        [
            [50, 12],
            [50, 30],
            [50, 48],
        ],
    );
    assert.equal(holes(expand(flange, { bolt_count: 8 })).length, 8);
    assert.deepEqual(
        holes(expand(flange, { bolt_count: 2 })).map(({ center }) => center),
        [
            [35, 0],
            [-35, 0],
        ],
    );
    for (const values of [{ nx: 1, ny: 1 }, { nx: 2.5 }, { nx: 100, ny: 100 }, { nx: 20 }, { ny: 0 }]) {
        assert.throws(() => expand(grid, values));
    }
    for (const values of [{ bolt_count: 1 }, { bolt_count: 3.5 }, { bolt_count: 361 }, { bolt_count: 100 }]) {
        assert.throws(() => expand(flange, values));
    }
    assert.throws(() => expand(flange, { bolt_count: 4, bolt_radius: 25 }));
    const tampered = structuredClone(grid);
    tampered.recipe.actions[3].kind = 'execute_shell';
    assert.throws(() => readTemplate(tampered, tampered.id));
});

test('array limits apply to final coordinates and to repeated axes', async () => {
    const seed = { op: 'circle', center: [35, 0], radius: 30.310889132, layer: 'HOLES' };
    const circle = { op: 'array', kind: 'circular', seed, count: 3, sweep: 360, pivot: [0, 0] };
    assert.throws(() => expandCadArrays([circle], (n) => Number(n.toFixed(9))), /must not touch or overlap/);
    const library = await load();
    const grid = getTemplate(library, 'plate-with-hole-grid');
    const result = expand(grid, { width: 101, nx: 19, ny: 1, edge_offset: 2.000000001, hole_radius: 2 });
    assert.equal(result.recipe.actions.at(-1).center[0], 98.999999999);
    const scene = getTemplate(library, 'plate-with-holes');
    assert.deepEqual(expand(scene, { nx: 1, pitch_x: 1 }).errors, []);
    assert.throws(() => expand(scene, { nx: 2, pitch_x: 6 }), /Holes must not overlap/);
    const drawing = structuredClone(rectangleTemplate());
    drawing.recipe.actions[1].end[0] = '${' + ' '.repeat(256) + 'width}';
    assert.throws(() => expand(drawing), /Invalid template expression/);
});

test('2D template arrays match the actual Drawing Editor array command geometry', async () => {
    const { createArrayCommands } = await import('../resources/recipe-editor/drawing-editor/commands/arrays.js');
    const { createEntityGeometry } = await import('../resources/recipe-editor/drawing-editor/document/entities.js');
    const { Geometry } = await import('../resources/recipe-editor/drawing-editor/geometry/geometry.js');
    const library = await load();
    const entities = createEntityGeometry({ measureLine: () => 1 });
    const previous = globalThis.document;
    try {
        for (const [id, values, mode, count, rows, dx, dy] of [
            ['plate-with-hole-grid', { nx: 3, ny: 2 }, 'Rectangular Array', 3, 2, 38, 36],
            ['plate-with-hole-grid', { nx: 1, ny: 3 }, 'Rectangular Array', 1, 3, 76, 18],
            ['flange-2d', { bolt_count: 7 }, 'Circular Array', 7, 1, 0, 0],
        ]) {
            const result = expand(getTemplate(library, id), values);
            assert.deepEqual(result.errors, []);
            const holes = result.recipe.actions.filter((action) => action.op === 'circle' && action.layer === 'HOLES');
            const seed = entities.makeCircle(holes[0].center, holes[0].radius);
            const fields = {
                rows: { value: String(rows) },
                sweep: { value: '360' },
                'rotate-items': { checked: true },
            };
            globalThis.document = { getElementById: (key) => fields[key] };
            const command = createArrayCommands({
                session: { mode, points: [] },
                inputs: { count: () => count },
                measurements: {
                    lengthField: (key) => ({ 'spacing-x': dx, 'spacing-y': dy, 'center-x': 0, 'center-y': 0 })[key],
                },
                entities,
                propertyTransfer: { inherit: (entity) => entity },
            });
            const actual = [seed, ...command.copies([seed])];
            assert.equal(actual.length, holes.length);
            for (const [index, entity] of actual.entries()) {
                const [center, radius] = Geometry.circle_geometry(entities.contour(entity));
                assert(Geometry.dist(center, holes[index].center) < 1e-8, `${id}: center ${index}`);
                assert(Math.abs(radius - holes[index].radius) < 1e-8, `${id}: radius ${index}`);
            }
        }
    } finally {
        if (previous === undefined) delete globalThis.document;
        else globalThis.document = previous;
    }
});
