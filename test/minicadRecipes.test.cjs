const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, stat } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createCommands, miniCadCommandFormats } = require('../out/commands');
const { commandText } = require('../out/commandText');
const { buildCadRecipe } = require('../out/minicad/cadRecipe');
const { buildCamRecipe } = require('../out/minicad/camRecipe');
const { buildSceneRecipe } = require('../out/minicad/sceneRecipe');
const { parseNumbers, RecipeCancelled } = require('../out/minicad/recipePrompts');
const { parseDrawingInfo } = require('../out/minicad/selection');
const { withRecipeFile, writeRecipe } = require('../out/minicad/interactive');
const { resolveSettings } = require('../out/settings');
const { execute } = require('../out/workflow');

const catalog = createCommands(path.resolve(__dirname, '../presets/builtin.json'), commandText);
const drawingReport = {
    layers: [{ name: 'OUTLINE', visible: true, count: 1, locked: false, types: { LWPOLYLINE: 1 } }],
    contour_details: [{ layer: 'OUTLINE', handles: ['AB', 'AC'], closed: true, area: 60, bbox: [0, 0, 10, 6] }],
    setup: null,
    tools: [],
};

function scripted(answers, report = drawingReport) {
    const queue = [...answers];
    return {
        done: () => assert.deepEqual(queue, []),
        async pick(title, choices) {
            assert(queue.length, title);
            const value = queue.shift();
            if (value !== undefined)
                assert(
                    choices.some((item) => item.value === value),
                    title + ' ' + value,
                );
            return value;
        },
        async select(title, choices) {
            assert(queue.length, title);
            const value = queue.shift();
            if (value !== undefined)
                assert(
                    value.every((option) => choices.some((item) => item.value === option)),
                    title,
                );
            return value;
        },
        async text(title, validate) {
            assert(queue.length, title);
            const value = queue.shift();
            if (value !== undefined) assert.equal(validate(value), undefined, title);
            return value;
        },
        async file() {
            assert.fail('Unexpected file dialog');
        },
        async inspect(args) {
            assert.deepEqual(args.slice(0, 4), ['inspect', '--geometry', '--json', '--']);
            return report;
        },
    };
}

function cadAnswers() {
    return ['layer', 'OUTLINE', '7', 'yes', 'rectangle', '0 0', '70 50', 'OUTLINE', 'no'];
}

function camAnswers() {
    return [
        'milling',
        'O1001',
        'G54',
        'fanuc',
        'box',
        '-5 75 -5 55 -8 0',
        'contour',
        'Outside',
        'contours',
        ['0'],
        '',
        '1',
        '4',
        '0 -2 5',
        '6000 400 100',
        'no',
        '1',
        'outside',
        'ccw',
        'no',
        'no',
    ];
}

function sceneAnswers() {
    return ['primitive', 'Block', 'box', '70 50 8', 'translate', '5 0 0', '', 'no'];
}

async function fixture(use) {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'cadcam-recipe-test-'));
    try {
        return await use(folder);
    } finally {
        await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    }
}

function prompts(ui, { input, output } = {}) {
    return {
        miniCad: ui,
        async input() {
            if (input !== undefined) return input;
            assert.fail('Unexpected input');
        },
        async output(_field, suggested) {
            return output === false ? undefined : suggested;
        },
        async parameter(field) {
            assert.fail('Unexpected parameter: ' + field.label);
        },
        async outputDirectory(suggested) {
            return suggested;
        },
        async args() {
            assert.fail('Unexpected manual CLI arguments');
        },
        async preset() {
            assert.fail('Unexpected preset selection');
        },
        presetError(error) {
            throw error;
        },
    };
}

test('numeric input is deterministic and rejects incomplete or non-finite fields', () => {
    assert.deepEqual(parseNumbers(' -1.25 +2e1 .5 ', 3), [-1.25, 20, 0.5]);
    for (const value of ['1,000', '1 000', '1.000,5']) assert.equal(parseNumbers(value, 1), undefined);
    for (const value of ['1', '1 2 3', 'Infinity 4', 'NaN 4', '1e1000 4', '0x10 4', '15mm 2']) {
        assert.equal(parseNumbers(value, 2), undefined, value);
    }
    assert.throws(() => parseDrawingInfo({ layers: [] }), /layer and contour/);
});

