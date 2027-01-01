const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const ts = require('typescript');
const { operations } = require('../out/workflow/adapters');
const { nativeCommand, listNativeCommands } = require('../out/commands/nativeCommands');
const { createCommands, parseInvocation } = require('../out/commands/commands');
const { commandText } = require('../out/commands/commandText');
const { resolveSettings } = require('../out/config/settings');
const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const { presets } = require('../presets/builtin.json');
const russianManifest = require('../package.nls.ru.json');
const bundle = require('../l10n/bundle.l10n.ru.json');

test('bearing housing recipe leaves only the finished solid visible', () => {
    const { validateEditorScene } = require('../out/recipeEditor/sceneTransform');
    const scene = require('../examples/bearing-housing.json');
    assert.deepEqual(validateEditorScene(scene), []);
    const visible = new Set(scene.objects.map((body) => body.name));
    for (const action of scene.actions) {
        if (action.op === 'visible' && !action.value) visible.delete(action.object);
    }
    assert.deepEqual([...visible], ['Housing']);
});

test('the start page CAM sample has six calculated operations with saved motions', () => {
    const { readCncProject } = require('../out/minicad/zip');
    const archive = readFileSync(path.join(__dirname, '../examples/fusion_sample.cnc'));
    const { operations } = JSON.parse(readCncProject(archive).cam.toString());
    assert.equal(operations.length, 6);
    for (const operation of operations) {
        assert.equal(operation.calculation_current, true);
        assert.ok(operation.result_cache.toolpath.motions.length > 0);
    }
});

test('offline plate examples pair the DXF with its sidecar and include calculated CAM paths', () => {
    const { readCncProject } = require('../out/minicad/zip');
    const example = (name) => readFileSync(path.join(__dirname, '../examples', name));
    const drawing = example('plate.dxf').toString();
    const sidecar = require('../examples/plate.cam.json');
    assert.equal(sidecar.units, 'mm');
    for (const id of [sidecar.drawing_id, sidecar.save_id]) {
        assert.ok(id && drawing.includes(id));
    }
    const recipe = require('../examples/cam-plate.json');
    const project = JSON.parse(readCncProject(example('plate.cnc')).cam.toString());
    assert.equal(project.operations.length, recipe.operations.length);
    for (const [index, operation] of project.operations.entries()) {
        assert.equal(operation.calculation_current, true);
        const motions = operation.result_cache.toolpath.motions;
        assert.ok(motions.some((motion) => motion.end?.[2] === recipe.operations[index].parameters.bottom));
    }
});

test('Command reference indexes all published commands and native IDs', () => {
    const readme = readFileSync(path.join(__dirname, '../docs/commands.md'), 'utf8');
    const manifest = require('../package.json');
    const labels = require('../package.nls.json');
    const tableCells = readme.split(/\r?\n/).map((line) => line.split('|').map((cell) => cell.trim()));
    const hasCell = (value) => tableCells.some((cells) => cells.includes(value));
    for (const { title } of manifest.contributes.commands) {
        const name = labels[title.slice(1, -1)] ?? title;
        assert.ok(hasCell(name), name);
    }
    for (const app of ['minicad', 'egp']) {
        for (const { id } of listNativeCommands(app).commands) assert.ok(hasCell('`' + id + '`'), id);
    }
});

test('additional native commands are contributed to the Command Palette with both locales', () => {
    const manifest = require('../package.json');
    const english = require('../package.nls.json');
    const guided = new Set(
        operations.flatMap((operation) => operation.steps.map((step) => `${step.app}.${step.command.join('.')}`)),
    );
    const additional = ['minicad', 'egp'].flatMap((app) =>
        listNativeCommands(app)
            .commands.map(({ id }) => id)
            .filter((id) => !guided.has(id)),
    );
    assert.equal(additional.length, 16);
    assert.equal(
        manifest.contributes.commands.filter(({ command }) => /^cadcam\.(minicad|egp)\./.test(command)).length,
        additional.length,
    );
    for (const id of additional) {
        const entry = manifest.contributes.commands.find(({ command }) => command === `cadcam.${id}`);
        assert.ok(entry, id);
        assert.equal(entry.category, '%command.category%');
        const key = entry.title.slice(1, -1);
        assert.match(english[key], /\S/, id);
        assert.match(russianManifest[key], /[А-Яа-яЁё]/, id);
    }
    assert.ok(!listNativeCommands('minicad').commands.some(({ id }) => id.startsWith('minicad.cam.library.')));
    assert.ok(!manifest.contributes.commands.some(({ command }) => command.startsWith('cadcam.minicad.cam.library.')));
});

