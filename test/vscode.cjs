const assert = require('node:assert/strict');
const { access, mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');

exports.run = async function () {
    const extension = vscode.extensions.getExtension('MaestroFusion360.cadcam-vscode');
    assert.ok(extension);
    await extension.activate();
    const tested = new Set();
    async function command(id, request) {
        tested.add('cadcam.' + id);
        const result = await vscode.commands.executeCommand('cadcam.' + id, request);
        assert.equal(result?.status, 'ok', result?.error);
        return result;
    }

    const folder = vscode.workspace.workspaceFolders[0].uri;
    const root = folder.fsPath;
    const applicationSettings = Object.entries(extension.packageJSON.contributes.configuration.properties).filter(
        ([key]) => /^cadcam\.(minicad|egp)\./.test(key),
    );
    assert.deepEqual(applicationSettings.map(([key]) => key).sort(), [
        'cadcam.egp.cliPath',
        'cadcam.egp.guiPath',
        'cadcam.minicad.cliPath',
        'cadcam.minicad.guiPath',
    ]);
    assert.ok(applicationSettings.every(([, schema]) => schema.type === 'string'));
    const config = vscode.workspace.getConfiguration('cadcam', folder);
    const target = vscode.ConfigurationTarget.Workspace;
    const script = path.join(root, 'cli with spaces.cjs');
    await writeFile(
        script,
        String.raw`
const fs = require('node:fs');
const path = require('node:path');
const [app, ...args] = process.argv.slice(2);
const output = args.indexOf('-o');
if (app === 'minicad-gui') {
    fs.writeFileSync('minicad-gui.json', JSON.stringify(args));
    process.exit();
}
let report = { app, args, cwd: process.cwd() };
if (output >= 0) {
    const destination = args[output + 1];
    if (args[0] === 'batch' || args[0] === 'batch-export') {
        fs.mkdirSync(destination);
        fs.writeFileSync(path.join(destination, 'batch.json'), JSON.stringify(report));
    } else {
        fs.writeFileSync(destination, JSON.stringify(report));
    }
    if (args[0] === 'cam' && args[1] === 'postprocess') {
        report.source = args[2];
        report.files = [destination];
    }
}
if (args[0] === 'cam' && args[1] === 'list') {
    Object.assign(report, {
        setup: { machine: 'milling', lcs: 'wcs', wcs: 'G54', stock: [0, 1, 0, 1, -1, 0] },
        operations: [{ lcs: 'wcs', parameters: { tool: 1 } }],
        tools: [{ number: 1, type: 'mill_flat' }],
    });
}
process.stdout.write(JSON.stringify(report));
`,
    );
    const launcher = (app) => ({ path: process.env.CADCAM_TEST_NODE, args: [script, app] });
    for (const app of ['minicad', 'egp']) {
        for (const kind of ['cliPath', 'guiPath']) {
            const setting = app + '.' + kind;
            await config.update(setting, '', target);
            await command('configureApplications', { setting, path: process.env.CADCAM_TEST_NODE });
            assert.equal(
                vscode.workspace.getConfiguration('cadcam', folder).get(setting),
                process.env.CADCAM_TEST_NODE,
            );
        }
        const raw = await command(app === 'minicad' ? 'runMiniCadCommand' : 'runEgpCommand', { args: ['--version'] });
        assert.match(raw.steps[0].stdout, /^v\d+/);
        await config.update(app + '.cliPath', launcher(app), target);
        await config.update(app + '.guiPath', launcher(app + '-gui'), target);
    }
    await config.update('presetsPath', 'custom/my-presets.json', target);

    const drawing = path.join(root, 'input.dxf');
    const recipe = path.join(root, 'recipe.json');
    const scene = path.join(root, 'scene.json');
    const sourceFolder = path.join(root, 'inputs');
    const program = path.join(sourceFolder, 'program.nc');
    await mkdir(sourceFolder);
    for (const file of [drawing, recipe, scene, program]) {
        await writeFile(file, 'input retained');
    }
    const source = drawing;
    const cases = [
        ['inspectDrawing', 'minicad', ['inspect', source, '--json'], { source }, 'drawing-report.json'],
        ['createDrawing', 'minicad', ['cad', 'apply', '--new', '--recipe', recipe], { recipe }, 'drawing.dxf'],
        [
            'applyCadRecipe',
            'minicad',
            ['cad', 'apply', source, '--recipe', recipe],
            { source, recipe },
            'selected/applied.dxf',
        ],
        [
            'generateDimensions',
            'minicad',
            ['dimension', source, '--dimension-mode', 'table'],
            { source },
            'dimensioned.dxf',
            { dimensionMode: 'table' },
        ],
        [
            'renderDrawing',
            'minicad',
            ['render', source, '--sheet', 'Sheet A'],
            { source },
            'drawing.svg',
            { sheet: 'Sheet A' },
        ],
        ['create3DModel', 'minicad', ['3d', 'apply', scene, '--all'], { scene }, 'model.step'],
        [
            'inspect3DModel',
            'minicad',
            ['3d', 'stats', scene, '--object', 'Body A'],
            { scene },
            'scene-report.json',
            { object: 'Body A' },
        ],
        [
            'export3DModel',
            'minicad',
            ['3d', 'apply', scene, '--object', 'Body A'],
            { scene },
            'model.stl',
            { object: 'Body A' },
        ],
        [
            'transfer3DToCam',
            'minicad',
            ['3d', 'to-cam', scene, '--drawing', drawing],
            { scene, drawing },
            'reference.cnc',
        ],
        [
            'generateCamOperations',
            'minicad',
            ['cam', 'generate', source, '--recipe', recipe],
            { source, recipe },
            'cam.cnc',
        ],
        ['regenerateToolpath', 'minicad', ['cam', 'regenerate', source], { source }, 'regenerated.cnc'],
        ['calculateStockRemoval', 'minicad', ['cam', 'stock-removal', source], { source }, 'stock-removal.json'],
        [
            'postprocess',
            'minicad',
            ['cam', 'postprocess', source, '--postprocessor', 'fanuc'],
            { source },
            'program.nc',
            { postprocessor: 'fanuc' },
        ],
        [
            'analyzeGCode',
            'egp',
            ['analyze', program, '--lang', 'fanuc_mill'],
            { source: program },
            'analysis.json',
            { language: 'fanuc_mill' },
        ],
        [
            'exportNc',
            'egp',
            ['export', program, '--format', 'nc', '--mode', 'full'],
            { source: program },
            'export.nc',
            { mode: 'full' },
        ],
        ['exportDxf', 'egp', ['export', program, '--format', 'dxf'], { source: program }, 'toolpath.dxf'],
        ['batchAnalysis', 'egp', ['batch', sourceFolder], { source: sourceFolder }, 'analysis-results'],
        [
            'batchExport',
            'egp',
            ['batch-export', sourceFolder, '--format', 'dxf'],
            { source: sourceFolder },
            'export-results',
            { format: 'dxf' },
        ],
    ];
    for (const [id, app, expected, inputs, filename, parameters] of cases) {
        const outputs = ['applyCadRecipe', 'generateDimensions', 'export3DModel'].includes(id)
            ? { result: filename }
            : undefined;
        const result = await command(id, { inputs, outputs, parameters });
        assert.equal(result.files[0], path.join(root, filename), id);
        assert.equal(result.steps[0].report.app, app, id);
        assert.deepEqual(result.steps[0].args.slice(0, expected.length), expected, id);
        if (!id.startsWith('batch')) {
            assert.ok((await readFile(result.files[0], 'utf8')).length, id);
        }
    }

    const opened = await command('openResult', path.join(root, 'drawing-report.json'));
    assert.deepEqual(opened.files, [vscode.window.activeTextEditor.document.uri.fsPath]);
    await command('openResult', path.join(root, 'drawing.dxf'));
    for (let attempt = 0; attempt < 50; attempt++) {
        if (
            await access(path.join(root, 'minicad-gui.json')).then(
                () => true,
                () => false,
            )
        ) {
            break;
        }
        await delay(40);
    }
    assert.deepEqual(JSON.parse(await readFile(path.join(root, 'minicad-gui.json'), 'utf8')), [
        path.join(root, 'drawing.dxf'),
    ]);

    const simulation = await command('simulateNc', {
        inputs: { source: program },
        parameters: { language: 'fanuc_turn' },
    });
    assert.equal(simulation.steps[0].report.app, 'egp-gui');
    assert.deepEqual(simulation.steps[0].args, ['--simulate', program, '--lang', 'fanuc_turn']);
    assert.equal(simulation.steps[0].simulation.status, 'submitted');
    const automatic = await command('simulateNc', { inputs: { source: program } });
    assert.equal(automatic.steps[0].report.app, 'egp');

    await mkdir(path.join(root, 'custom'));
    await writeFile(
        path.join(root, 'custom/my-presets.json'),
        JSON.stringify({
            version: 1,
            presets: [
                {
                    id: 'local-custom',
                    name: 'Local custom',
                    cwd: '${workspaceFolder}/custom',
                    steps: [
                        { app: 'minicad', command: ['inspect'] },
                        { app: 'egp', command: ['analyze'] },
                    ],
                },
            ],
        }),
    );
    const custom = await command('runPreset', { preset: 'local-custom' });
    assert.deepEqual(
        custom.steps.map((step) => step.report.app),
        ['minicad', 'egp'],
    );
    assert.equal(custom.steps[1].report.cwd, path.join(root, 'custom'));

    async function tool(name, input) {
        const result = await vscode.lm.invokeTool(name, { input, toolInvocationToken: undefined });
        return JSON.parse(result.content[0].value);
    }
    const catalog = await tool('cadcam_list_commands', {});
    assert.equal(catalog.commands.length, cases.length + 4);
    assert.ok(catalog.presets.some((preset) => preset.id === 'local-custom'));
    if (process.env.CADCAM_TEST_LOCALE === 'ru') {
        assert.equal(vscode.env.language, 'ru');
        assert.equal(extension.packageJSON.displayName, 'Инструменты CAD/CAM');
        assert.equal(vscode.l10n.bundle['Saved {0}.'], 'Сохранён результат {0}.');
        assert.equal(catalog.commands.find(({ id }) => id === 'inspectDrawing').name, 'Проверить чертёж');
        assert.equal(
            catalog.commands.find(({ id }) => id === 'inspectDrawing').inputs.source.label,
            'Чертёж или проект',
        );
        const title = extension.packageJSON.contributes.commands[0].title;
        assert.equal(typeof title === 'string' ? title : title.value, 'Проверить чертёж');
    }
    for (const preset of catalog.presets.filter(({ id }) => id !== 'local-custom')) {
        const inputs = Object.fromEntries(
            Object.keys(preset.inputs).map((key) => [key, { recipe, scene, drawing, program, project: drawing }[key]]),
        );
        const destination = path.join(root, 'chosen folder', preset.id);
        const result = await tool('cadcam_run_command', {
            command: 'cadcam.runPreset',
            preset: preset.id,
            inputs,
            outputDirectory: destination,
        });
        assert.equal(result.status, 'ok', result.error);
        assert.equal(result.runDirectory, destination);
        assert.ok(result.files.length && result.files.every((file) => path.dirname(file) === destination));
    }
    const bad = await tool('cadcam_run_command', { command: 'inspectDrawing', inputs: { typo: drawing } });
    assert.equal(bad.status, 'error');
    assert.equal(bad.steps.length, 0);
    await assert.rejects(access(path.join(root, '.cadcam')));
    assert.equal(await readFile(drawing, 'utf8'), 'input retained');
    assert.deepEqual(
        [...tested].sort(),
        extension.packageJSON.contributes.commands.map(({ command }) => command).sort(),
    );
    console.log(`CAD/CAM extension host passed all ${tested.size} commands and both agent tools.`);
};
