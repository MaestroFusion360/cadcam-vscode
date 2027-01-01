const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm, stat, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createCommands, miniCadCommandFormats } = require('../out/commands/commands');
const { commandText } = require('../out/commands/commandText');
const { buildCadRecipe } = require('../out/minicad/cadRecipe');
const { buildCamRecipe } = require('../out/minicad/camRecipe');
const { buildSceneRecipe } = require('../out/minicad/sceneRecipe');
const { parseNumbers, RecipeCancelled } = require('../out/minicad/recipePrompts');
const { parseDrawingInfo } = require('../out/minicad/selection');
const { withRecipeFile, writeRecipe } = require('../out/minicad/interactive');
const { resolveSettings } = require('../out/config/settings');
const { execute } = require('../out/workflow/workflow');
const {
    nativeModelPreview,
    nativeScenePreview,
    rebaseScene,
    validateNativeRecipe,
} = require('../out/minicad/nativeRecipe');
const { publicCatalog, validateScene } = require('../out/catalog/opCatalog');
const { readUserPresetDefinition, saveUserPreset, loadUserPresets } = require('../out/recipes/recipeStore');
const { resolveGroupTransforms } = require('../out/recipeEditor/sceneTransform');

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

test('direct scene export uses OCCT while only a scene-editor Apply stays in MiniCAD', () =>
    fixture(async (root) => {
        const settings = resolveSettings(root, () => undefined, {});
        const jobs = [];
        const run = async (_name, planned) => {
            jobs.push(planned.map(({ args, occtExport }) => ({ args, occtExport })));
            return { status: 'ok', files: [], steps: [] };
        };
        const editorUi = scripted([]);
        editorUi.recipeEditor = async () => ({
            kind: 'scene',
            recipe: { version: 1, objects: [{ name: 'Block', primitive: 'box', size: [70, 50, 8] }] },
        });
        const applied = await catalog.invoke('create3DModel', {}, settings, run, prompts(editorUi));
        assert.equal(applied.status, 'ok', applied.error);
        editorUi.done();
        const editorApply = jobs.at(-1).find(({ args }) => args[1] === 'apply');
        assert.equal(editorApply.occtExport, undefined);

        const promptUi = scripted(['build', ...sceneAnswers()]);
        const created = await catalog.invoke('create3DModel', {}, settings, run, prompts(promptUi));
        assert.equal(created.status, 'ok', created.error);
        promptUi.done();
        const directExport = jobs.at(-1).find(({ args }) => args[1] === 'apply');
        assert.equal(directExport.occtExport, true);

        const jsonUi = scripted(['build', ...sceneAnswers()]);
        const converted = await catalog.invoke(
            'runPreset',
            { preset: 'json-to-step', outputDirectory: 'results' },
            settings,
            run,
            prompts(jsonUi),
        );
        assert.equal(converted.status, 'ok', converted.error);
        jsonUi.done();
        const directConversion = jobs.at(-1).find(({ args }) => args[1] === 'apply');
        assert.equal(directConversion.occtExport, true);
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

test(
    'real MiniCAD previews ordered 3D actions and preserves STEP assembly paths on reopening',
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
            const inspect = async (args) => {
                const run = await execute(
                    [{ app: 'minicad', args, cwd: root, launcher: settings.launchers.minicad }],
                    settings,
                    { signal: new AbortController().signal, log: () => undefined },
                );
                assert.equal(run.status, 'ok', run.error);
                return run.steps[0].report;
            };
            const scene = {
                version: 1,
                objects: [
                    { name: 'part', primitive: 'box', size: [40, 30, 20] },
                    { name: 'spare', primitive: 'box', size: [10, 10, 10], transform: { translate: [60, 0, 0] } },
                ],
                actions: [
                    { op: 'pivot', object: 'part', mode: 'center' },
                    { op: 'position', object: 'part', point: [25, 0, 10] },
                    { op: 'section', object: 'part', axis: 'Z', offset: 10, positive: true },
                ],
            };
            assert.deepEqual(validateScene(scene), []);
            const { meshes, report } = await nativeScenePreview(inspect, scene);
            assert.equal(meshes.length, 2);
            assert.ok(meshes.every((mesh) => Buffer.from(mesh, 'base64').length > 84));
            assert.deepEqual(
                report.actions.map(({ op }) => op),
                scene.actions.map(({ op }) => op),
            );
            const sectioned = report.objects.find(({ name }) => name === 'part');
            assert.deepEqual(sectioned.section, ['Z', 10, true]);
            const assembly = path.join(root, 'parts.step');
            const recipeFile = path.join(root, 'assembly.json');
            await writeFile(recipeFile, JSON.stringify(scene));
            await inspect(['3d', 'apply', '--all', '-o', assembly, '--json', '--', recipeFile]);
            const imported = { version: 1, objects: [{ name: 'assembly', source: 'parts.step', assembly: true }] };
            assert.deepEqual(validateScene(imported), []);
            const importedReport = await validateNativeRecipe(inspect, 'scene', rebaseScene(imported, root));
            assert.equal(importedReport.objects.length, 2);
            assert.ok(importedReport.objects.every((body) => body.assembly?.path?.length));

            const group = rebaseScene(
                {
                    ...imported,
                    objects: [
                        ...imported.objects,
                        { name: 'box', primitive: 'box', size: [10, 10, 10] },
                        { name: 'tool', primitive: 'box', size: [2, 2, 2], transform: { translate: [104, 4, 4] } },
                    ],
                    actions: [
                        { op: 'position', object: 'box', point: [100, 0, 0] },
                        { op: 'boolean', object: 'box', tool: 'tool', operation: 'cut' },
                    ],
                },
                root,
            );
            const before = [
                ...importedReport.objects,
                {
                    name: 'box',
                    bounds: [
                        [100, 110],
                        [0, 10],
                        [0, 10],
                    ],
                },
            ];
            const center = [0, 1].map(
                (axis) =>
                    (Math.min(...before.map(({ bounds }) => bounds[axis][0])) +
                        Math.max(...before.map(({ bounds }) => bounds[axis][1]))) /
                    2,
            );
            const combined = await resolveGroupTransforms(
                inspect,
                {
                    ...group,
                    actions: [
                        ...group.actions,
                        {
                            op: 'group_transform',
                            selection: ['assembly', 'box', 'tool'],
                            transform: { translate: [10, 0, 0], rotate: [['Z', 90]] },
                            pivot: [...center, 0],
                        },
                    ],
                },
                (document) => assert.deepEqual(validateScene(document), []),
            );
            assert.ok(combined.actions.slice(group.actions.length).every(({ object }) => object !== 'tool'));
            assert.deepEqual(validateScene(combined), []);
            const moved = await validateNativeRecipe(inspect, 'scene', combined);
            assert.equal(moved.objects.length, 3);
            assert.ok(Math.abs(moved.objects.find(({ name }) => name === 'box').volume - 992) < 1e-6);
            const round = (bounds) => bounds.map((span) => span.map((value) => Math.round(value * 1e5) / 1e5 + 0));
            for (const {
                name,
                bounds: [[x0, x1], [y0, y1], z],
            } of before) {
                const actual = moved.objects.find((body) => body.name === name).bounds;
                const [cx, cy] = center;
                assert.deepEqual(
                    round(actual),
                    round([[cx + cy - y1 + 10, cx + cy - y0 + 10], [cy + x0 - cx, cy + x1 - cx], z]),
                );
            }

            const hidden = {
                ...scene,
                actions: [
                    ...scene.actions,
                    ...report.objects.map(({ name }) => ({ op: 'visible', object: name, value: false })),
                ],
            };
            const hiddenPreview = await nativeScenePreview(inspect, hidden);
            assert.deepEqual(hiddenPreview.meshes, []);
            assert.ok(hiddenPreview.report.objects.every(({ visible }) => !visible));
            const directReport = await inspect(['3d', 'stats', '--source', assembly, '--json']);
            const modelPreview = await nativeModelPreview(inspect, assembly, directReport);
            assert.deepEqual(
                modelPreview.meshNames,
                directReport.objects.map(({ name }) => name),
            );
            assert.ok(modelPreview.meshes.every((mesh) => Buffer.from(mesh, 'base64').length > 84));
            const supported = new Set(publicCatalog().sceneActions.map(({ op }) => op));
            assert.ok(scene.actions.every(({ op }) => supported.has(op)));

            // SQLite scenario storage keeps the authored recipe as a separate JSON input.
            const file = path.join(root, 'scenario-scene.json');
            await writeFile(file, JSON.stringify(hidden));
            const source = { workspaceFolder: root, presetsPath: '' };
            const preset = {
                id: 'user-scene',
                name: 'Scene',
                inputs: { scene: { label: 'Scene', path: file } },
                steps: [{ app: 'minicad', command: ['3d', 'stats'], args: ['${scene}', '--json'] }],
            };
            await saveUserPreset(source, preset);
            const definition = JSON.parse(await readUserPresetDefinition(source, preset.id));
            assert.deepEqual(definition, preset);
            const [stored] = await loadUserPresets(source);
            assert.deepEqual(JSON.parse(await readFile(stored.inputs.scene.path, 'utf8')), hidden);
        }),
);

test(
    'editor and agent field contracts match the checked-out MiniCAD source',
    {
        skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON,
    },
    async () => {
        const script = [
            'import json',
            'from ezdxf.lldxf.const import VALID_DXF_LINEWEIGHT_VALUES',
            'from app.cli.cad_recipe import CAD_FIELDS, CREATE',
            'from app.cli.contours import FILTER_KEYS',
            'from app.cli.solid_actions import _REQUIRED, _OPTIONAL',
            'from app.core.solid.shapes import PRIMITIVE_PARAMETER_KEYS',
            'from app.dxf.annotations.hatch_patterns import PATTERN_NAMES',
            'cad = {op: list(keys) for op, keys in CAD_FIELDS.items()}',
            'for op, keys in cad.items():',
            '  if op not in CREATE and op not in ("layer", "fillet", "chamfer", "trim"): keys.append("select")',
            '  if op not in ("layer", "delete", "table_edit", "hatch_edit", "requirements_edit", "text_edit"): keys.append("layer")',
            '  if op in ("move", "rotate", "scale", "mirror"): keys.append("copy")',
            'solids = {op: {"required": list(keys), "optional": list(_OPTIONAL.get(op, ()))} for op, keys in _REQUIRED.items()}',
            'for op, keys in solids.items():',
            '  if op not in ("measure", "undo", "redo", "create"): keys["required"].append("object")',
            'print(json.dumps({"cad": cad, "solids": solids, "primitives": PRIMITIVE_PARAMETER_KEYS, "filters": FILTER_KEYS,',
            '  "patterns": PATTERN_NAMES, "lineweights": sorted(VALID_DXF_LINEWEIGHT_VALUES)}, default=list))',
        ].join('\n');
        const { stdout } = await promisify(execFile)(process.env.CADCAM_MINICAD_PYTHON, ['-B', '-c', script], {
            cwd: process.env.CADCAM_MINICAD_SOURCE,
            encoding: 'utf8',
        });
        const native = JSON.parse(stdout);
        const schema = publicCatalog();
        const keys = (fields) => fields.map(({ key }) => key).sort();
        const operations = Object.fromEntries(schema.operations.map(({ op, fields }) => [op, keys(fields)]));
        assert.deepEqual(
            operations,
            Object.fromEntries(Object.entries(native.cad).map(([op, fields]) => [op, fields.sort()])),
        );
        assert.deepEqual(Object.keys(native.solids).sort(), schema.sceneActions.map(({ op }) => op).sort());
        for (const { op, fields } of schema.sceneActions) {
            assert.deepEqual(keys(fields.filter(({ required }) => required)), native.solids[op].required.sort(), op);
            assert.deepEqual(keys(fields.filter(({ required }) => !required)), native.solids[op].optional.sort(), op);
        }
        const primitives = Object.fromEntries(schema.primitives.map(({ id, fields }) => [id, keys(fields)]));
        assert.deepEqual(
            primitives,
            Object.fromEntries(Object.entries(native.primitives).map(([name, fields]) => [name, fields.sort()])),
        );
        assert.deepEqual(['handles', 'layers', 'types', ...keys(schema.contourFields)].sort(), native.filters.sort());
        assert.deepEqual(
            schema.operations
                .find(({ op }) => op === 'hatch')
                .fields.find(({ key }) => key === 'pattern')
                .choices.map(({ value }) => value),
            native.patterns,
        );
        assert.deepEqual(
            schema.operations.find(({ op }) => op === 'layer').fields.find(({ key }) => key === 'lineweight').values,
            native.lineweights,
        );
        const settings = resolveSettings(process.env.CADCAM_MINICAD_SOURCE, () => undefined, {});
        const { formats } = await catalog.list(settings, {});
        assert.deepEqual(
            formats.cadRecipe.actions,
            Object.fromEntries(schema.operations.map(({ op, fields }) => [op, fields])),
        );
        assert.deepEqual(
            formats.sceneRecipe.actions,
            Object.fromEntries(schema.sceneActions.map(({ op, fields }) => [op, fields])),
        );
    },
);

test('inline native CAD recipe goes through the restricted command runner and is replayable', async () => {
    const { parseInvocation } = require('../out/commands/commands');
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'cadcam-inline-'));
    const recipe = require('./fixtures/dimensioned-square.json');
    let recipePath;
    try {
        const settings = { ...resolveSettings(workspace, () => undefined, {}), allowedRoots: [workspace] };
        const request = parseInvocation({ recipe, outputs: { result: 'square.dxf' }, previewSteps: true });
        const result = await catalog.invoke('createDrawing', request, settings, async (_name, jobs, _dir, resolved) => {
            assert.equal(jobs.length, 2);
            assert.deepEqual(jobs[0].args.slice(0, 2), ['cad', 'validate']);
            assert.deepEqual(jobs[1].args.slice(0, 2), ['cad', 'apply']);
            recipePath = jobs[1].inputs[0];
            assert.ok(path.relative(workspace, recipePath).startsWith('cadcam-recipe-'));
            assert.deepEqual(JSON.parse(await readFile(recipePath, 'utf8')), recipe);
            assert.deepEqual(resolved.recipe, recipe);
            assert.equal(resolved.inputs.recipe, undefined);
            return { status: 'ok', steps: [], files: [] };
        });
        assert.equal(result.status, 'ok');
        await assert.rejects(stat(recipePath), { code: 'ENOENT' });
        assert.throws(() => parseInvocation({ recipe, inputs: { recipe: 'file.json' } }), /either inline recipe/);
        await assert.rejects(
            catalog.invoke('inspectDrawing', request, settings, () => {}),
            /Inline CAD recipes/,
        );
    } finally {
        await rm(workspace, { recursive: true, force: true });
    }
});