test('every adapter and built-in preset uses catalogued native commands and flags', () => {
    const errors = [];
    for (const preset of [...operations, ...presets]) {
        for (const step of preset.steps) {
            const id = `${step.app}.${step.command.join('.')}`;
            const command = nativeCommand(id);
            if (!command) {
                errors.push(`${preset.id}: missing native command ${id}`);
                continue;
            }
            const flags = new Set(command.arguments.flatMap((argument) => argument.flags ?? []));
            for (const token of (step.args ?? []).flatMap((arg) => (typeof arg === 'string' ? [arg] : arg.values))) {
                const flag = token.split('=', 1)[0];
                if ((flag === '-o' || /^--[\w-]+$/.test(flag)) && !flags.has(flag)) {
                    errors.push(`${preset.id}: ${id} has no ${flag}`);
                }
            }
        }
    }
    assert.deepEqual(errors, []);
});

test('Russian localization covers command and preset labels and preserves translated characters', () => {
    assert.equal(russianManifest['extension.displayName'], 'Инструменты CAD/CAM');
    assert.equal(bundle['Saved {0}.'], 'Сохранён результат {0}.');
    for (const [key, value] of Object.entries({ ...russianManifest, ...bundle })) {
        assert.doesNotMatch(value, /\?{2,}|\uFFFD/, key);
    }

    const missing = new Set();
    const check = (label) => {
        if (label && !Object.hasOwn(bundle, label)) {
            missing.add(label);
        }
    };
    const sourceDirectory = path.join(__dirname, '../src');
    for (const filename of readdirSync(sourceDirectory).filter((file) => file.endsWith('.ts'))) {
        const source = ts.createSourceFile(
            filename,
            readFileSync(path.join(sourceDirectory, filename), 'utf8'),
            ts.ScriptTarget.Latest,
            true,
        );
        function visit(node) {
            if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't') {
                const [argument] = node.arguments;
                if (argument && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))) {
                    check(argument.text);
                }
            }
            ts.forEachChild(node, visit);
        }
        visit(source);
    }
    for (const preset of [...operations, ...presets]) {
        for (const fields of [preset.inputs, preset.outputs, preset.parameters]) {
            for (const field of Object.values(fields ?? {})) {
                check(field.label);
            }
        }
    }
    for (const preset of presets) {
        check(preset.name);
        check(preset.description);
    }
    assert.deepEqual([...missing], []);
});