test('builds ordered CAD actions with their entered layer and coordinates', async () => {
    const ui = scripted(cadAnswers());
    assert.deepEqual(await buildCadRecipe(ui), {
        version: 1,
        actions: [
            { op: 'layer', name: 'OUTLINE', color: 7 },
            { op: 'rectangle', start: [0, 0], end: [70, 50], layer: 'OUTLINE' },
        ],
    });
    ui.done();
    await assert.rejects(buildCadRecipe(scripted(['circle', undefined])), RecipeCancelled);
});

test('graphical edge selection builds a fillet without handles or segment prompts', async () => {
    const ui = scripted(['fillet', '5', '', 'no']);
    let edge = 0;
    ui.activeFile = 'ignored.dxf';
    ui.selectEntities = async (title, file, options) => {
        assert.equal(title, 'Select edge');
        assert.equal(file, 'input.dxf');
        assert.deepEqual(options, { count: 1, min: 1 });
        return edge++ === 0 ? [{ handle: 'AB', x: 1, y: 2, segment: 0 }] : [{ handle: 'AC', x: 3, y: 4 }];
    };
    assert.deepEqual(await buildCadRecipe(ui, 'input.dxf'), {
        version: 1,
        actions: [
            {
                op: 'fillet',
                picks: [
                    { handle: 'AB', point: [1, 2], segment: 0 },
                    { handle: 'AC', point: [3, 4] },
                ],
                radius: 5,
            },
        ],
    });
    ui.done();
});

test('CAM builder uses MiniCAD contour handles and the specified machining setup', async () => {
    const ui = scripted(camAnswers());
    assert.deepEqual(await buildCamRecipe(ui, 'input.dxf'), {
        version: 1,
        setup: {
            machine: 'milling',
            name: 'O1001',
            wcs: 'G54',
            lcs: 'wcs',
            postprocessor: 'fanuc',
            stock: [-5, 75, -5, 55, -8, 0],
        },
        tools: { 1: { tool: 1, diameter: 4 } },
        operations: [
            {
                kind: 'contour',
                name: 'Outside',
                select: { handles: ['AB', 'AC'] },
                tool: '1',
                parameters: {
                    top: 0,
                    bottom: -2,
                    safe: 5,
                    speed: 6000,
                    feed: 400,
                    plunge: 100,
                    coolant: false,
                    stepdown: 1,
                    side: 'outside',
                    direction: 'ccw',
                    lead_enabled: false,
                },
            },
        ],
    });
    ui.done();
    const rejected = scripted(camAnswers());
    const text = rejected.text;
    rejected.text = (title, validate) => {
        if (title.startsWith('Top Z')) {
            assert.ok(validate('0 2 5'));
            assert.ok(validate('0 -2 0'));
            return Promise.resolve(undefined);
        }
        return text(title, validate);
    };
    await assert.rejects(buildCamRecipe(rejected, 'input.dxf'), RecipeCancelled);
});

test('scene builder creates the entered primitive and placement and validates dimensions', async () => {
    const ui = scripted(sceneAnswers());
    assert.deepEqual(await buildSceneRecipe(ui), {
        version: 1,
        objects: [{ name: 'Block', primitive: 'box', size: [70, 50, 8], transform: { translate: [5, 0, 0] } }],
    });
    ui.done();
    const invalid = scripted(['primitive', 'Block', 'box']);
    const text = invalid.text;
    invalid.text = async (title, validate) => {
        if (!title.startsWith('Box size')) return text(title, validate);
        assert.ok(validate('3 4 0'));
        assert.ok(validate('-3 4 5'));
        return undefined;
    };
    await assert.rejects(buildSceneRecipe(invalid), RecipeCancelled);
});