test('filtered catalog keeps the legacy catalog and native expansion available', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam-catalog-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const settings = resolveSettings(root, () => undefined, {});
    const commands = createCommands(path.join(__dirname, '../presets/builtin.json'), commandText);
    const legacy = await commands.list(settings, {});
    assert.deepEqual(Object.keys(legacy), [
        'usage',
        'examples',
        'formats',
        'limits',
        'commands',
        'engineeringResources',
        'nativeCommands',
        'presets',
    ]);
    assert.deepEqual(await commands.list(settings, { app: 'minicad' }), listNativeCommands('minicad'));
    assert.deepEqual(
        await commands.list(settings, { app: 'minicad', subcommand: ['cam', 'postprocess'] }),
        listNativeCommands('minicad', ['cam', 'postprocess']),
    );
    const search = await commands.list(settings, { query: 'postprocess' });
    assert.deepEqual(
        search.commands.map(({ id }) => id),
        ['postprocess', 'minicad.cam.postprocess'],
    );
    assert.ok(search.commands.every((command) => !('parameters' in command) && !('arguments' in command)));
    assert.deepEqual(await commands.list(settings, { query: 'no-such-operation' }), { commands: [] });
    assert.deepEqual(
        (await commands.list(settings, { query: 'readReport' })).commands.map(({ id }) => id),
        ['readReport'],
    );
    assert.ok(legacy.commands.some(({ id }) => id === 'readReport'));
    assert.deepEqual(await commands.list(settings, { commandIds: ['readReport'] }), {
        commands: [legacy.commands.find(({ id }) => id === 'readReport')],
    });
    const selected = await commands.list(settings, {
        commandIds: ['generateCamOperations', 'postprocess', 'minicad.inspect', 'postprocess'],
        recipeFormat: 'camRecipe',
    });
    assert.deepEqual(selected.commands, [
        legacy.commands.find(({ id }) => id === 'generateCamOperations'),
        legacy.commands.find(({ id }) => id === 'postprocess'),
        nativeCommand('minicad.inspect'),
    ]);
    assert.deepEqual(selected.formats, { camRecipe: legacy.formats.camRecipe });
    assert.deepEqual(await commands.list(settings, { recipeFormat: 'sceneRecipe' }), {
        formats: { sceneRecipe: legacy.formats.sceneRecipe },
    });
    for (const request of [
        { query: '' },
        { query: 123 },
        { query: ' '.repeat(8) },
        { query: 'x'.repeat(257) },
        { commandIds: Array(17).fill('postprocess') },
        { workflow: 'drawing-cam', commandIds: ['postprocess'] },
        { subcommand: 'cam', recipeFormat: 'camRecipe' },
        { commandIds: [] },
        { commandIds: ['postprocess'], query: 'cam' },
        { workflow: 'unknown' },
        { workflow: 'drawing-cam', recipeFormat: 'camRecipe' },
        { recipeFormat: '__proto__' },
        { app: 'minicad', query: 'cam' },
    ]) {
        await assert.rejects(commands.list(settings, request), /Invalid catalog filter/);
    }
    await assert.rejects(commands.list(settings, { commandIds: ['unknown'] }), /Unknown CAD\/CAM command/);
    const workflow = await commands.list(settings, { workflow: 'drawing-cam' });
    assert.deepEqual(
        workflow.commands.map(({ id }) => id),
        ['minicad.inspect', 'generateCamOperations', 'postprocess'],
    );
    assert.deepEqual(Object.keys(workflow.formats), ['camRecipe']);
    assert.equal(workflow.requests[0].options.geometry, true);
    assert.equal(workflow.requests[0].options.json, true);
    assert.equal(workflow.requests[2].parameters.postprocessor, 'fanuc');
    assert.equal(workflow.verification.request.preset, 'minicad-to-simulation');
    assert.equal(workflow.verification.request.inputs.project, 'part.cnc');
    assert.equal(workflow.guide.tool, 'cadcam_agent_guide');
    assert.match(workflow.guide.defaults.postprocessor, /fanuc by default/);
    assert.ok(workflow.guide.featureMap.types.includes('hole'));
    assert.deepEqual(workflow.guide.mcpResources, ['cadcam://guide', 'cadcam://instructions', 'cadcam://examples']);
    assert.ok(Buffer.byteLength(JSON.stringify(workflow)) < Buffer.byteLength(JSON.stringify(legacy)) / 5);
    assert.deepEqual(await commands.list(settings, {}), legacy);
});