test('command validates a generated CAD recipe, cleans up and replays its contents', () =>
    fixture(async (root) => {
        const settings = resolveSettings(root, () => undefined, {});
        let temporary, replay;
        async function run(_name, jobs, _directory, resolved) {
            const [validate, apply] = jobs;
            temporary = validate.args[3];
            assert.deepEqual(validate.args, ['cad', 'validate', '--recipe', temporary, '--json']);
            assert.deepEqual(apply.args, [
                'cad',
                'apply',
                '--new',
                '--recipe',
                temporary,
                '--json',
                '-o',
                path.join(root, 'drawing.dxf'),
            ]);
            assert.deepEqual(JSON.parse(await readFile(temporary, 'utf8')), resolved.generatedRecipe.value);
            assert.equal(resolved.inputs.recipe, undefined);
            replay = resolved;
            return { status: 'ok', files: [], steps: [] };
        }
        const ui = scripted(['build', ...cadAnswers()]);
        assert.equal((await catalog.invoke('createDrawing', {}, settings, run, prompts(ui))).status, 'ok');
        ui.done();
        await assert.rejects(stat(temporary), { code: 'ENOENT' });
        assert.equal(
            (await catalog.invoke('createDrawing', replay, settings, run, prompts(scripted([])), true)).status,
            'ok',
        );
        await assert.rejects(stat(temporary), { code: 'ENOENT' });
    }));

test('cancellation at the builder and at the output picker starts no write jobs', () =>
    fixture(async (root) => {
        const settings = resolveSettings(root, () => undefined, {});
        const run = async () => assert.fail('No MiniCAD commands should run');
        const before = await catalog.invoke(
            'createDrawing',
            {},
            settings,
            run,
            prompts(scripted(['build', 'rectangle', undefined])),
        );
        const after = await catalog.invoke(
            'createDrawing',
            {},
            settings,
            run,
            prompts(scripted(['build', ...cadAnswers()]), { output: false }),
        );
        assert.deepEqual(before, { status: 'cancelled', files: [], steps: [] });
        assert.deepEqual(after, before);
        await assert.rejects(stat(path.join(root, 'drawing.dxf')), { code: 'ENOENT' });
    }));

test('built-in drawing preset uses the same recipe builder and protects its temporary input', () =>
    fixture(async (root) => {
        const settings = resolveSettings(root, () => undefined, {});
        const ui = scripted(['build', ...cadAnswers()]);
        let file;
        const result = await catalog.invoke(
            'runPreset',
            { preset: 'json-to-drawing', outputDirectory: 'results' },
            settings,
            async (_name, jobs, _directory, resolved) => {
                assert.deepEqual(
                    jobs.map(({ args }) => args.slice(0, 2)),
                    [
                        ['cad', 'validate'],
                        ['cad', 'apply'],
                        ['render', path.join(root, 'results', 'drawing.dxf')],
                    ],
                );
                file = jobs[0].args[3];
                assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), resolved.generatedRecipe.value);
                assert.equal(resolved.preset, 'json-to-drawing');
                return { status: 'ok', files: [], steps: [] };
            },
            prompts(ui),
        );
        assert.equal(result.status, 'ok');
        ui.done();
        await assert.rejects(stat(file), { code: 'ENOENT' });
    }));

test('ready recipes, direct solid input and profile selection keep the correct CLI contracts', () =>
    fixture(async (root) => {
        const settings = resolveSettings(root, () => undefined, {});
        const step = path.join(root, 'Model With Spaces.STEP');
        const dxf = path.join(root, 'drawing.dxf');
        const recipe = path.join(root, 'existing.json');
        const commands = [];
        const run = async (_name, [job]) => {
            commands.push(job.args);
            return { status: 'ok', files: [], steps: [] };
        };
        await catalog.invoke('createDrawing', { inputs: { recipe } }, settings, run);
        const ui = scripted([]);
        ui.activeFile = step;
        await catalog.invoke('inspect3DModel', {}, settings, run, prompts(ui));
        await catalog.invoke('export3DModel', { inputs: { source: step } }, settings, run);
        await catalog.invoke(
            'extrudeProfiles',
            {},
            settings,
            run,
            prompts(scripted(['pick', ['0'], 'XY', '12']), { input: dxf }),
        );
        assert.deepEqual(commands, [
            ['cad', 'apply', '--new', '--recipe', recipe, '--json', '-o', dxf],
            ['3d', 'stats', '--source', step, '--json'],
            ['3d', 'apply', '--source', step, '--json', '-o', path.join(root, 'export.step')],
            [
                '3d',
                'extrude',
                dxf,
                '--thickness',
                '12',
                '--plane',
                'XY',
                '--json',
                '-o',
                path.join(root, 'extruded.step'),
                '--handles',
                'AB',
                'AC',
            ],
        ]);
        assert.deepEqual(miniCadCommandFormats('inspect3DModel'), ['json', 'step', 'stp', 'stl']);
        assert.deepEqual(miniCadCommandFormats('regenerateToolpath'), ['dxf', 'cnc']);
        assert.equal(miniCadCommandFormats('analyzeGCode'), undefined);
    }));

test('invalid generated numbers fail before a temporary recipe is written', () =>
    withRecipeFile(async (file) => {
        await assert.rejects(
            writeRecipe(
                {
                    kind: 'scene',
                    field: 'scene',
                    value: {
                        version: 1,
                        objects: [{ name: 'Bad', primitive: 'cylinder', radius: Infinity }],
                    },
                },
                file,
            ),
            /finite/,
        );
        await assert.rejects(stat(file), { code: 'ENOENT' });
    }));

test(
    'generated CAD, CAM and 3D workflows execute with the real MiniCAD CLI',
    {
        skip: !process.env.CADCAM_MINICAD_LAUNCHER,
    },
    () =>
        fixture(async (root) => {
            const settings = resolveSettings(
                root,
                (key) => (key === 'minicad.cliPath' ? JSON.parse(process.env.CADCAM_MINICAD_LAUNCHER) : undefined),
                {},
            );
            const context = { signal: new AbortController().signal, log: () => undefined };
            const run = (_name, jobs, directory) => execute(jobs, settings, context, undefined, directory);
            const drawing = await catalog.invoke(
                'createDrawing',
                {},
                settings,
                run,
                prompts(scripted(['build', ...cadAnswers()])),
            );
            assert.equal(drawing.status, 'ok', drawing.error);
            assert.deepEqual(
                drawing.steps.map(({ args }) => args.slice(0, 2)),
                [
                    ['cad', 'validate'],
                    ['cad', 'apply'],
                ],
            );
            const dxf = drawing.files[0];
            const inspect = await execute(
                [
                    {
                        app: 'minicad',
                        args: ['inspect', '--geometry', '--json', '--', dxf],
                        cwd: root,
                        launcher: settings.launchers.minicad,
                    },
                ],
                settings,
                context,
            );
            assert.equal(inspect.status, 'ok', inspect.error);
            const generated = await catalog.invoke(
                'generateCamOperations',
                {},
                settings,
                run,
                prompts(scripted(['build', ...camAnswers()], inspect.steps[0].report), { input: dxf }),
            );
            assert.equal(generated.status, 'ok', generated.error);
            assert.deepEqual(
                generated.steps.map(({ args }) => args.slice(0, 2)),
                [
                    ['cam', 'validate'],
                    ['cam', 'generate'],
                ],
            );
            assert.match(generated.files[0], /\.cnc$/i);
            const machining = [
                [
                    'turned.cnc',
                    [
                        'turning',
                        'O1002',
                        'G54',
                        '50 0 70 0',
                        'turn_drilling',
                        'Axial drill',
                        '',
                        '1',
                        '2',
                        '10 50',
                        'cw',
                        'G99',
                        '800',
                        '0.15',
                        '2',
                        'no',
                        '10 0',
                        'no',
                    ],
                ],
                [
                    'cut.cnc',
                    [
                        'cutting',
                        'O1003',
                        'G54',
                        'O-CRS0',
                        '.120',
                        '50 50',
                        'Laser cut',
                        'contours',
                        ['0'],
                        '0 -1 5',
                        '0.2 120',
                        'keep',
                        'no',
                    ],
                ],
            ];
            for (const [filename, replies] of machining) {
                const result = await catalog.invoke(
                    'generateCamOperations',
                    { outputs: { result: filename } },
                    settings,
                    run,
                    prompts(scripted(['build', ...replies], inspect.steps[0].report), { input: dxf }),
                );
                assert.equal(result.status, 'ok', result.error);
                assert.equal(result.files[0], path.join(root, filename));
            }
            const model = await catalog.invoke(
                'create3DModel',
                {},
                settings,
                run,
                prompts(scripted(['build', ...sceneAnswers()])),
            );
            assert.equal(model.status, 'ok', model.error);
            const statistics = await catalog.invoke(
                'inspect3DModel',
                { inputs: { source: model.files[0] } },
                settings,
                run,
            );
            assert.equal(statistics.status, 'ok', statistics.error);
            assert.ok(statistics.steps[0].report.objects[0].volume > 0);
        }),
);