test('LM tool metadata exposes workflow discovery and template routing in both locales', () => {
    const manifest = require('../package.json');
    const english = require('../package.nls.json');
    const tools = manifest.contributes.languageModelTools;
    assert.deepEqual(
        tools.map(({ name }) => name),
        [
            'cadcam_create_drawing',
            'cadcam_create_3d_model',
            'cadcam_inspect_pdf',
            'cadcam_convert_pdf_to_dxf',
            'cadcam_list_commands',
            'cadcam_analyze_editor',
            'cadcam_run_command',
            'cadcam_generate_cam',
            'cadcam_postprocess',
            'cadcam_list_templates',
            'cadcam_get_template',
            'cadcam_expand_template',
            'cadcam_machining_rules',
            'cadcam_select_tool',
            'cadcam_use_library_tool',
            'cadcam_list_materials',
            'cadcam_get_cutting_profiles',
            'cadcam_list_library_tools',
            'cadcam_plan_operations',
            'cadcam_validate_cam',
            'cadcam_verify_program',
            'cadcam_inspect_model',
            'cadcam_agent_guide',
        ],
    );
    for (const tool of tools) {
        assert.ok(manifest.activationEvents.includes('onLanguageModelTool:' + tool.name));
        assert.equal(tool.when, 'isWorkspaceTrusted');
        assert.equal(tool.canBeReferencedInPrompt, true);
        const key = tool.modelDescription.slice(1, -1);
        assert.ok(english[key]);
        assert.ok(russianManifest[key]);
    }
    const list = tools.find(({ name }) => name === 'cadcam_list_commands');
    for (const field of ['workflow', 'query', 'commandIds', 'recipeFormat']) {
        const key = list.inputSchema.properties[field].description.slice(1, -1);
        assert.ok(english[key] && russianManifest[key]);
    }
    assert.deepEqual(list.inputSchema.properties.workflow.enum, ['drawing-cam']);
    for (const locale of [english, russianManifest]) {
        assert.match(locale['tool.guide.model'], /cadcam:\/\/guide/);
        assert.match(locale['tool.guide.model'], /fanuc/);
        assert.match(locale['tool.guide.model'], /maxRpm/);
        assert.match(locale['tool.list.model'], /drawing-cam/);
        assert.match(locale['tool.list.model'], /cadcam_list_templates/);
        assert.match(locale['tool.list.model'], /readReport/);
        assert.match(locale['tool.run.model'], /contour_details/);
        assert.match(locale['tool.run.model'], /readReport/);
        assert.match(locale['tool.templates.list.model'], /drawing-cam/);
    }
    const guide = tools.find(({ name }) => name === 'cadcam_agent_guide');
    assert.equal(guide.inputSchema.properties.format.enum.join(','), 'json,markdown');
});

test('agent guide exposes the universal defaults, XY feature map and examples', () => {
    const { agentGuide, guideMarkdown } = require('../out/technology/agentGuide');
    assert.match(agentGuide.defaults.stock.rule, /bounding box/);
    assert.match(agentGuide.defaults.stock.rule, /no machining allowance/);
    assert.match(agentGuide.defaults.tools.rule, /choose them yourself/);
    assert.match(agentGuide.defaults.cuttingData.rule, /omit maxRpm and maxFeedMmMin/);
    assert.match(agentGuide.defaults.confirmation.rule, /Do not ask the user to confirm/);
    assert.equal(agentGuide.defaults.postprocessor.fallback, 'fanuc');
    const posts = Object.fromEntries(
        agentGuide.defaults.postprocessor.mappings.map(({ postprocessor, extension }) => [postprocessor, extension]),
    );
    assert.deepEqual(posts, { fanuc: '.nc', itnc530: '.h', sin840d: '.mpf', amada_laser: '.nc' });
    for (const type of ['hole', 'pocket', 'slot', 'step', 'face']) assert.ok(agentGuide.featureMap.recognize[type]);
    assert.match(agentGuide.featureMap.xyView, /TOP DXF/);
    assert.ok(agentGuide.examples.length >= 3);
    assert.match(guideMarkdown(), /XY feature map/);
    assert.match(guideMarkdown(), /cadcam_postprocess/);
});

test('LM tools are contributed individually without the proposed tool set API', () => {
    const manifest = require('../package.json');
    const tools = manifest.contributes.languageModelTools;
    // languageModelToolSets requires the contribLanguageModelToolSets proposed API,
    // which normal VS Code does not enable for third-party extensions. Contributing
    // it hides the extension tools from the Tools picker in regular installations.
    assert.equal(manifest.contributes.languageModelToolSets, undefined);
    const references = new Set(tools.map(({ toolReferenceName }) => toolReferenceName));
    assert.equal(references.size, tools.length);
    assert.ok(tools.every(({ toolReferenceName }) => /^cadcam[A-Z]/.test(toolReferenceName)));
});

test('drawing schema exposes every field accepted by the live Drawing Editor', () => {
    const manifest = require('../package.json');
    const actions = manifest.contributes.languageModelTools.find(({ name }) => name === 'cadcam_create_drawing')
        .inputSchema.properties.actions.items.properties;
    for (const field of [
        'start',
        'end',
        'center',
        'radius',
        'start_angle',
        'sweep',
        'vertices',
        'closed',
        'points',
        'kind',
        'location',
        'select',
        'point',
        'pattern',
        'scale',
        'angle',
        'solid',
        'symbol',
        'fit',
        'tolerance',
        'height',
        'arrow_size',
        'placement',
        'layer',
        'name',
        'visible',
        'locked',
        'show_fit',
        'source_index',
        'color',
    ])
        assert.ok(actions[field], field);
});

test('LM preview flags are boolean and exposed in both locales', () => {
    const { parseInvocation } = require('../out/commands/commands');
    const tool = require('../package.json').contributes.languageModelTools.find(
        ({ name }) => name === 'cadcam_run_command',
    );
    for (const key of ['openPreview', 'previewSteps']) {
        const field = tool.inputSchema.properties[key];
        assert.equal(field.type, 'boolean');
        assert.ok(require('../package.nls.json')[field.description.slice(1, -1)]);
        assert.ok(russianManifest[field.description.slice(1, -1)]);
        assert.throws(() => parseInvocation({ [key]: 'true' }), /boolean/);
        assert.equal(parseInvocation({ [key]: false })[key], false);
    }
});

test('inline CAD recipes normalize 2D polyline vertices before validation', () => {
    const request = parseInvocation({
        recipe: {
            version: 1,
            actions: [
                {
                    op: 'lwpolyline',
                    vertices: [
                        [0, 0],
                        [10, 0],
                        [10, 10],
                    ],
                    closed: false,
                },
            ],
        },
    });
    assert.deepEqual(request.recipe.actions[0].vertices, [
        [0, 0, 0],
        [10, 0, 0],
        [10, 10, 0],
    ]);
});

test('recipe playback preserves order and does not mutate the source recipe', () => {
    const { recipeFrames } = require('../out/recipeEditor/recipeFrames');
    const scene = {
        version: 1,
        objects: [{ name: 'box' }, { name: 'tool' }],
        actions: [{ op: 'boolean' }, { op: 'fillet' }],
    };
    const original = JSON.stringify(scene);
    const frames = [...recipeFrames(scene, true)];
    assert.deepEqual(
        frames.map(({ value }) => [value.objects.length, value.actions.length]),
        [
            [1, 0],
            [2, 0],
            [2, 1],
            [2, 2],
        ],
    );
    assert.deepEqual(frames.at(-1).value, scene);
    assert.equal(JSON.stringify(scene), original);
    const drawing = { version: 1, actions: [{ op: 'rectangle' }, { op: 'circle' }] };
    assert.deepEqual(
        [...recipeFrames(drawing, false)].map(({ value }) => value.actions.length),
        [1, 2],
    );
    assert.deepEqual([...recipeFrames({ version: 2 }, true)], []);
});

test('model schemas close operation keys without losing catalog fields or editor-specific actions', () => {
    const { operations, sceneActions, primitives } = require('../out/catalog/opCatalog').publicCatalog();
    const tools = Object.fromEntries(
        require('../package.json').contributes.languageModelTools.map((t) => [t.name, t.inputSchema.properties]),
    );
    function check(items, specs, extra, ops) {
        assert.deepEqual(items.additionalProperties, { not: {} });
        const keys = new Set([...extra, ...specs.flatMap((s) => s.fields.map((f) => f.key))]);
        assert.deepEqual(new Set(Object.keys(items.properties)), keys);
        if (ops) assert.deepEqual(new Set(items.properties.op.enum), new Set(ops));
    }
    const drawing = tools.cadcam_create_drawing.actions.items;
    const live = ['line', 'centerline', 'circle', 'arc', 'rectangle', 'lwpolyline', 'layer', 'hatch', 'dimension'];
    check(
        drawing,
        operations.filter((x) => live.includes(x.op)),
        ['op'],
        live,
    );
    assert.match(drawing.properties.fit.description, /GOST 25346-2013/);
    check(
        tools.cadcam_run_command.recipe.properties.actions.items,
        operations,
        ['op'],
        operations.map((x) => x.op),
    );
    const scene = tools.cadcam_create_3d_model.scene.properties;
    check(scene.objects.items, primitives, [
        'name',
        'primitive',
        'source',
        'assembly',
        'boolean',
        'base',
        'tool',
        'transform',
    ]);
    check(
        scene.actions.items,
        sceneActions,
        ['op', 'selection', 'transform', 'pivot'],
        [...sceneActions.map((x) => x.op), 'group_transform'],
    );
});
