const { importPreviewModule } = require('./previewModules.cjs');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { constants, access, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { execute, planJob, preparePreset, rawJob } = require('../out/workflow/workflow');
const { createCommands } = require('../out/commands/commands');
const { commandText } = require('../out/commands/commandText');
const { loadPresets, parsePresets } = require('../out/recipes/presets');
const { previewTrace } = require('../out/preview/trace/previewTrace');
const { listEgpKinematics } = require('../out/egp/egp');
const { convertPdfToDxf, inspectPdf } = require('../out/preview/pdf/pdfInspection');
const { drawingPdf } = require('./pdfFixture.cjs');
const { runProcess } = require('../out/runtime/processRunner');

const project = path.resolve(__dirname, '..');
const fixtures = path.join(project, 'examples');
const builtinPath = path.join(project, 'presets/builtin.json');

async function workspace(t) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam test '));
    // Windows may retain the GUI's working directory briefly after its completion marker.
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const fake = path.join(root, 'cli.cjs');
    await writeFile(
        fake,
        [
            'const fs = require("node:fs");',
            'const [action, ...args] = process.argv.slice(2);',
            'if (action === "fail") { process.stderr.write("specific CLI error"); process.exit(2); }',
            'if (action === "wait") { console.log("ready"); setInterval(() => {}, 1000); }',
            'if (action === "inspect" && args.includes("--geometry")) {',
            '    console.log(JSON.stringify({ contour_details: [{ handles: ["71"], closed: true, layer: "0", bbox: [0, 0, 20, 10] }] }));',
            '    process.exit(0);',
            '}',
            'const output = args.indexOf("-o");',
            'if (output !== -1) { fs.writeFileSync(args[output + 1], JSON.stringify(args)); }',
            'if (action === "trace") { console.log("{trace summary} Output saved."); process.exit(0); }',
            'if (action === "cam" && args[0] === "postprocess") {',
            '    if (args.includes("--json")) console.log(JSON.stringify({ source: args.includes("--") ? args.at(-1) : args[1], files: [args[output + 1]] }));',
            '    process.exit(0);',
            '}',
            'if (action === "cam" && args[0] === "list") {',
            '    const project = fs.readFileSync(args.at(-1), "utf8");',
            '    if (project === "turning") {',
            '        const insert = {number: 1, shape: "diamond_80", application: "od", orientation: 3, nose_radius: 0.4, insert_length: 12, groove_width: 3, drill_diameter: 10};',
            '        console.log(JSON.stringify({ setup: {machine: "turning", lcs: "wcs", wcs: "G54", stock: [-25,25,-25,25,-70,0], turning_stock: [50,6,70,0]}, operations: [{kind:"turn_rough",lcs:"wcs",parameters:{insert}}], tools: [], turning_tool_table: [{number:1,name:"OD insert",insert}] })); process.exit(0);',
            '    }',
            '    const postprocessor = ["sin840d", "itnc530"].includes(project) ? project : "fanuc";',
            '    const milling_cylinder = project === "cylinder" ? [0.5, 0.5, 1, -1, 0] : null;',
            '    console.log(JSON.stringify({ setup: { machine: "milling", lcs: "wcs", wcs: "G54", stock: [0, 1, 0, 1, -1, 0],',
            '        postprocessor, milling_cylinder },',
            '        operations: [{ lcs: "wcs", parameters: { tool: 1 } }], tools: [{ number: 1, type: "mill_flat" }] }));',
            '    process.exit(0);',
            '}',
            'if (action === "simulate" && args.includes("--verify")) {',
            '    const hash = (name) => require("node:crypto").createHash("sha256").update(fs.readFileSync(name)).digest("hex");',
            '    const manifest = args[args.indexOf("--bundle") + 1];',
            '    const dialect = JSON.parse(fs.readFileSync(manifest)).dialect;',
            '    const detected = args[0].includes("collision.nc"); const incomplete = args[0].includes("incomplete.nc");',
            '    const report = {kind:"egp.simulation.verification",version:1,dialect,programSha256:args[0].includes("stale.nc")?"0".repeat(64):hash(args[0]),manifestSha256:hash(manifest),completion:incomplete?"incomplete":"complete",verdict:detected?"failed":incomplete?"inconclusive":"passed",analysis:{ok:true,complete:true,programEnd:"M30",motionCount:2,diagnostics:[],review:args[0].includes("review-error.nc")?[{severity:"error"}]:[]},collisions:{scope:"rapid_tool_stock",status:incomplete?"not_checked":detected?"detected":"clear"},stock:incomplete?{status:"not_checked"}:{status:"computed",model:dialect==="fanuc_turn"?"axisymmetric_turning":"gpu_milling_heightfield",motionsProcessed:2,initialVolumeMm3:20,remainingVolumeMm3:10},issues:incomplete?["GPU unavailable"]:[],limitations:["Modeled stock only"]};',
            '    if (output !== -1) fs.writeFileSync(args[output+1], JSON.stringify(report)); console.log(JSON.stringify(report)); process.exit(detected||incomplete?2:0);',
            '}',
            'if (action === "simulate" && args[0] === "reject") { process.stderr.write("bad manifest"); process.exit(2); }',
            'if (action === "simulate" && args[0] === "wait") { console.log("ready"); setInterval(() => {}, 1000); }',
            'if (action !== "wait") { console.log(JSON.stringify({ args })); }',
        ].join('\n'),
    );
    const launcher = { path: process.execPath, args: [fake] };
    const settings = {
        workspaceFolder: root,
        workingDirectory: root,
        outputDirectory: path.join(root, 'out'),
        presetsPath: '',
        launchers: { minicad: launcher, egp: launcher },
        gui: {},
    };
    return { root, settings };
}

const context = (controller = new AbortController()) => ({
    signal: controller.signal,
    log() {},
});

test('overwrite fails when the CLI leaves an existing DXF untouched', async (t) => {
    const { root, settings } = await workspace(t);
    const output = path.join(root, 'part.dxf');
    await writeFile(output, 'previous output');
    const job = rawJob('minicad', ['cad', 'apply', '--overwrite', '--output=part.dxf', '--', 'source.dxf'], settings);

    const result = await execute([job], settings, context());

    assert.equal(result.steps[0].exitCode, 0);
    assert.equal(result.status, 'error');
    assert.match(result.error, /part\.dxf/);
    assert.deepEqual(result.files, []);
    assert.equal(await readFile(output, 'utf8'), 'previous output');
});

test('agent PDF inspection extracts native text and recovers CAD vectors by page', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam-pdf-test-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const file = path.join(root, 'drawing.pdf');
    await writeFile(file, drawingPdf());
    const signal = new AbortController().signal;
    const first = await inspectPdf(project, file, 1, signal);
    assert.equal(first.pageCount, 2);
    assert.match(first.text, /Bracket drawing/);
    assert.deepEqual(first.paperSizeMm, [105.833, 105.833]);
    assert.ok(first.positionedText.some(({ text }) => text === '40'));
    assert.ok(first.dimensionCandidates.some(({ kind, printedLabel }) => kind === 'linear' && printedLabel === '40'));
    assert.ok(first.vectorPaths >= 4);
    assert.ok(
        first.recoveredCurves.some(({ kind, radiusMm }) => kind === 'circle' && Math.abs(radiusMm - 7.056) < 0.02),
    );
    const second = await inspectPdf(project, file, 2, signal);
    assert.equal(second.text, 'Notes on page two');
    assert.equal(second.vectorPaths, 0);
    assert.deepEqual(await inspectPdf(project, file, 3, signal), { pageCount: 2 });
    const output = path.join(root, 'drawing.dxf');
    const converted = await convertPdfToDxf(project, file, output, 1, 2, signal);
    assert.equal(converted.geometry.circle, 1);
    assert.equal(converted.textEntities, 2);
    for (const layer of ['PDF_GEOMETRY', 'PDF_TEXT', 'PDF_DIMENSIONS', 'PDF_SYMBOLS']) {
        assert.ok(converted.layerCounts[layer] > 0, `Expected exported entities in ${layer}`);
    }
    const dxf = await readFile(output, 'utf8');
    assert.match(dxf, /\nCIRCLE\r?\n/);
    assert.match(dxf, /\n14\.11\d*\r?\n/);
    assert.match(dxf, /Bracket drawing/);
    const textMetrics = /\n40\r?\n([\d.]+)\r?\n1\r?\n40\r?\n50\r?\n0\r?\n41\r?\n([\d.]+)/.exec(dxf);
    assert.ok(textMetrics, 'Expected DXF height and width factor for the dimension label');
    assert.ok(
        Number(textMetrics[1]) < (8 * 25.4 * converted.scale) / 72,
        'DXF text height must use capital-height units',
    );
    assert.ok(Number(textMetrics[2]) > 0 && Number(textMetrics[2]) !== 1, 'Expected fitted PDF run width');
    if (process.env.CADCAM_MINICAD_LAUNCHER) {
        const launcher = JSON.parse(process.env.CADCAM_MINICAD_LAUNCHER);
        const opened = await runProcess(launcher, ['inspect', output, '--json'], root, context());
        assert.equal(opened.exitCode, 0, opened.stdout || opened.stderr);
        assert.equal(opened.report.insunits, 4);
        assert.equal(opened.report.types.CIRCLE, 1);
        assert.deepEqual(opened.report.audit, []);
        const layers = Object.fromEntries(opened.report.layers.map(({ name, types }) => [name, types]));
        assert.equal(layers.PDF_GEOMETRY.CIRCLE, 1);
        assert.equal(layers.PDF_TEXT.TEXT, 1);
        assert.equal(layers.PDF_DIMENSIONS.TEXT, 1);
        assert.equal(layers.PDF_SYMBOLS.LWPOLYLINE, 2);
    }
    await writeFile(output, 'old DXF');
    await convertPdfToDxf(project, file, output, 1, 2, signal);
    assert.equal(await readFile(output, 'utf8'), dxf);
    await assert.rejects(
        () => convertPdfToDxf(project, file, path.join(root, 'empty.dxf'), 2, 1, signal),
        /no convertible vector/,
    );
});

test('PDF layering normalizes overlapping arrowhead fills and keeps dimension lines on their layer', async () => {
    const { splitPdfLayers, isPdfSymbol } = await import('../out/preview/pdfjs/pdf-dxf-layers.mjs');
    const solid = (points) => ({ points, filled: true, stroked: true });
    const line = (from, to) => ({ points: [from, to, from], filled: undefined });
    const content = {
        subpaths: [
            solid([
                { x: 5, y: 0 },
                { x: 4, y: 0.6 },
                { x: 0, y: 1 },
                { x: 0, y: 0 },
                { x: 0, y: -1 },
                { x: 4, y: -0.6 },
                { x: 5, y: 0 },
            ]),
            solid([
                { x: 5, y: 0 },
                { x: 0.5, y: 0.5 },
                { x: 1, y: 0 },
                { x: 5, y: 0 },
            ]),
            solid([
                { x: 5, y: 0 },
                { x: 0.5, y: -0.5 },
                { x: 1, y: 0 },
                { x: 5, y: 0 },
            ]),
            line({ x: 1, y: 0 }, { x: 4, y: 0 }),
            line({ x: -5, y: 0 }, { x: 5, y: 0 }),
            line({ x: -5, y: 0 }, { x: -5, y: 3 }),
        ],
    };
    const labels = [
        { text: '50', position: { x: 0, y: 1 }, width: 2, height: 1, rotation: 0 },
        { text: '≤', position: { x: 0, y: 2 }, width: 1, height: 1, rotation: 0 },
    ];
    const candidates = [
        {
            text: { id: 'text-0', height: 1 },
            consumed: ['text-0'],
            extensionIds: [5],
            rotation: 0,
            dimLinePoint: { x: -5, y: 0 },
            measured: 10,
            arrowSize: 2,
        },
    ];
    const result = splitPdfLayers(content, labels, candidates);
    assert.equal(result.arrows.length, 1);
    assert.equal(result.arrows[0].layerName, 'PDF_SYMBOLS');
    assert.deepEqual(
        result.subpaths.map(({ layerName }) => layerName),
        ['PDF_DIMENSIONS', 'PDF_DIMENSIONS'],
    );
    assert.deepEqual(
        result.labels.map(({ layerName }) => layerName),
        ['PDF_DIMENSIONS', 'PDF_SYMBOLS'],
    );
    const [tip, left, right] = result.arrows[0].points;
    assert.ok(Math.abs(tip.x - 5) < 1e-6 && Math.abs(tip.y) < 1e-6);
    const length = Math.hypot(tip.x - (left.x + right.x) / 2, tip.y - (left.y + right.y) / 2);
    const width = Math.hypot(left.x - right.x, left.y - right.y);
    assert.ok(Math.abs(length - 5) < 1e-6, 'Arrow keeps its detected tip and length');
    assert.ok(Math.abs(width - length / 3) < 1e-6, 'Arrow uses MiniCAD arrowWidth = arrowSize / 3');
    assert.equal(isPdfSymbol('≤'), true);
    assert.equal(isPdfSymbol('±'), true);
    assert.equal(isPdfSymbol('± 0,1'), false);
});

test('engineering preview reads the existing EGP kinematics catalog', async (t) => {
    const { root, settings } = await workspace(t);
    const script = path.join(root, 'kinematics.cjs');
    await writeFile(
        script,
        `const assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2), ['catalog', '--resource', 'kinematics', '--action', 'list']);
console.log(JSON.stringify(['5ax_table_ac', '4ax_head_a', '5ax_table_ac', null, '--help']));`,
    );
    settings.launchers.egp.args = [script];
    assert.deepEqual(await listEgpKinematics(settings, context()), ['5ax_table_ac', '4ax_head_a']);
});

test('engineering preview keeps EGP tool identifiers aligned with logical movements', () => {
    const tools = [null, 'T1', 'T1', 'T0202', null, 'T1'];
    const trace = previewTrace({
        language: 'fanuc_mill',
        motions: tools.map((tool, i) => ({
            move: i % 2,
            x_scale: 1,
            start_x: i,
            start_y: 0,
            start_z: 0,
            end_x: i + 1,
            end_y: 0,
            end_z: 0,
            tool,
        })),
    });
    assert.deepEqual(trace.tools, ['', 'T1', 'T0202']);
    assert.deepEqual([...new Uint32Array(trace.toolIndices)], [0, 1, 1, 2, 0, 1]);
});

test('engineering preview preserves resolved EGP helices and physical lathe coordinates', async () => {
    const source = {
        ok: false,
        complete: false,
        diagnostics: [{ line: 7, message: 'Unsupported operation' }],
        motions: [
            { move: 0, start_x: 0, start_y: 0, start_z: 0, end_x: 20, end_y: 0, end_z: 0, x_scale: 0.5 },
            {
                move: 3,
                start_x: 20,
                start_y: 0,
                start_z: 0,
                end_x: 0,
                end_y: 0,
                end_z: -10,
                x_scale: 0.5,
                feed: 0.2,
                arc: { center: [0, 0, 0], radius: 10, plane: 18, sweep: Math.PI / 2, clockwise: true },
            },
            {
                move: 3,
                start_x: 20,
                start_y: 0,
                start_z: 0,
                end_x: 20,
                end_y: 0,
                end_z: -4,
                x_scale: 0.5,
                arc: { center: [0, 0, 0], radius: 10, plane: 17, sweep: Math.PI * 2, clockwise: false },
            },
        ],
    };
    const report = previewTrace(source);
    assert.deepEqual([...new Float64Array(report.rapid)], [0, 0, 0, 10, 0, 0]);
    const cut = new Float64Array(report.cutting);
    const vertices = Array.from({ length: cut.length / 3 }, (_, index) => cut.slice(index * 3, index * 3 + 3));
    assert.ok(vertices.some(([x, y, z]) => Math.abs(x - Math.sqrt(50)) < 1e-8 && y === 0 && Math.abs(z + x) < 1e-8));
    assert.ok(vertices.some(([x, y, z]) => Math.abs(x) < 1e-8 && Math.abs(y - 10) < 1e-8 && Math.abs(z + 1) < 1e-8));
    assert.deepEqual([...cut.slice(-3)], [10, 0, -4]);
    assert.equal(report.complete, false);
    assert.deepEqual(report.diagnostics, ['Line 7: Unsupported operation']);
    const { traceReadout } = await importPreviewModule('ui/trace-readout.js');
    assert.deepEqual([...new Float64Array(report.motionValues).slice(4, 8)], [-20, NaN, 0, 0.2]);
    const turningReadout = traceReadout(previewTrace(source, true));
    assert.deepEqual(turningReadout(0).xyz, [0, 0, 0]);
    assert.deepEqual(turningReadout(1).xyz, [20, 0, 0]);
    assert.equal(turningReadout(1).rapid, true);
    assert.deepEqual(turningReadout(2).xyz, [0, 0, -10]);
    assert.equal(turningReadout(2).rapid, false);
    assert.deepEqual([...turningReadout(2).values], [-20, NaN, 0, 0.2]);
});

test('passes each argument unchanged and returns stdout JSON and output paths', async (t) => {
    const { root, settings } = await workspace(t);
    const output = path.join(root, 'отчёт с пробелом.json');
    const input = '$(echo shell) & literal; %TEMP%';
    const result = await execute([rawJob('egp', ['analyze', input, '-o', output], settings)], settings, context());
    assert.equal(result.status, 'ok', result.error);
    assert.deepEqual(result.files, [output]);
    assert.deepEqual(result.steps[0].report.args, [input, '-o', output]);
});

test('replaces existing outputs and allows existing DXF sidecars', async (t) => {
    const { root, settings } = await workspace(t);
    const source = path.join(root, 'original.dxf');
    const output = path.join(root, 'result.dxf');
    const sidecar = path.join(root, 'result.cam.json');
    await writeFile(source, 'original geometry');
    await writeFile(sidecar, 'existing CAM');
    for (const existingOutput of [false, true]) {
        if (existingOutput) await writeFile(output, 'old output');
        const result = await execute(
            [rawJob('minicad', ['dimension', source, '-o', output], settings)],
            settings,
            context(),
        );
        assert.equal(result.status, 'ok', result.error);
        assert.equal(result.steps.length, 1);
        assert.ok(result.steps[0].args.includes('--overwrite'));
        assert.notEqual(await readFile(output, 'utf8'), 'old output');
    }
    assert.equal(await readFile(source, 'utf8'), 'original geometry');
});

test('Excel and EGP exports replace existing destinations without an existence error', async (t) => {
    const { root, settings } = await workspace(t);
    for (const [app, command, name] of [
        ['minicad', ['cam', 'export-excel'], 'part.xlsx'],
        ['egp', ['analyze'], 'report.json'],
    ]) {
        const output = path.join(root, name);
        await writeFile(output, 'old result');
        const result = await execute(
            [rawJob(app, [...command, 'part.cnc', '-o', output], settings)],
            settings,
            context(),
        );
        assert.equal(result.status, 'ok', result.error);
        assert.notEqual(await readFile(output, 'utf8'), 'old result');
        if (app === 'minicad') assert.ok(result.steps[0].args.includes('--overwrite'));
        else assert.equal(result.steps[0].args.includes('--overwrite'), false);
    }
});

test('protects batch input trees and rejects implicit batch destinations', async (t) => {
    const { root, settings } = await workspace(t);
    const source = path.join(root, 'inputs');
    await mkdir(source);
    for (const flags of [[], ['--output-dir', path.join(source, 'generated')]]) {
        const result = await execute(
            [rawJob('egp', ['batch-export', source, ...flags], settings)],
            settings,
            context(),
        );
        assert.equal(result.status, 'error');
        assert.equal(result.steps.length, 0);
        assert.match(result.error, /batch result directory|outside the input tree/);
    }
});

test('uses the working directory by default and the exact destinations chosen in the palette', async (t) => {
    const { root, settings } = await workspace(t);
    const commands = createCommands(builtinPath, commandText);
    const [preset] = await loadPresets(builtinPath);
    const recipe = path.join(fixtures, 'plate.json');
    const cwd = path.join(root, 'working folder');
    await mkdir(cwd);
    settings.outputDirectory = '';
    settings.workingDirectory = cwd;
    const run = (_, jobs, directory) => execute(jobs, settings, context(), undefined, directory);

    const defaultResult = await commands.invoke('createDrawing', { inputs: { recipe } }, settings, run);
    assert.equal(defaultResult.status, 'ok', defaultResult.error);
    assert.deepEqual(defaultResult.files, [path.join(cwd, 'drawing.dxf')]);

    const single = path.join(root, 'selected folder', 'точный.dxf');
    const selected = await commands.invoke('createDrawing', { inputs: { recipe } }, settings, run, {
        output(_, suggested) {
            assert.equal(suggested, path.join(cwd, 'drawing.dxf'));
            return single;
        },
    });
    assert.equal(selected.status, 'ok', selected.error);
    assert.deepEqual(selected.files, [single]);
    assert.equal(selected.runDirectory, path.dirname(single));

    const multi = path.join(root, 'folder picked in palette');
    const plan = await preparePreset(
        preset,
        settings,
        { inputs: { recipe } },
        {
            outputDirectory(suggested) {
                assert.equal(suggested, cwd);
                return multi;
            },
            output() {
                assert.fail('A multi-output preset should ask only for its folder.');
            },
        },
    );
    assert.deepEqual(plan.resolved.inputs, { recipe });
    assert.deepEqual(plan.resolved.outputs, {
        drawing: path.join(multi, 'drawing.dxf'),
        svg: path.join(multi, 'drawing.svg'),
    });
    assert.equal(plan.resolved.outputDirectory, multi);
    const result = await run(preset.name, plan.jobs, plan.directory);
    assert.equal(result.status, 'ok', result.error);
    assert.deepEqual(result.files, [path.join(multi, 'drawing.dxf'), path.join(multi, 'drawing.svg')]);
    assert.equal(result.runDirectory, multi);
    const cancelled = await preparePreset(
        preset,
        settings,
        { inputs: { recipe } },
        {
            outputDirectory: () => undefined,
        },
    );
    assert.equal(cancelled, undefined);
    const aliases = await preparePreset(
        {
            ...preset,
            cwd: '${runDirectory}',
            inputs: { recipe: { label: 'Recipe', path: '${outputDirectory}/template.json' } },
        },
        settings,
        { outputDirectory: 'preset output' },
    );
    const aliasDirectory = path.join(cwd, 'preset output');
    assert.equal(aliases.directory, aliasDirectory);
    assert.equal(aliases.jobs[0].cwd, aliasDirectory);
    assert.deepEqual(aliases.jobs[0].inputs, [path.join(aliasDirectory, 'template.json')]);
    await assert.rejects(access(path.join(root, '.cadcam')));
    await assert.rejects(access(path.join(root, 'out')));
});

test('standalone CLI discovers commands and runs them with JSON input and output', async (t) => {
    const { root, settings } = await workspace(t);
    const cli = path.join(project, 'out/cli.js');
    const invoke = (args, input) => {
        const result = spawnSync(process.execPath, [cli, ...args], {
            cwd: root,
            input: input && JSON.stringify(input),
            encoding: 'utf8',
            env: { ...process.env, CADCAM_MINICAD_LAUNCHER: JSON.stringify(settings.launchers.minicad) },
        });
        assert.ifError(result.error);
        return { ...result, json: JSON.parse(result.stdout) };
    };
    const catalog = invoke(['list']);
    assert.equal(catalog.status, 0, catalog.stderr);
    assert.ok(catalog.json.commands.find(({ id }) => id === 'runEgpCommand'));
    assert.ok(catalog.json.presets.find(({ id }) => id === 'json-to-drawing'));

    const source = path.join(root, 'input.dxf');
    await writeFile(source, 'drawing');
    const result = invoke(['run', 'cadcam.inspectDrawing', '-'], {
        inputs: { source: 'input.dxf' },
        outputDirectory: 'агент',
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.json.status, 'ok');
    assert.deepEqual(result.json.files, [path.join(root, 'агент', 'drawing-report.json')]);
    assert.deepEqual(result.json.steps[0].args, ['inspect', source, '--json']);

    const missing = invoke(['run', 'inspectDrawing']);
    assert.equal(missing.status, 1);
    assert.match(missing.json.error, /Supply the input source/);
});

test('standalone CLI uses the requested locale for expand-template constraints', async (t) => {
    const { root } = await workspace(t);
    const cli = path.join(project, 'out/cli.js');
    const invoke = (input, env = {}) => {
        const result = spawnSync(process.execPath, [cli, 'expand-template', '-'], {
            cwd: root,
            input: JSON.stringify(input),
            encoding: 'utf8',
            env: { ...process.env, ...env },
        });
        assert.ifError(result.error);
        return { ...result, json: JSON.parse(result.stdout) };
    };
    const input = { id: 'plate-with-hole-grid', values: { hole_radius: 20 } };
    const requested = invoke({ ...input, locale: 'ru' }, { CADCAM_LOCALE: 'en' });
    assert.equal(requested.status, 1);
    assert.match(requested.json.error, /Template constraint failed:/);
    assert.match(requested.json.error, /Отверстие должно оставаться внутри края\./);
    const environment = invoke(input, { CADCAM_LOCALE: 'ru' });
    assert.equal(environment.status, 1);
    assert.match(environment.json.error, /Отверстие должно оставаться внутри края\./);
    const english = invoke({ ...input, locale: 'en' }, { CADCAM_LOCALE: 'ru' });
    assert.equal(english.status, 1);
    assert.match(english.json.error, /Hole must stay inside the edge\./);
});

test('runs preset steps in order and stops on the first nonzero exit', async (t) => {
    const { settings } = await workspace(t);
    const [preset] = parsePresets({
        version: 1,
        presets: [
            {
                id: 'failure',
                name: 'Failure',
                outputs: { intermediate: { label: 'Report', path: 'step.json' } },
                steps: [
                    {
                        app: 'minicad',
                        command: ['inspect'],
                        args: ['-o', '${intermediate}'],
                    },
                    { app: 'egp', command: ['fail'], inputs: ['${intermediate}'] },
                    { app: 'egp', command: ['analyze'] },
                ],
            },
        ],
    });
    const plan = await preparePreset(preset, settings, {});
    const result = await execute(plan.jobs, settings, context(), undefined, plan.directory);
    assert.equal(result.status, 'error');
    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[1].exitCode, 2);
    assert.match(result.error, /specific CLI error/);
    assert.deepEqual(result.files, [path.join(plan.directory, 'step.json')]);
});

test('cancels a running process and does not start another step', { timeout: 15000 }, async (t) => {
    const { settings } = await workspace(t);
    const controller = new AbortController();
    const result = await execute([rawJob('egp', ['wait'], settings), rawJob('egp', ['analyze'], settings)], settings, {
        signal: controller.signal,
        log(line) {
            if (line.includes('ready')) {
                controller.abort();
            }
        },
    });
    assert.equal(result.status, 'cancelled');
    assert.equal(result.steps.length, 1);
});

test('uses the reported postprocess source and rejects a different bundle project', async (t) => {
    const { root, settings } = await workspace(t);
    const source = path.join(root, 'actual project.cnc');
    const other = path.join(root, 'other project.cnc');
    await Promise.all([writeFile(source, ''), writeFile(other, '')]);
    const builtIn = await loadPresets(path.join(project, 'presets/builtin.json'));
    const preset = structuredClone(builtIn.find((item) => item.id === 'minicad-to-simulation'));
    preset.steps[0].args = ['--units=4', '--postprocessor=fanuc', '-o', '${program}', '--', path.basename(source)];

    const wrong = await preparePreset(preset, settings, {
        inputs: { project: other },
        outputDirectory: 'rejected',
    });
    const rejected = await execute(wrong.jobs, settings, context());
    assert.equal(rejected.status, 'error');
    assert.match(rejected.error, /Bundle source does not match/);
    assert.equal(rejected.steps.length, 1);
    assert.deepEqual(rejected.files, [path.join(wrong.directory, 'program.nc')]);

    const right = await preparePreset(preset, settings, {
        inputs: { project: source },
    });
    const accepted = await execute(right.jobs, settings, context());
    assert.equal(accepted.status, 'ok', accepted.error);
    assert.deepEqual(accepted.steps[1].args, [
        'cam',
        'list',
        '--json',
        '--summary',
        '--units=4',
        '--',
        path.basename(source),
    ]);
    assert.ok(accepted.files.includes(path.join(right.directory, 'simulation.json')));
    assert.equal(accepted.warnings, undefined);
    assert.deepEqual(accepted.steps[2].simulation, {
        status: 'completed',
        completion: 'complete',
        verdict: 'passed',
        diagnosticCount: 0,
        collisions: 'clear',
        stock: 'computed',
        remainingVolumeMm3: 10,
    });
    assert.ok(accepted.files.includes(path.join(right.directory, 'simulation-report.json')));

    await writeFile(source, 'cylinder');
    const round = await preparePreset(preset, settings, { inputs: { project: source }, outputDirectory: 'round' });
    const logs = [];
    const boxed = await execute(round.jobs, settings, { ...context(), log: (line) => logs.push(line) });
    assert.equal(boxed.status, 'ok', boxed.error);
    assert.equal(boxed.warnings.length, 1);
    assert.match(boxed.warnings[0], /supporting millingCylinder/);
    assert.ok(logs.some((line) => line.includes(boxed.warnings[0])));
    const manifest = JSON.parse(await readFile(path.join(round.directory, 'simulation.json'), 'utf8'));
    assert.deepEqual(manifest.millingCylinder, [0.5, 0.5, 1, -1, 0]);
    assert.deepEqual(manifest.stock, { xmin: 0, xmax: 1, ymin: 0, ymax: 1, zmin: -1, zmax: 0 });
});

test('Postprocessing stops when the CNC project or DXF sidecar changes before CAM list', async (t) => {
    const { root, settings } = await workspace(t);
    const preset = (await loadPresets(builtinPath)).find((item) => item.id === 'minicad-to-simulation');
    for (const ext of ['cnc', 'dxf']) {
        const source = path.join(root, 'model.' + ext);
        const changed = ext === 'cnc' ? source : path.join(root, 'model.cam.json');
        await writeFile(source, 'A');
        await writeFile(changed, 'A');
        const plan = await preparePreset(preset, settings, { inputs: { project: source }, outputDirectory: ext });
        const result = await execute(plan.jobs, settings, {
            ...context(),
            log(line) {
                if (line.includes('[exit 0]')) require('node:fs').writeFileSync(changed, 'B');
            },
        });
        assert.equal(result.status, 'error');
        assert.match(result.error, /project changed/);
        assert.equal(result.steps.length, 1);
        await assert.rejects(access(path.join(plan.directory, 'simulation.json')), { code: 'ENOENT' });
    }
});

test('Duplicate T1 cannot stand in for T2 in a milling manifest', async (t) => {
    const { root } = await workspace(t);
    const source = path.join(root, 'program.nc');
    await writeFile(source, 'T1 T2');
    const report = {
        setup: { machine: 'milling', lcs: 'wcs', wcs: 'G54', stock: [0, 1, 0, 1, -1, 0] },
        operations: [1, 2].map((tool) => ({ kind: 'face', lcs: 'wcs', parameters: { tool } })),
        tools: [1, 1].map((number) => ({ number, type: 'mill_flat', diameter: 10 })),
    };
    await assert.rejects(
        require('../out/egp/simulation').writeSimulationBundle(report, source, path.join(root, 'bundle.json')),
        /every tool/,
    );
});

test('turning setup selects Fanuc Turn and transfers full NC tool identifiers', async (t) => {
    const { root, settings } = await workspace(t);
    const source = path.join(root, 'lathe.cnc');
    await writeFile(source, 'turning');
    const preset = (await loadPresets(builtinPath)).find((item) => item.id === 'minicad-to-simulation');
    const plan = await preparePreset(preset, settings, { inputs: { project: source } });
    const result = await execute(plan.jobs, settings, context());
    assert.equal(result.status, 'ok', result.error);
    const bundle = JSON.parse(await readFile(path.join(plan.directory, 'simulation.json'), 'utf8'));
    assert.equal(bundle.dialect, 'fanuc_turn');
    assert.deepEqual(bundle.turningStock, { outerDiameter: 50, innerDiameter: 6, length: 70, frontZ: 0 });
    assert.equal(bundle.tools[0].number, 101);
    assert.equal(bundle.tools[0].noseRadius, 0.4);
    assert.deepEqual(bundle.tools[0].applications, ['od']);
    assert.deepEqual(result.steps[2].args.slice(-2), ['--lang', 'fanuc_turn']);
    assert.equal(result.steps[2].simulation.verdict, 'passed');
});

test('verification never reports a collision, incomplete calculation or stale result as a success', async (t) => {
    const { root, settings } = await workspace(t);
    const manifest = path.join(root, 'simulation.json');
    await writeFile(manifest, JSON.stringify({ version: 2, dialect: 'fanuc_mill' }));
    for (const [file, verdict, collision] of [
        ['collision.nc', 'failed', 'detected'],
        ['incomplete.nc', 'inconclusive', 'not_checked'],
        ['stale.nc', undefined, undefined],
        ['review-error.nc', undefined, undefined],
    ]) {
        const program = path.join(root, file);
        const report = program + '.json';
        await writeFile(program, 'G21 G17 G54 M30');
        const result = await execute(
            [rawJob('egp', ['simulate', program, '--bundle', manifest, '--verify', '-o', report], settings)],
            settings,
            context(),
        );
        assert.equal(result.status, 'error');
        assert.equal(result.steps[0].simulation?.verdict, verdict);
        assert.equal(result.steps[0].simulation?.collisions, collision);
        assert.deepEqual(result.files, [report]);
        if (file === 'stale.nc') assert.match(result.error, /does not match/);
    }
});

test('reports EGP handoff as submission and preserves diagnostics on failure', async (t) => {
    const { settings } = await workspace(t);
    for (const [arg, expectedStatus, expectedSubmission] of [
        ['program.nc', 'ok', true],
        ['--help', 'ok', false],
        ['reject', 'error', false],
    ]) {
        const result = await execute([rawJob('egp', ['simulate', arg], settings)], settings, context());
        assert.equal(result.status, expectedStatus, result.error);
        assert.deepEqual(
            result.steps[0].simulation,
            expectedSubmission ? { status: 'submitted', completion: 'unreported' } : undefined,
        );
        if (arg === 'reject') {
            assert.match(result.error, /bad manifest/);
        }
    }

    const controller = new AbortController();
    const cancelled = await execute([rawJob('egp', ['simulate', 'wait'], settings)], settings, {
        signal: controller.signal,
        log(line) {
            if (line.includes('ready')) {
                controller.abort();
            }
        },
    });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.steps[0].simulation, undefined);
});

test('finishes handoff even when the EGP GUI inherits the launcher pipes', { timeout: 12000 }, async (t) => {
    const { root, settings } = await workspace(t);
    const launcher = path.join(root, 'egp-launcher.cjs');
    const gui = path.join(root, 'gui.cjs');
    const stopFile = path.join(root, 'stop-gui');
    await writeFile(
        gui,
        [
            'const { existsSync, writeFileSync } = require("node:fs");',
            'const stop = process.argv[2];',
            'writeFileSync(stop + ".ready", "");',
            'setInterval(() => { if (existsSync(stop)) { writeFileSync(stop + ".done", ""); process.exit(0); } }, 50);',
            'setTimeout(() => process.exit(0), 8000);',
        ].join('\n'),
    );
    await writeFile(
        launcher,
        [
            'const { spawn } = require("node:child_process");',
            'const { existsSync } = require("node:fs");',
            'const [gui, stop] = process.argv.slice(2, 4);',
            'const child = spawn(process.execPath, [gui, stop], { detached: true, stdio: ["ignore", 1, 2] });',
            'child.once("error", error => { console.error(error); process.exit(2); });',
            'child.unref();',
            'const ready = setInterval(() => { if (existsSync(stop + ".ready")) { process.exit(0); } }, 50);',
            'setTimeout(() => { clearInterval(ready); console.error("GUI did not start"); process.exit(2); }, 3000);',
        ].join('\n'),
    );
    settings.launchers.egp.args = [launcher, gui, stopFile];
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
        const result = await execute(
            [rawJob('egp', ['simulate', 'program.nc'], settings)],
            settings,
            context(controller),
        );
        assert.equal(result.status, 'ok', result.error);
        assert.equal(result.steps[0].simulation?.status, 'submitted');
        controller.abort();
        await writeFile(stopFile, '');
        for (let attempt = 0; attempt < 40; attempt++) {
            if (
                await access(stopFile + '.done').then(
                    () => true,
                    () => false,
                )
            ) {
                return;
            }
            await delay(50);
        }
        assert.fail('The detached GUI did not receive our stop marker after handoff.');
    } finally {
        clearTimeout(timer);
        await writeFile(stopFile, '');
    }
});

test('scoped paths reject outside paths, parent traversal and symlink targets', async (t) => {
    const { assertWithinRoots } = require('../out/workflow/destinations');
    const { lstat, realpath, symlink } = require('node:fs/promises');
    const { root } = await workspace(t);
    const outside = await mkdtemp(path.join(os.tmpdir(), 'cadcam outside '));
    t.after(() => rm(outside, { recursive: true, force: true }));
    await assertWithinRoots([root], [path.join(root, 'new', 'file.nc')]);
    await assert.rejects(assertWithinRoots([root], [outside]), /outside the permitted/);
    await assert.rejects(
        assertWithinRoots([root], [root + path.sep + '..' + path.sep + 'escape.nc']),
        /outside the permitted/,
    );
    let link = path.join(root, 'link');
    try {
        await symlink(outside, link, 'junction');
    } catch (error) {
        if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
        // Use Windows' existing Users\All Users -> ProgramData link read-only.
        // Only the disposable workspace above is registered for cleanup.
        link = path.join(path.dirname(os.homedir()), 'All Users');
        t.diagnostic('Windows denies junction creation. Checking an existing directory link.');
    }
    assert.ok((await lstat(link)).isSymbolicLink());
    const parent = path.dirname(link);
    const actual = await realpath(link);
    const relative = path.relative(await realpath(parent), actual);
    assert.ok(path.isAbsolute(relative) || relative.startsWith('..' + path.sep));
    const output = path.join(link, path.basename(root), 'file.nc');
    await assertWithinRoots([link], [output]);
    await assert.rejects(assertWithinRoots([parent], [link]), /outside the permitted/);
    await assert.rejects(assertWithinRoots([parent], [output]), /outside the permitted/);
});

test('scoped execution checks native and raw paths before starting a process', async (t) => {
    const { root, settings } = await workspace(t);
    settings.allowedRoots = [root];
    const good = path.join(root, 'source.nc');
    await writeFile(good, 'program');
    const commands = createCommands(builtinPath, commandText);
    const run = (_, jobs, directory) => execute(jobs, settings, context(), undefined, directory);
    const bad = path.resolve(root, '..', 'outside.nc');
    const output = path.join(root, 'safe.nc');
    for (const [command, request] of [
        ['egp.export', { options: { file: good, output: bad } }],
        ['egp.export', { options: { file: good, output, 'target-dialect': bad } }],
        ['runEgpCommand', { args: ['export', good, '-o', output, '--post-profile', bad] }],
        ['runEgpCommand', { args: ['export', bad, '-o', output] }],
        ['runMiniCadCommand', { args: ['cam', 'library', '--database', bad, 'delete', '--kind', 'milling', 'key'] }],
        ['runEgpCommand', { args: ['export', good, '-o', output, '--unknown', bad] }],
    ]) {
        const result = await commands.invoke(command, request, settings, run);
        assert.equal(result.status, 'error');
        assert.equal(result.steps.length, 0);
    }
    const result = await commands.invoke('runEgpCommand', { args: ['parse', good] }, settings, run);
    assert.equal(result.status, 'ok', result.error);
    await writeFile(path.join(root, 'profile.json'), '{}');
    const localProfile = await commands.invoke(
        'runEgpCommand',
        { args: ['export', good, '-o', output, '--post-profile=profile.json'] },
        settings,
        run,
    );
    assert.equal(localProfile.status, 'ok', localProfile.error);
    assert.deepEqual(localProfile.files, [output]);
    await assert.rejects(
        commands.invoke('exportNc', { inputs: { source: bad } }, settings, run),
        /outside the permitted/,
    );
});

test('restricted standalone CLI cannot select a foreign workspaceFolder', async (t) => {
    const { root } = await workspace(t);
    const result = spawnSync(
        process.execPath,
        [path.join(project, 'out/cli.js'), '--restrict-workspace', 'list', '-'],
        { cwd: root, input: JSON.stringify({ workspaceFolder: path.dirname(root) }), encoding: 'utf8' },
    );
    assert.equal(result.status, 1);
    assert.match(JSON.parse(result.stdout).error, /outside the permitted/);
});

test('external results omit duplicate successful stdout and retain text diagnostics with file reports', async (t) => {
    const { forAgent } = require('../out/workflow/agentResult');
    const { root, settings } = await workspace(t);
    const report = path.join(root, 'trace.json');
    const result = await execute(
        [
            rawJob('egp', ['parse', 'source.nc'], settings),
            rawJob('egp', ['trace', 'source.nc', '-o', report], settings),
        ],
        settings,
        context(),
        undefined,
        root,
    );
    assert.equal(result.status, 'ok', result.error);
    const compact = JSON.parse(JSON.stringify(forAgent(result)));
    assert.equal(compact.steps[0].stdout, undefined);
    assert.deepEqual(compact.steps[0].report, { args: ['source.nc'] });
    assert.equal(compact.steps[1].stdout.trim(), '{trace summary} Output saved.');
    assert.deepEqual(compact.steps[1].report, ['source.nc', '-o', report]);
    assert.deepEqual(compact.files, [report]);
    assert.equal(compact.runDirectory, root);
    assert.deepEqual(JSON.parse(result.steps[0].stdout), compact.steps[0].report);
    const failed = forAgent({ ...result, status: 'error', steps: [{ ...result.steps[0], exitCode: 1 }] });
    assert.equal(failed.steps[0].stdout, result.steps[0].stdout);
});

test('Large JSON stdout stays pageable past the diagnostic capture limit', async (t) => {
    const { root } = await workspace(t);
    const { forAgent, readAgentReport } = require('../out/workflow/agentResult');
    const result = await runProcess(
        { path: process.execPath },
        ['-e', 'process.stdout.write(JSON.stringify({data:"X".repeat(32*1024*1024),rows:[{last:true}]}))'],
        root,
        context(),
    );
    assert.match(result.stdout.slice(-60), /capture truncated/);
    assert.equal(result.report.data.length, 32 * 1024 * 1024);
    const compact = forAgent({ status: 'ok', files: [], steps: [{ app: 'egp', args: [], ...result }] }, root);
    const { reportId } = compact.steps[0].report;
    assert.deepEqual(readAgentReport({ reportId, path: '/rows' }, root).items, [{ last: true }]);
});

test('external result limits retain UTF-8 head and tail without altering internal data', async (t) => {
    const { root } = await workspace(t);
    const { forAgent } = require('../out/workflow/agentResult');
    const big = 'BEGIN' + 'Ч😀'.repeat(30000) + 'END';
    const step = {
        app: 'egp',
        args: [],
        exitCode: 1,
        signal: null,
        stdout: big,
        stderr: big,
        report: { text: big },
    };
    const result = { status: 'error', steps: [step], files: ['large.json'], error: 'failed' };
    const compact = forAgent(result, root);
    for (const field of ['stdout', 'stderr']) {
        const value = compact.steps[0][field];
        assert.ok(Buffer.byteLength(value) <= 64 * 1024);
        assert.match(value, /BEGIN.*\[truncated \d+ bytes\].*END/s);
        assert.doesNotMatch(value, /\uFFFD/);
    }
    assert.deepEqual(compact.files, result.files);
    assert.equal(compact.error, result.error);
    assert.equal(step.report.text, big);
    assert.deepEqual(JSON.parse(require('node:fs').readFileSync(compact.steps[0].report.file, 'utf8')), step.report);
    require('node:fs').unlinkSync(compact.steps[0].report.file);
});

test('relative request paths use the configured working directory or explicit cwd for both interfaces', async (t) => {
    const { root, settings } = await workspace(t);
    const { cliDestinations } = require('../out/workflow/destinations');
    const commands = createCommands(builtinPath, commandText);
    settings.workingDirectory = path.join(root, 'working');
    settings.outputDirectory = '';
    for (const request of [{}, { cwd: 'explicit' }]) {
        const cwd = request.cwd ? path.join(root, request.cwd) : settings.workingDirectory;
        await mkdir(cwd, { recursive: true });
        await writeFile(path.join(cwd, 'source.nc'), 'program');
        const run = (_, jobs, directory) => execute(jobs, settings, context(), undefined, directory);
        const preset = await commands.invoke(
            'exportNc',
            { ...request, inputs: { source: 'source.nc' }, outputs: { result: 'preset.nc' } },
            settings,
            run,
        );
        assert.equal(preset.status, 'ok', preset.error);
        assert.deepEqual(preset.files, [path.join(cwd, 'preset.nc')]);
        assert.ok(preset.steps[0].args.includes(path.join(cwd, 'source.nc')));
        await commands.invoke(
            'egp.export',
            { ...request, options: { file: 'source.nc', output: 'native.nc' } },
            settings,
            async (_, [job]) => {
                assert.equal(job.cwd, cwd);
                const { outputs } = await cliDestinations(job.app, job.args, job.cwd);
                assert.deepEqual(
                    outputs.map((output) => output.path),
                    [path.join(cwd, 'native.nc')],
                );
                return { status: 'ok', steps: [], files: [] };
            },
        );
    }
});

test('NC export uses the selected controller extension and preserves automatic defaults', async (t) => {
    const { root, settings } = await workspace(t);
    settings.allowedRoots = [root];
    const commands = createCommands(builtinPath, commandText);
    const source = path.join(root, 'source.nc');
    await writeFile(source, 'program');
    const run = (_, jobs, directory) => execute(jobs, settings, context(), undefined, directory);
    for (const [targetProfile, extension] of [
        ['sinumerik_840d', 'mpf'],
        ['heidenhain_itnc530', 'h'],
    ]) {
        const converted = await commands.invoke('exportNc', { inputs: { source } }, settings, run, {
            async parameter(field) {
                if (field.label === 'Target post profile') {
                    assert.ok(field.choices.includes(targetProfile));
                    return targetProfile;
                }
                assert.equal(field.label, 'NC export mode');
                return 'expanded';
            },
            async output(field, suggested) {
                assert.deepEqual(field.extensions, [extension]);
                assert.equal(path.extname(suggested), `.${extension}`);
                return suggested;
            },
        });
        assert.equal(converted.status, 'ok', converted.error);
        assert.deepEqual(converted.files, [path.join(settings.outputDirectory, `converted.${extension}`)]);
        assert.ok(converted.steps[0].args.includes(targetProfile));
        assert.ok(converted.steps[0].args.includes('fanuc_mill'));
    }
    const regular = await commands.invoke('exportNc', { inputs: { source } }, settings, run);
    assert.equal(regular.status, 'ok', regular.error);
    assert.deepEqual(regular.files, [path.join(settings.outputDirectory, 'export.nc')]);
    assert.ok(!regular.steps[0].args.includes('--lang'));
    assert.ok(!regular.steps[0].args.includes('--target-dialect'));
});

test('CAM postprocess suggests controller extensions for explicit and saved postprocessors', async (t) => {
    const { root, settings } = await workspace(t);
    const commands = createCommands(builtinPath, commandText);
    const source = path.join(root, 'project.cnc');
    const run = (_, jobs, directory) => execute(jobs, settings, context(), undefined, directory);
    for (const [postprocessor, extension] of [
        ['itnc530', 'h'],
        ['sin840d', 'mpf'],
    ]) {
        await writeFile(source, postprocessor);
        for (const parameters of [{ postprocessor }, undefined]) {
            const outputDirectory = path.join(root, `${postprocessor}-${parameters ? 'explicit' : 'saved'}`);
            const result = await commands.invoke(
                'postprocess',
                { inputs: { source }, parameters, outputDirectory },
                settings,
                run,
            );
            assert.equal(result.status, 'ok', result.error);
            assert.deepEqual(result.files, [path.join(outputDirectory, `program.${extension}`)]);
            assert.equal(result.steps[0].args.includes('--postprocessor'), !!parameters);
        }
    }
    const explicit = path.join(root, 'custom.nc');
    const result = await commands.invoke(
        'postprocess',
        { inputs: { source }, outputs: { result: explicit } },
        settings,
        run,
    );
    assert.equal(result.status, 'ok', result.error);
    assert.deepEqual(result.files, [explicit]);
    const named = await commands.invoke(
        'postprocess',
        { inputs: { source }, parameters: { programName: 'named.h' } },
        settings,
        run,
    );
    assert.equal(named.status, 'ok', named.error);
    assert.deepEqual(named.files, [path.join(settings.outputDirectory, 'named.h')]);
});

test('EGP Auto delegates to EGP unless a simulation manifest or explicit language is provided', async (t) => {
    const { root, settings } = await workspace(t);
    const commands = createCommands(builtinPath, commandText);
    const source = path.join(root, 'program.nc');
    const manifest = path.join(root, 'simulation.json');
    const run = (_, jobs, directory) => execute(jobs, settings, context(), undefined, directory);
    await writeFile(source, 'N10G21G017G90\nG1 X20 Y10\nM30\n');
    const analyze = await commands.invoke('analyzeGCode', { inputs: { source } }, settings, run);
    assert.equal(analyze.status, 'ok', analyze.error);
    assert.ok(!analyze.steps[0].args.includes('--lang'));
    await writeFile(source, '(G17 MILLING)\nG18 G96\nG1 X20 Z-10\nM30\n');
    const turn = await commands.invoke('simulateNc', { inputs: { source } }, settings, run);
    assert.deepEqual(turn.steps[0].args, ['simulate', source]);
    for (const [data, language] of [
        [{ version: 1 }, 'fanuc_mill'],
        [{ version: 2, dialect: 'fanuc_mill' }, 'fanuc_mill'],
        [{ version: 2, dialect: 'fanuc_turn' }, 'fanuc_turn'],
    ]) {
        await writeFile(manifest, JSON.stringify(data));
        const simulated = await commands.invoke('simulateNc', { inputs: { source, bundle: manifest } }, settings, run);
        assert.equal(simulated.status, 'ok', simulated.error);
        assert.deepEqual(simulated.steps[0].args, ['simulate', source, '--bundle', manifest, '--lang', language]);
    }
    const explicit = await commands.invoke(
        'simulateNc',
        { inputs: { source, bundle: manifest }, parameters: { language: 'fanuc_mill' } },
        settings,
        run,
    );
    assert.deepEqual(explicit.steps[0].args.slice(-2), ['--lang', 'fanuc_mill']);
    await writeFile(manifest, '{');
    const invalid = await commands.invoke('simulateNc', { inputs: { source, bundle: manifest } }, settings, run);
    assert.equal(invalid.status, 'error');
    assert.match(invalid.error, /Could not read the EGP simulation manifest/);
    assert.deepEqual(invalid.steps, []);
});

test('EGP Auto does not infer milling from a program name or tool change', async (t) => {
    const { root } = await workspace(t);
    const { resolveEgpLanguage } = require('../out/egp/egp');
    const source = path.join(root, 'program.nc');
    const args = ['analyze', source];
    for (const program of ['PROGRAM 6\nG1 X20 Z-10\n', 'T0101 M06\nG1 X20 Z-10\n', 'G17 G18\n']) {
        await writeFile(source, program);
        assert.deepEqual(await resolveEgpLanguage(args, root), args);
    }
    await writeFile(source, 'N10G21G017G90\nG1 X20 Y10\n');
    assert.deepEqual(await resolveEgpLanguage(args, root), args);
    for (const program of ['G17 G112', 'G17 G12.1']) {
        await writeFile(source, program);
        assert.deepEqual(await resolveEgpLanguage(args, root), args);
    }
});

test('agent output bounds the number of files without changing the internal result', () => {
    const { forAgent } = require('../out/workflow/agentResult');
    const files = Array.from({ length: 125 }, (_, i) => `part-${i}.nc`);
    const result = { status: 'ok', files, steps: [] };
    const compact = forAgent(result);
    assert.deepEqual(compact.files, files.slice(0, 100));
    assert.equal(compact.fileCount, 125);
    assert.equal(compact.filesTruncated, true);
    assert.equal(result.files.length, 125);
});

test('batch NC export passes the milling profile and DXF uses its ordinary options', async (t) => {
    const { root, settings } = await workspace(t);
    const commands = createCommands(builtinPath, commandText);
    const source = path.join(root, 'input');
    await mkdir(source);
    const inputs = { source };
    const targetProfile = 'heidenhain_itnc530';
    const run = async (_, [job]) => {
        assert.deepEqual(job.args.slice(0, -2), [
            'batch-export',
            source,
            '--format',
            'nc',
            '--target-dialect',
            targetProfile,
            '--lang',
            'fanuc_mill',
        ]);
        return { status: 'ok', steps: [], files: [] };
    };
    const result = await commands.invoke('batchExport', { inputs, parameters: { targetProfile } }, settings, run);
    assert.equal(result.status, 'ok');
    await assert.rejects(
        commands.invoke('batchExport', { inputs, parameters: { format: 'dxf', targetProfile } }, settings, assert.fail),
        /expanded NC export/,
    );
    const dxf = await commands.invoke(
        'batchExport',
        { inputs },
        settings,
        async (_, [job]) => {
            assert.deepEqual(job.args.slice(0, -2), ['batch-export', source, '--format', 'dxf']);
            return { status: 'ok', steps: [], files: [] };
        },
        {
            async parameter(field) {
                assert.notEqual(field.label, 'Target post profile');
                return field.label === 'Export format' ? 'dxf' : 'Auto';
            },
            async output(_, suggested) {
                return suggested;
            },
        },
    );
    assert.equal(dxf.status, 'ok');
});

test('short attached output options require a catalogued command with -o', async (t) => {
    const { cliDestinations } = require('../out/workflow/destinations');
    const { root } = await workspace(t);
    for (const args of [
        ['inspect', 'part.dxf', '-offset'],
        ['unknown', '-offset'],
    ]) {
        const result = await cliDestinations('minicad', args, root);
        assert.deepEqual(result.outputs, []);
    }
    for (const args of [
        ['export', 'part.nc', '-o', 'part.mpf'],
        ['export', 'part.nc', '-o=part.mpf'],
        ['export', 'part.nc', '-opart.mpf'],
    ]) {
        const result = await cliDestinations('egp', args, root);
        assert.deepEqual(
            result.outputs.map((output) => output.path),
            [path.join(root, 'part.mpf')],
        );
    }
});

test('native history repeats prompt for unused paths and keep the original inputs', async (t) => {
    const { root, settings } = await workspace(t);
    const commands = createCommands(builtinPath, commandText);
    const cwd = path.join(root, 'launcher');
    await mkdir(cwd);
    settings.launchers.minicad.cwd = cwd;
    await writeFile(path.join(cwd, 'part.dxf'), 'existing drawing');
    await writeFile(path.join(cwd, 'part-2.cam.json'), 'existing sidecar');
    const expected = path.join(cwd, 'part-3.dxf');
    const prompts = {
        async output(field, suggested) {
            assert.equal(field.kind, 'file');
            assert.equal(suggested, expected);
            return 'part-3.dxf';
        },
    };
    const run = async (_, [job]) => {
        assert.equal(job.overwrite, false);
        assert.equal(job.args.at(-1), 'source.dxf');
        assert.ok(job.args.includes(`--output=${expected}`));
        assert.ok(!job.args.includes('--overwrite'));
        const { outputs } = await planJob(job, settings);
        assert.deepEqual(
            outputs.map((output) => output.path),
            [expected, path.join(cwd, 'part-3.cam.json')],
        );
        return { status: 'ok', steps: [], files: [] };
    };
    const request = { options: { source: 'source.dxf', output: 'part.dxf', overwrite: true } };
    const named = await commands.invoke(
        'minicad.cad.apply',
        { options: { ...request.options, recipe: 'recipe.json' } },
        settings,
        run,
        prompts,
        true,
    );
    assert.equal(named.status, 'ok');
    const raw = {
        args: ['cad', 'apply', '--recipe=recipe.json', '--overwrite', '--output=part.dxf', '--', 'source.dxf'],
    };
    assert.equal((await commands.invoke('runMiniCadCommand', raw, settings, run, prompts, true)).status, 'ok');
    assert.equal(
        (
            await commands.invoke(
                'runMiniCadCommand',
                raw,
                settings,
                assert.fail,
                { output: async () => undefined },
                true,
            )
        ).status,
        'cancelled',
    );
});

test('native history repeats handle implicit batch output and library export positionals', async (t) => {
    const { repeatCliOutputs } = require('../out/workflow/destinations');
    const { root } = await workspace(t);
    await mkdir(path.join(root, 'batch-report'));
    await writeFile(path.join(root, 'library.json'), 'existing library export');
    const batch = await repeatCliOutputs('egp', ['batch', '--', 'input'], root, async (output, suggested) => {
        assert.equal(output.kind, 'directory');
        assert.equal(suggested, path.join(root, 'batch-report-2'));
        return suggested;
    });
    assert.deepEqual(batch, ['batch', `--output-dir=${path.join(root, 'batch-report-2')}`, '--', 'input']);
    const library = ['cam', 'library', '--database', 'tools.sqlite', 'export', '--', 'library.json'];
    const exported = await repeatCliOutputs('minicad', library, root, async (_, suggested) => suggested);
    assert.deepEqual(exported, [...library.slice(0, -1), path.join(root, 'library-2.json')]);
    const help = ['batch', '--help'];
    assert.equal(await repeatCliOutputs('egp', help, root, assert.fail), help);
});

test('configured MiniCAD and EGP launchers take precedence over PATH defaults', async (t) => {
    const { resolveSettings } = require('../out/config/settings');
    t.mock.method(require('../out/minicad/minicadInstallation'), 'findMiniCadInstallation', () => ({}));
    const { root } = await workspace(t);
    const suffix = process.platform === 'win32' ? '.exe' : '';
    const defaults = resolveSettings(root, () => undefined);
    assert.equal(defaults.launchers.minicad.path, `minicad_cli${suffix}`);
    assert.equal(defaults.launchers.egp.path, `easy_gcode_plot_cli${suffix}`);
    const settings = resolveSettings(
        root,
        (key) =>
            ({
                'minicad.cliPath': `./tools/minicad_cli${suffix}`,
                'egp.cliPath': { path: './tools/egp', args: ['-m', 'app'], cwd: '${workspaceFolder}/tools' },
            })[key],
    );
    assert.deepEqual(rawJob('minicad', [], settings).launcher, {
        path: path.join(root, 'tools', `minicad_cli${suffix}`),
        args: undefined,
        cwd: undefined,
    });
    assert.deepEqual(rawJob('egp', [], settings).launcher, {
        path: path.join(root, 'tools', 'egp'),
        args: ['-m', 'app'],
        cwd: path.join(root, 'tools'),
    });
});

test('finds setup executables in LocalAppData without running a registry command', async (t) => {
    const { findMiniCadInstallation } = require('../out/minicad/minicadInstallation');
    const { root } = await workspace(t);
    const directory = path.join(root, 'Programs', 'MiniCAD');
    const cli = path.join(directory, 'minicad_cli', 'minicad_cli.exe');
    const gui = path.join(directory, 'MiniCAD', 'MiniCAD.exe');
    for (const file of [cli, gui]) {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, 'fixture');
    }
    t.mock.method(require('node:child_process'), 'execFileSync', assert.fail);
    assert.deepEqual(findMiniCadInstallation('win32', { LOCALAPPDATA: root, SystemRoot: root }), { cli, gui });
    assert.deepEqual(findMiniCadInstallation('linux', { LOCALAPPDATA: root }), {});
});

test('finds a custom setup directory from its uninstall registration', async (t) => {
    const { findMiniCadInstallation } = require('../out/minicad/minicadInstallation');
    const { root } = await workspace(t);
    const directory = path.join(root, 'MiniCAD установка');
    const cli = path.join(directory, 'minicad_cli', 'minicad_cli.exe');
    const gui = path.join(directory, 'MiniCAD', 'MiniCAD.exe');
    for (const file of [cli, gui]) {
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, 'fixture');
    }
    t.mock.method(require('node:child_process'), 'execFileSync', (command, args, options) => {
        assert.equal(command, path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
        assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
        assert.ok(args[3].includes('{DE77CBC7-9D1B-4573-A319-CEE92338778C}_is1'));
        assert.ok(args[3].includes('UTF8Encoding'));
        assert.equal(options.windowsHide, true);
        assert.equal(options.timeout, 1500);
        return `${directory}\r\n`;
    });
    assert.deepEqual(findMiniCadInstallation('win32', { LOCALAPPDATA: root, SystemRoot: root }), { cli, gui });
});

test('ignores stale registrations, executable directories and unavailable registry access', async (t) => {
    const { findMiniCadInstallation } = require('../out/minicad/minicadInstallation');
    const { root } = await workspace(t);
    const directory = path.join(root, 'Programs', 'MiniCAD');
    await mkdir(path.join(directory, 'minicad_cli', 'minicad_cli.exe'), { recursive: true });
    const query = t.mock.method(require('node:child_process'), 'execFileSync', () => {
        throw new Error('registry not available');
    });
    assert.deepEqual(findMiniCadInstallation('win32', { LOCALAPPDATA: root, SystemRoot: root }), {
        cli: undefined,
        gui: undefined,
    });
    query.mock.mockImplementation(() => `${path.join(root, 'removed')}\r\n`);
    assert.deepEqual(findMiniCadInstallation('win32', { LOCALAPPDATA: root, SystemRoot: root }), {
        cli: undefined,
        gui: undefined,
    });
});

test('uses detected MiniCAD paths for empty settings while preserving explicit launcher objects', (t) => {
    const { resolveSettings } = require('../out/config/settings');
    const detected = {
        cli: path.join(project, 'installed', 'cli.exe'),
        gui: path.join(project, 'installed', 'gui.exe'),
    };
    t.mock.method(require('../out/minicad/minicadInstallation'), 'findMiniCadInstallation', () => detected);
    const defaults = resolveSettings(project, () => undefined);
    assert.deepEqual(defaults.launchers.minicad, { path: detected.cli });
    assert.deepEqual(defaults.gui.minicad, { path: detected.gui });
    const config = {
        'minicad.cliPath': { path: 'python', args: ['cad_cli.py'], cwd: '${workspaceFolder}/source' },
        'minicad.guiPath': '',
    };
    const settings = resolveSettings(project, (key) => config[key]);
    assert.deepEqual(settings.launchers.minicad, {
        path: 'python',
        args: ['cad_cli.py'],
        cwd: path.join(project, 'source'),
    });
    assert.deepEqual(settings.gui.minicad, { path: detected.gui });
    config['minicad.guiPath'] = 'custom-gui';
    t.mock.method(require('../out/minicad/minicadInstallation'), 'findMiniCadInstallation', assert.fail);
    assert.equal(resolveSettings(project, (key) => config[key]).gui.minicad.path, 'custom-gui');
});

test(
    'configured MiniCAD and EGP launchers are available',
    { skip: !(process.env.CADCAM_MINICAD_LAUNCHER || process.env.CADCAM_EGP_LAUNCHER) },
    async () => {
        const { resolveSettings } = require('../out/config/settings');
        const config = {
            'minicad.cliPath': process.env.CADCAM_MINICAD_LAUNCHER,
            'egp.cliPath': process.env.CADCAM_EGP_LAUNCHER,
        };
        const { launchers } = resolveSettings(project, (key) => config[key] && JSON.parse(config[key]));
        for (const [app, { path: executable }] of Object.entries(launchers)) {
            const directories = path.isAbsolute(executable) ? [''] : (process.env.PATH ?? '').split(path.delimiter);
            const names =
                process.platform === 'win32' && !path.extname(executable)
                    ? [`${executable}.com`, `${executable}.exe`]
                    : [executable];
            const candidates = directories.flatMap((directory) => names.map((name) => path.join(directory, name)));
            const available = await Promise.all(
                candidates.map(async (candidate) => {
                    try {
                        await access(candidate, constants.X_OK);
                        return (await stat(candidate)).isFile();
                    } catch {
                        return false;
                    }
                }),
            );
            assert.ok(available.includes(true), `${app}: launcher not found or not executable: ${executable}`);
        }
    },
);

test('progress counts completed jobs and reaches the full job count', async (t) => {
    const { settings } = await workspace(t);
    const completed = [];
    const jobs = [rawJob('egp', ['parse'], settings), rawJob('egp', ['analyze'], settings)];
    const result = await execute(jobs, settings, context(), (_, count) => completed.push(count));
    assert.equal(result.status, 'ok', result.error);
    assert.deepEqual(completed, [0, 1, 1, 2]);
    const failedCounts = [];
    const failed = await execute([jobs[0], rawJob('egp', ['fail'], settings)], settings, context(), (_, count) =>
        failedCounts.push(count),
    );
    assert.equal(failed.status, 'error');
    assert.deepEqual(failedCounts, [0, 1, 1]);
});

test('shipped adapter and preset plans remain usable with workspace path restrictions', async (t) => {
    const { root, settings } = await workspace(t);
    const { operations } = require('../out/workflow/adapters');
    settings.allowedRoots = [root];
    for (const preset of [...operations, ...(await loadPresets(builtinPath))]) {
        const inputs = Object.fromEntries(
            Object.entries(preset.inputs ?? {}).map(([key, field]) => [
                key,
                path.join(root, field.kind === 'directory' ? key : `${key}.${field.extensions?.[0] ?? 'json'}`),
            ]),
        );
        const parameters =
            preset.id === 'extrudeProfiles'
                ? { thickness: '10' }
                : preset.id === 'revolveProfiles'
                  ? { axis: 'X', angle: '180' }
                  : undefined;
        const plan = await preparePreset(preset, settings, { inputs, parameters });
        assert.ok(plan, preset.id);
        for (const job of plan.jobs) {
            await planJob(job, settings);
        }
    }
});

test('all example files match their commands and preset inputs', async (t) => {
    const { resolveSettings } = require('../out/config/settings');
    const { root } = await workspace(t);
    const settings = resolveSettings(project, () => undefined);
    settings.allowedRoots = [fixtures, root];
    const commands = createCommands(builtinPath, commandText);
    const examples = [
        ['plate.json', 'createDrawing', 'actions'],
        ['cam-plate.json', 'generateCamOperations', 'operations', 'plate.json'],
        ['bearing-housing.json', 'create3DModel', 'objects'],
        ['scene-actions.json', 'create3DModel', 'objects'],
    ];
    const filenames = (await readdir(fixtures)).filter((name) => name.endsWith('.json')).sort();
    assert.deepEqual(filenames, [...examples.map(([name]) => name), 'presets.json', 'plate.cam.json'].sort());

    const drawings = new Map();
    for (const [filename, command, field, drawing] of examples) {
        const source = path.join(fixtures, filename);
        const document = JSON.parse(await readFile(source, 'utf8'));
        assert.equal(document.version, 1, filename);
        assert.ok(Array.isArray(document[field]) && document[field].length, filename);
        const inputs = field === 'objects' ? { scene: source } : { recipe: source };
        if (drawing) {
            const { file, layers } = drawings.get(drawing);
            inputs.source = file;
            for (const operation of document.operations) {
                assert.ok(Object.hasOwn(document.tools, operation.tool), `${filename}: missing tool ${operation.tool}`);
                for (const layer of operation.select?.layers ?? []) {
                    assert.ok(layers.has(layer), `${filename}: layer ${layer} missing from ${drawing}`);
                }
            }
        }
        const result = await commands.invoke(
            command,
            { inputs, cwd: fixtures, outputDirectory: path.join(root, filename) },
            settings,
            async (_, jobs) => {
                assert.equal(jobs.length, 1, filename);
                const { job, outputs } = await planJob(jobs[0], settings);
                assert.ok(job.inputs.includes(source), filename);
                const files = outputs.filter(({ sidecar }) => !sidecar).map(({ path }) => path);
                return { status: 'ok', steps: [], files };
            },
        );
        assert.equal(result.files.length, 1, filename);
        if (field === 'actions') {
            const layers = new Set(
                document.actions.filter(({ op }) => op !== 'layer').map(({ layer }) => layer ?? '0'),
            );
            drawings.set(filename, { file: result.files[0], layers });
        }
    }

    const presets = await loadPresets(path.join(fixtures, 'presets.json'));
    assert.ok(presets.length > 0);
    settings.allowedRoots = [project, root];
    settings.workingDirectory = root;
    const examplePrograms = new Set((await readdir(fixtures)).filter((name) => name.endsWith('.nc')));
    for (const preset of presets) {
        const plan = await preparePreset(preset, settings, { outputDirectory: path.join(root, preset.id) });
        const available = new Set(Object.values(plan.resolved.inputs));
        for (const filename of available) {
            assert.ok((await stat(filename)).isFile(), `${preset.id}: ${filename}`);
            if (path.dirname(filename) === fixtures) {
                examplePrograms.delete(path.basename(filename));
            }
        }
        const produced = new Set();
        for (const job of plan.jobs) {
            const { outputs } = await planJob(job, settings);
            for (const input of job.inputs) {
                assert.ok(available.has(input), `${preset.id}: input is unavailable at this step: ${input}`);
            }
            for (const output of outputs) {
                available.add(output.path);
                produced.add(output.path);
            }
        }
        for (const filename of Object.values(plan.resolved.outputs)) {
            assert.ok(produced.has(filename), `${preset.id}: no step produces ${filename}`);
        }
    }
    assert.deepEqual([...examplePrograms], [], 'NC examples without a scenario');
});

test('EGP turning trace retains a nonzero physical arc center and requires unanimous mode metadata', () => {
    const { traceLanguage } = require('../out/preview/trace/previewTrace');
    const motion = {
        move: 3,
        start_x: 30,
        start_y: 0,
        start_z: 0,
        end_x: 20,
        end_y: 0,
        end_z: -5,
        x_scale: 0.5,
        arc: { center: [10, 0, 0], radius: 5, plane: 18, sweep: Math.PI / 2, clockwise: true },
    };
    assert.equal(traceLanguage({ motions: [motion] }), 'fanuc_turn');
    assert.equal(traceLanguage({ motions: [motion, { ...motion, x_scale: 1 }] }), undefined);
    assert.equal(traceLanguage({ motions: [] }), undefined);
    const cut = new Float64Array(previewTrace({ motions: [motion] }).cutting);
    const expected = Math.sqrt(12.5);
    assert.ok(
        Array.from({ length: cut.length / 3 }, (_, i) => cut.slice(i * 3, i * 3 + 3)).some(
            ([x, y, z]) => Math.abs(x - 10 - expected) < 1e-8 && y === 0 && Math.abs(z + expected) < 1e-8,
        ),
    );
    assert.deepEqual([...cut.slice(-3)], [10, 0, -5]);
    assert.throws(() => previewTrace({ motions: [{ ...motion, move: 4 }] }), /invalid trajectory/);
});

test('Native arguments reject alias collisions and positional overrides', () => {
    const { nativeCommand, nativeArgv } = require('../out/commands/nativeCommands');
    const trace = nativeCommand('egp.trace');
    assert.throws(() => nativeArgv(trace, { output: 'A.json', o: 'B.json' }), /more than once/);
    assert.throws(() => nativeArgv(trace, { file: 'A.nc' }, ['B.nc']), /more than once/);
});

test('empty native option arrays do not emit empty or bare flags', () => {
    const { nativeCommand, nativeArgv } = require('../out/commands/nativeCommands');
    const command = nativeCommand('egp.trace');
    assert.deepEqual(
        nativeArgv(command, { output: [], unknown: [] }, ['file.nc']),
        nativeArgv(command, {}, ['file.nc']),
    );
});

test('CNC ZIP reader validates BOM manifest, every member CRC and member uniqueness', () => {
    const { crc32 } = require('node:zlib');
    const { readCncProject, readCncDrawing } = require('../out/minicad/zip');
    const entries = [
        ['manifest.json', '\uFEFF{"schema":"minicad.cnc","version":1,"units":"mm"}'],
        ['drawing.dxf', 'drawing'],
        ['cam.json', '{}'],
    ];
    function archive(members, badCrc = false, { streamed = false, zip64 = false, signature = true } = {}) {
        const local = [],
            central = [];
        let offset = 0;
        for (const [name, content] of members) {
            const n = Buffer.from(name),
                data = Buffer.from(content);
            const crc = (crc32(data) ^ (badCrc && name === 'cam.json' ? 1 : 0)) >>> 0;
            const l = Buffer.alloc(30),
                c = Buffer.alloc(46);
            l.writeUInt32LE(0x04034b50);
            l.writeUInt16LE(zip64 ? 45 : 20, 4);
            l.writeUInt16LE(streamed ? 8 : 0, 6);
            l.writeUInt32LE(streamed ? 0 : crc, 14);
            const size = zip64 ? 0xffffffff : streamed ? 0 : data.length;
            l.writeUInt32LE(size, 18);
            l.writeUInt32LE(size, 22);
            l.writeUInt16LE(n.length, 26);
            const extra = Buffer.alloc(zip64 ? 20 : 0);
            if (zip64) {
                extra.writeUInt16LE(1);
                extra.writeUInt16LE(16, 2);
                extra.writeBigUInt64LE(BigInt(streamed ? 0 : data.length), 4);
                extra.writeBigUInt64LE(BigInt(streamed ? 0 : data.length), 12);
                l.writeUInt16LE(extra.length, 28);
            }
            const descriptor = Buffer.alloc(streamed ? (signature ? 4 : 0) + (zip64 ? 20 : 12) : 0);
            if (streamed) {
                const start = signature ? 4 : 0;
                if (signature) descriptor.writeUInt32LE(0x08074b50);
                descriptor.writeUInt32LE(crc, start);
                if (zip64) {
                    descriptor.writeBigUInt64LE(BigInt(data.length), start + 4);
                    descriptor.writeBigUInt64LE(BigInt(data.length), start + 12);
                } else {
                    descriptor.writeUInt32LE(data.length, start + 4);
                    descriptor.writeUInt32LE(data.length, start + 8);
                }
            }
            c.writeUInt32LE(0x02014b50);
            c.writeUInt16LE(zip64 ? 45 : 20, 4);
            c.writeUInt16LE(zip64 ? 45 : 20, 6);
            c.writeUInt16LE(streamed ? 8 : 0, 8);
            c.writeUInt32LE(crc, 16);
            c.writeUInt32LE(data.length, 20);
            c.writeUInt32LE(data.length, 24);
            c.writeUInt16LE(n.length, 28);
            c.writeUInt32LE(offset, 42);
            local.push(l, n, extra, data, descriptor);
            central.push(c, n);
            offset += l.length + n.length + extra.length + data.length + descriptor.length;
        }
        const directory = Buffer.concat(central),
            end = Buffer.alloc(22);
        end.writeUInt32LE(0x06054b50);
        end.writeUInt16LE(members.length, 8);
        end.writeUInt16LE(members.length, 10);
        end.writeUInt32LE(directory.length, 12);
        end.writeUInt32LE(offset, 16);
        return Buffer.concat([...local, directory, end]);
    }
    const valid = archive(entries);
    assert.equal(readCncProject(valid).cam.toString(), '{}');
    assert.equal(readCncDrawing(valid).toString(), 'drawing');
    for (const offset of [14, 18, 22]) {
        const damaged = Buffer.from(valid);
        damaged.writeUInt32LE((damaged.readUInt32LE(offset) ^ 1) >>> 0, offset);
        assert.throws(() => readCncProject(damaged), /local header disagrees/);
    }
    for (const zip64 of [false, true]) {
        assert.equal(readCncDrawing(archive(entries, false, { zip64 })).toString(), 'drawing');
        for (const signature of [false, true]) {
            const streamed = archive(entries, false, { streamed: true, zip64, signature });
            assert.equal(readCncDrawing(streamed).toString(), 'drawing');
            const descriptor =
                30 + Buffer.byteLength(entries[0][0]) + (zip64 ? 20 : 0) + Buffer.byteLength(entries[0][1]);
            streamed[descriptor + (signature ? 4 : 0)] ^= 1;
            assert.throws(() => readCncDrawing(streamed), /data descriptor disagrees/);
        }
    }
    assert.throws(() => readCncDrawing(archive(entries, true)), /CRC mismatch: cam.json/);
    assert.throws(() => readCncProject(archive([...entries, entries[1]])), /Duplicate ZIP entry/);
    assert.throws(() => readCncProject(archive(entries.slice(0, 2))), /Invalid CNC project members/);
    assert.throws(() => readCncProject(valid.subarray(0, -1)), /end of central directory/);
});

test('EGP trace rejects invalid or conflicting scale metadata even with an explicit mode', () => {
    const motion = { move: 1, start_x: 1, start_y: 0, start_z: 0, end_x: 2, end_y: 0, end_z: 0, x_scale: 1 };
    for (const x_scale of [0, -1, 2, undefined, NaN, 0.5]) {
        assert.throws(() => previewTrace({ motions: [{ ...motion, x_scale }] }, false), /invalid trajectory/);
    }
    assert.throws(() => previewTrace({ motions: [motion, { ...motion, x_scale: 0.5 }] }), /invalid trajectory/);
    assert.doesNotThrow(() => previewTrace({ motions: [{ ...motion, x_scale: 0.5 }] }, true));
});

test('EGP trace rejects inconsistent arc radius, sweep and normal', () => {
    const motion = {
        move: 3,
        start_x: 1,
        start_y: 0,
        start_z: 0,
        end_x: 0,
        end_y: 1,
        end_z: 0,
        x_scale: 1,
        arc: { center: [0, 0, 0], radius: 1, plane: 17, sweep: Math.PI / 2, clockwise: false },
    };
    assert.doesNotThrow(() => previewTrace({ motions: [motion] }, false));
    assert.throws(() => previewTrace({ motions: [{ ...motion, end_x: 20, end_y: 20 }] }), /invalid trajectory/);
    for (const fields of [{ sweep: Math.PI }, { radius: 2 }, { normal: [0, 0, 2] }, { clockwise: true }]) {
        assert.throws(
            () => previewTrace({ motions: [{ ...motion, arc: { ...motion.arc, ...fields } }] }),
            /invalid trajectory/,
        );
    }
});

test('EGP arc sampling bounds chord error and rejects an arc exceeding the segment limit', () => {
    const radius = 100000;
    const motion = {
        move: 3,
        start_x: radius,
        start_y: 0,
        start_z: 0,
        end_x: 0,
        end_y: radius,
        end_z: 0,
        x_scale: 1,
        arc: { center: [0, 0, 0], radius, plane: 17, sweep: Math.PI / 2, clockwise: false },
    };
    const cut = new Float64Array(previewTrace({ motions: [motion] }, false).cutting);
    for (let i = 0; i < cut.length; i += 6) {
        const x = (cut[i] + cut[i + 3]) / 2;
        const y = (cut[i + 1] + cut[i + 4]) / 2;
        assert.ok(radius - Math.hypot(x, y) <= 0.01 + 1e-8);
    }
    const large = 1e12;
    assert.throws(
        () =>
            previewTrace({
                motions: [{ ...motion, start_x: large, end_y: large, arc: { ...motion.arc, radius: large } }],
            }),
        /trajectory that is too large/,
    );
});

test('drawing-cam discovery examples run through the existing restricted command executor (fake CLI)', async (t) => {
    const { root, settings } = await workspace(t);
    settings.allowedRoots = [root];
    const commands = createCommands(builtinPath, commandText);
    const catalog = await commands.list(settings, { workflow: 'drawing-cam' });
    const [inspect, agentRequest, postprocess] = catalog.requests;
    assert.equal(agentRequest.tool, 'cadcam_generate_cam');
    assert.equal(agentRequest.checks.length, 1);
    const generate = {
        command: 'generateCamOperations',
        inputs: { source: inspect.options.source, recipe: 'part.recipe.json' },
        outputs: { result: agentRequest.output },
    };
    await writeFile(path.join(root, inspect.options.source), 'test drawing placeholder');
    const run = (request) =>
        commands.invoke(request.command, request, settings, (_name, jobs, directory) =>
            execute(jobs, settings, context(), undefined, directory),
        );
    const inspected = await run(inspect);
    assert.equal(inspected.status, 'ok', inspected.error);
    assert.deepEqual(inspected.steps[0].args, ['inspect', '--json', '--geometry', '--', 'part.dxf']);
    assert.deepEqual(inspected.files, []);
    const { forAgent } = require('../out/workflow/agentResult');
    const handles = forAgent(inspected).steps[0].report.contour_details[0].handles;
    assert.deepEqual(handles, ['71']);
    // Test fixture only; real machining values must be confirmed before saving a recipe.
    const recipe = {
        version: 1,
        setup: { machine: 'milling', name: 'O2001', wcs: 'G54', lcs: 'wcs', stock: [0, 20, 0, 10, -3, 0] },
        tools: { endmill: { tool: 1, diameter: 4, speed: 6000, feed: 400, plunge: 100 } },
        operations: [
            {
                kind: 'contour',
                name: 'Outside',
                tool: 'endmill',
                select: { handles },
                parameters: { bottom: -2, side: 'outside' },
            },
        ],
    };
    await writeFile(path.join(root, generate.inputs.recipe), JSON.stringify(recipe));
    const generated = await run(generate);
    assert.equal(generated.status, 'ok', generated.error);
    assert.deepEqual(generated.files, [path.join(root, generate.outputs.result)]);
    const posted = await run(postprocess);
    assert.equal(posted.status, 'ok', posted.error);
    assert.deepEqual(posted.files, [path.join(root, postprocess.outputs.result)]);
    assert.ok(posted.steps[0].args.includes('fanuc'));
    const verified = await run(catalog.verification.request);
    assert.equal(verified.status, 'ok', verified.error);
    assert.equal(verified.steps.at(-1).simulation.verdict, 'passed');
    assert.ok(verified.files.some((file) => path.basename(file) === 'simulation-report.json'));
    assert.deepEqual(JSON.parse(await readFile(path.join(root, generate.inputs.recipe), 'utf8')), recipe);
});

test('workflow observer receives completed files before the next job, not failed outputs', async (t) => {
    const { root, settings } = await workspace(t);
    const first = path.join(root, 'first.dxf');
    const second = path.join(root, 'second.dxf');
    const events = [];
    const jobs = [
        rawJob('minicad', ['cad', 'apply', '--new', '--recipe', path.join(root, 'recipe.json'), '-o', first], settings),
        rawJob(
            'minicad',
            ['cad', 'apply', '--new', '--recipe', path.join(root, 'recipe.json'), '-o', second],
            settings,
        ),
    ];
    await writeFile(path.join(root, 'recipe.json'), '{}');
    const result = await execute(jobs, settings, context(), undefined, undefined, {
        async beforeJob(job) {
            events.push(['before', job.args.at(-1)]);
        },
        async afterJob(files) {
            for (const file of files) await stat(file);
            events.push(['after', files]);
        },
    });
    assert.equal(result.status, 'ok', result.error);
    assert.deepEqual(events, [
        ['before', first],
        ['after', [first]],
        ['before', second],
        ['after', [second]],
    ]);
    let notified = false;
    const failed = await execute([rawJob('minicad', ['fail'], settings)], settings, context(), undefined, undefined, {
        async afterJob() {
            notified = true;
        },
    });
    assert.equal(failed.status, 'error');
    assert.equal(notified, false);
});

test('recipe playback waits for frame acknowledgements and closing stops only playback', async () => {
    const { playFrames } = require('../out/recipeEditor/playback');
    const { EventEmitter } = require('node:events');
    const events = new EventEmitter();
    const sent = [];
    const listen = (event, handler) => {
        events.on(event, handler);
        return { dispose: () => events.off(event, handler) };
    };
    const panel = {
        webview: {
            set html(_html) {
                queueMicrotask(() => events.emit('message', { type: 'ready' }));
            },
            onDidReceiveMessage: (handler) => listen('message', handler),
            postMessage: async (frame) => {
                sent.push(frame);
                return true;
            },
        },
        onDidDispose: (handler) => listen('close', handler),
        dispose: () => events.emit('close'),
    };
    const controller = new AbortController();
    const task = playFrames(panel, 'html', { type: 'init' }, controller.signal, async (emit) => {
        await emit({ type: 'loaded' });
        await emit({ type: 'loaded' });
    });
    await delay(0);
    assert.equal(sent.length, 1);
    events.emit('message', { type: 'live-rendered', id: 99 });
    await delay(0);
    assert.equal(sent.length, 1);
    events.emit('message', { type: 'live-rendered', id: sent[0].liveFrame });
    await delay(0);
    assert.equal(sent.length, 2);
    panel.dispose();
    await task;
    assert.equal(sent.length, 2);
    assert.equal(controller.signal.aborted, false);
});

test('EGP trace maps repeats to the same one-based editor line', () => {
    const m = {
        move: 1,
        x_scale: 1,
        start_x: 0,
        start_y: 0,
        start_z: 0,
        end_x: 1,
        end_y: 0,
        end_z: 0,
        source_block: 3,
    };
    const trace = previewTrace({ motions: [m, { ...m, move: 0, source_block: 4 }, m] });
    assert.deepEqual([...new Uint32Array(trace.lines)], [4, 5, 4]);
    const boundary = previewTrace({
        motions: [0xfffffffe, 0xffffffff, 0x100000000].map((source_block) => ({ ...m, source_block })),
    });
    assert.deepEqual([...new Uint32Array(boundary.lines)], [0xffffffff, 0, 0]);
    assert.deepEqual([...new Uint32Array(trace.progress)], [0, 0, 0, 2, 2, 2, 2, 4]);
});

test('EGP lexical motion colors preserve dialect and ignore comments', () => {
    const { ncTokens } = require('../out/nc/ncSyntax');
    assert.equal(ncTokens('G01X10 (G02)', 'nc', 0).motion, 1);
    assert.equal(ncTokens('G03 X1 ;G0', 'mpf', 1).motion, 2);
    assert.equal(ncTokens('12 L X+1 FMAX', 'h', 2).motion, 0);
    assert.equal(ncTokens('13 CC X+1 Y+1', 'h', 0).motion, 2);
    for (const dialect of ['mpf', 'spf']) {
        const cycle = ncTokens('CYCLE81(10,0,2,-15) ;G00', dialect, 1);
        assert.equal(cycle.ranges[0][0], 5);
        assert.equal(cycle.ranges.filter(([kind]) => kind === 3).length, 1);
        assert.equal(cycle.ranges.at(-1)[1], 20);
        assert.equal(cycle.motion, 1);
    }
    const incomplete = ncTokens('G01 X10 (G00 X20', 'nc', 0);
    assert.equal(incomplete.motion, 1);
    assert.deepEqual(incomplete.ranges.at(-1), [3, 8, 16]);
});

test(
    'MiniCAD CLI pocket on a cylinder passes through the extension to EGP',
    {
        skip: !process.env.CADCAM_MINICAD_PYTHON || !process.env.CADCAM_EGP_PYTHON,
    },
    async (t) => {
        const dir = await mkdtemp(path.join(os.tmpdir(), 'cadcam-live-'));
        t.after(() => rm(dir, { recursive: true, force: true }));
        const cli = (python, entry, ...args) => {
            const run = spawnSync(python, [path.resolve(path.dirname(python), '..', '..', entry), ...args], {
                cwd: dir,
                encoding: 'utf8',
                timeout: 120000,
            });
            assert.equal(run.status, 0, run.stderr || run.stdout || String(run.error));
            return run.stdout;
        };
        const mini = (...args) => JSON.parse(cli(process.env.CADCAM_MINICAD_PYTHON, 'cad_cli.py', ...args, '--json'));
        const egp = (...args) => cli(process.env.CADCAM_EGP_PYTHON, 'cli_main.py', ...args);
        const recipe = JSON.parse(await readFile(path.join(fixtures, 'cam-plate.json'), 'utf8'));
        recipe.operations = recipe.operations.filter(({ kind }) => kind === 'pocket');
        delete recipe.setup.stock;
        recipe.setup.milling_cylinder = [100, 50, 120, -10, 0];
        await writeFile(path.join(dir, 'recipe.json'), JSON.stringify(recipe));
        mini('cad', 'apply', '--new', '--recipe', path.join(fixtures, 'plate.json'), '-o', 'part.dxf');
        mini('cam', 'generate', 'part.dxf', '--recipe', 'recipe.json', '-o', 'part.cnc');
        mini('cam', 'postprocess', 'part.cnc', '-o', 'part.nc');
        const report = mini('cam', 'list', 'part.cnc', '--summary');
        await require('../out/egp/simulation').writeSimulationBundle(
            report,
            path.join(dir, 'part.nc'),
            path.join(dir, 'simulation.json'),
        );
        const bundle = JSON.parse(
            egp('catalog', '--resource', 'simulation', '--action', 'validate', '--bundle', 'simulation.json'),
        );
        assert.deepEqual(bundle.milling_cylinder, recipe.setup.milling_cylinder);
        assert.equal(bundle.tools.T1.diameter, 4);
        egp('trace', 'part.nc', '--bundle', 'simulation.json', '-o', 'trace.json');
        const trace = previewTrace(JSON.parse(await readFile(path.join(dir, 'trace.json'), 'utf8')));
        assert.ok(trace.complete && trace.cutting.byteLength && new Uint32Array(trace.lines).some(Boolean));
    },
);

test(
    'native MiniCAD turning project reaches a completed EGP stock verification',
    {
        skip:
            !process.env.CADCAM_MINICAD_SOURCE ||
            !process.env.CADCAM_MINICAD_LAUNCHER ||
            !process.env.CADCAM_EGP_LAUNCHER,
    },
    async (t) => {
        const { root, settings } = await workspace(t);
        const source = path.join(root, 'lathe.cnc');
        await writeFile(source, await readFile(path.join(process.env.CADCAM_MINICAD_SOURCE, 'examples', 'lathe.cnc')));
        settings.launchers.minicad = JSON.parse(process.env.CADCAM_MINICAD_LAUNCHER);
        settings.launchers.egp = JSON.parse(process.env.CADCAM_EGP_LAUNCHER);
        const preset = (await loadPresets(builtinPath)).find((item) => item.id === 'minicad-to-simulation');
        const plan = await preparePreset(preset, settings, { inputs: { project: source } });
        const result = await execute(plan.jobs, settings, context());
        assert.equal(result.steps.length, 3, result.error);
        const step = result.steps[2];
        const report = JSON.parse(await readFile(path.join(plan.directory, 'simulation-report.json'), 'utf8'));
        assert.equal(report.dialect, 'fanuc_turn');
        assert.deepEqual(step.report, report);
        assert.equal(step.simulation.completion, 'complete');
        assert.equal(report.analysis.ok, true);
        assert.equal(report.stock.model, 'axisymmetric_turning');
        assert.equal(report.stock.motionsProcessed, report.analysis.motionCount);
        assert.ok(report.stock.remainingVolumeMm3 > 0);
        assert.equal(result.status, report.verdict === 'passed' ? 'ok' : 'error');
    },
);

test('PDF export separates ESKD sheet details and dash-dot axes before model scaling', async () => {
    const { splitPdfLayers } = await import('../out/preview/pdfjs/pdf-dxf-layers.mjs');
    const line = (x, y, u, v) => ({
        points: [
            { x, y },
            { x: u, y: v },
        ],
        lineWidth: 0.18,
    });
    const mask = {
        filled: true,
        fillColor: '#ffffff',
        color: '#ffffff',
        points: [
            { x: 50, y: 90 },
            { x: 70, y: 90 },
            { x: 70, y: 97 },
            { x: 50, y: 97 },
            { x: 50, y: 90 },
        ],
    };
    const content = {
        paperSize: { width: 210, height: 297 },
        subpaths: [
            line(20, 60, 205, 60),
            line(205, 5, 205, 292),
            line(80, 5, 80, 60),
            line(40, 100, 48, 100),
            line(49, 100, 50, 100),
            line(51, 100, 59, 100),
            line(50, 150, 70, 150),
            mask,
            { ...mask, color: '#000000' },
        ],
    };
    const labels = [
        { text: 'R10', position: { x: 52, y: 91 }, height: 5, rotation: 0 },
        { text: '1', position: { x: 180, y: 22 }, height: 3, rotation: 0 },
    ];
    const result = splitPdfLayers(content, labels, []);
    assert.deepEqual(
        result.subpaths.map((p) => p.layerName),
        [
            'PDF_TITLE_BLOCK',
            'PDF_FRAME',
            'PDF_TITLE_BLOCK',
            'PDF_CENTERLINES',
            'PDF_CENTERLINES',
            'PDF_CENTERLINES',
            'PDF_GEOMETRY',
            'PDF_GEOMETRY',
        ],
    );
    assert.deepEqual(
        result.labels.map((p) => p.layerName),
        ['PDF_DIMENSIONS', 'PDF_TITLE_BLOCK'],
    );
    assert.equal(
        splitPdfLayers({ ...content, paperSize: undefined }, labels, []).subpaths[0].layerName,
        'PDF_GEOMETRY',
    );
});

test('custom drawing font folder overrides bundled files and keeps bundled fallback', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam fonts '));
    t.after(() => rm(root, { recursive: true, force: true }));
    const custom = path.join(root, 'custom-fonts');
    const bundled = path.join(project, 'resources', 'fonts');
    await mkdir(custom);
    await writeFile(path.join(custom, 'lc_opengost-ar.lff'), await readFile(path.join(bundled, 'lc_opengost-ar.lff')));
    await writeFile(path.join(custom, 'ignore.txt'), 'not a font');
    const config = {
        get: (key) => (key === 'fontsPath' ? '${workspaceFolder}/custom-fonts' : undefined),
    };
    const file = (fsPath) => ({ fsPath, toString: () => fsPath });
    const workspaceFolder = { uri: file(root) };
    const vscode = {
        Uri: { file, joinPath: (base, ...names) => file(path.join(base.fsPath, ...names)) },
        workspace: {
            getConfiguration: () => config,
            getWorkspaceFolder: () => workspaceFolder,
            workspaceFolders: [workspaceFolder],
        },
    };
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function (name, ...args) {
        return name === 'vscode' ? vscode : load.call(this, name, ...args);
    };
    let fonts;
    try {
        fonts = require('../out/preview/editor/drawingFonts');
    } finally {
        Module._load = load;
    }
    const extension = file(project);
    const directories = fonts.drawingFontDirectories(extension, file(path.join(root, 'drawing.dxf')));
    assert.deepEqual(
        directories.map((directory) => directory.fsPath),
        [custom, bundled],
    );
    const urls = JSON.parse(
        decodeURIComponent(await fonts.drawingFontUrls({ asWebviewUri: (uri) => uri.toString() }, directories)),
    );
    const fontsByName = new Map(urls);
    assert.equal(fontsByName.get('lc_opengost-ar.lff'), path.join(custom, 'lc_opengost-ar.lff'));
    assert.equal(fontsByName.get('lc_opengost-br.lff'), path.join(bundled, 'lc_opengost-br.lff'));
    assert.ok(!fontsByName.has('ignore.txt'));
});

test('PDF GOST font loading uses a custom folder and tolerates missing folders', async (t) => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam fonts '));
    t.after(() => rm(root, { recursive: true, force: true }));
    const custom = path.join(root, 'custom-fonts');
    await mkdir(custom);
    await writeFile(
        path.join(custom, 'lc_opengost-ar.lff'),
        await readFile(path.join(project, 'resources', 'fonts', 'lc_opengost-ar.lff')),
    );
    const { loadGostFont } = await import('../out/preview/pdfjs/pdf-gost.mjs');
    const font = await loadGostFont('GOST_AU', [custom]);
    assert.ok(font);
    try {
        assert.ok(font.getCharShape(65, 1));
    } finally {
        font.release();
    }
    assert.equal(await loadGostFont('GOST_AU', [path.join(root, 'missing')]), undefined);
});

test('PDF export and preview share the packaged GOST fonts for diameter and tolerance glyphs', async () => {
    const { ShxFont } = await import('@mlightcad/shx-parser');
    const { gostLayout } = await import('../out/preview/pdfjs/pdf-gost.mjs');
    const { libreCadFont } = await import('../src/recipeEditor/drawing-editor/geometry/lff.js');
    const { fontAliases } = await import('../src/recipeEditor/drawing-editor/geometry/font-programs.js');
    for (const type of ['a', 'b']) {
        const name = 'lc_opengost-' + type + 'r.lff';
        const shx = 'gost_' + type + 'u.shx';
        assert.ok(fontAliases(name, new Set()).includes(shx));
        assert.ok(!fontAliases(name, new Set([shx])).includes(shx));
        const font = new ShxFont(libreCadFont(await readFile(path.join(project, 'resources/fonts', name))));
        try {
            const run = { text: '\u220530\u00b10,1', width: 20, rotation: 0, position: { x: 0, y: 0 } };
            assert.ok(gostLayout(font, run, 5, 1, 0, false).widthFactor > 0);
            const { lines } = gostLayout(font, run, 5, 1, 0, true);
            assert.ok(lines.length >= run.text.length);
            assert.ok(lines.flat().every(({ x, y }) => x >= 0 && x <= 20 && Number.isFinite(y)));
        } finally {
            font.release();
        }
    }
});

test('batch overwrite excludes untouched files and counts a nested report once', async (t) => {
    const { root, settings } = await workspace(t);
    const dir = path.join(root, 'batch');
    await mkdir(dir);
    await writeFile(path.join(dir, 'old.dxf'), 'old');
    const args = ['batch', '--overwrite', '--output=batch'];
    const job = rawJob('minicad', args, settings);
    const empty = await execute([job], settings, context());
    assert.equal(empty.steps[0].exitCode, 0);
    assert.equal(empty.status, 'error');
    assert.deepEqual(empty.files, []);
    const report = path.join(dir, 'report.json');
    const updated = await execute(
        [
            {
                ...job,
                args: [...args, '--report', report],
                launcher: {
                    path: process.execPath,
                    args: ['-e', 'require("fs").writeFileSync("batch/report.json","{}")', '--'],
                },
            },
        ],
        settings,
        context(),
    );
    assert.equal(updated.status, 'ok', updated.error);
    assert.deepEqual(updated.files, [dir, report]);
});

test('existing SQLite scenarios remain writable after a failed import', async (t) => {
    const { root, settings } = await workspace(t);
    const { saveUserPreset, loadUserPresets } = require('../out/recipes/recipeStore');
    const originalWarn = console.warn;
    let warnings = 0;
    console.warn = () => {
        warnings++;
    };
    t.after(() => {
        console.warn = originalWarn;
    });
    const preset = { id: 'one', name: 'First', steps: [] };
    await saveUserPreset(settings, preset);
    settings.presetsPath = path.join(root, 'invalid.json');
    await writeFile(settings.presetsPath, '{');
    await saveUserPreset(settings, { ...preset, name: 'Second' }, true);
    assert.equal((await loadUserPresets(settings))[0].name, 'Second');
    assert.equal(warnings, 2);
});

test('oversize geometry remains structured and can be paged by layer, type and handle', async (t) => {
    const { root } = await workspace(t);
    const { forAgent, readAgentReport } = require('../out/workflow/agentResult');
    const contour_details = Array.from({ length: 3000 }, (_, i) => ({
        handles: [i.toString(16)],
        layer: i % 2 ? 'A' : 'B',
        type: 'LINE',
        bbox: [i, 0, i + 1, 1],
        label: 'geometry',
    }));
    const report = { contour_details };
    const result = forAgent(
        {
            status: 'ok',
            files: [],
            steps: [{ app: 'minicad', args: [], exitCode: 0, signal: null, stdout: '', stderr: '', report }],
        },
        root,
    );
    const reference = result.steps[0].report;
    try {
        assert.equal(reference.collections[0].count, 3000);
        const page = readAgentReport(
            {
                reportId: reference.reportId,
                path: '/contour_details',
                layer: 'A',
                type: 'LINE',
                offset: '100',
                limit: '10',
                properties: 'handles,bbox',
            },
            root,
        );
        assert.equal(page.total, 1500);
        assert.equal(page.items.length, 10);
        assert.equal(page.nextOffset, 110);
        assert.deepEqual(page.items[0].handles, ['c9']);
        assert.deepEqual(
            readAgentReport({ reportId: reference.reportId, path: '/contour_details', handle: 'c9' }, root).items[0],
            contour_details[201],
        );
    } finally {
        require('node:fs').unlinkSync(reference.file);
    }
});

test('offline PDF example preserves text and six holes at scale 1:1', async (t) => {
    const { root } = await workspace(t);
    const file = path.join(fixtures, 'plate.pdf');
    const signal = new AbortController().signal;
    const page = await inspectPdf(project, file, 1, signal);
    assert.deepEqual(page.paperSizeMm, [297, 210]);
    assert.match(page.text, /MOUNTING PLATE/);
    const result = await convertPdfToDxf(project, file, path.join(root, 'plate-from-pdf.dxf'), 1, 1, signal);
    assert.equal(result.geometry.circle, 6);
    assert.equal(result.textEntities, 23);
    assert.match(page.text, /4 x Ø10/);
    assert.match(page.text, /2 x Ø6/);
    assert.ok(result.layerCounts.PDF_DIMENSIONS > 0);
});

test('report pagination stops at the UTF-8 byte limit and still counts later matches', async (t) => {
    const { root } = await workspace(t);
    const { readAgentReport } = require('../out/workflow/agentResult');
    const reportId = require('node:crypto').randomUUID();
    const rows = Array.from({ length: 10 }, (_, i) => ({ layer: i % 2 ? 'A' : 'B', i, title: 'Я'.repeat(15000) }));
    require('node:fs').writeFileSync(require('node:path').join(root, reportId + '.json'), JSON.stringify(rows));
    const query = { reportId, layer: 'A' };
    const page = readAgentReport(query, root);
    assert.equal(page.total, 5);
    assert.equal(page.nextOffset, 2);
    assert.deepEqual(page.items, [rows[1], rows[3]]);
    assert.deepEqual(readAgentReport({ ...query, offset: '2' }, root).items, [rows[5], rows[7]]);
    assert.equal(readAgentReport({ ...query, properties: 'i' }, root).nextOffset, null);
});

test('native capture separates diagnostics from JSON and rejects incomplete oversized reports', () => {
    const { ProcessCapture } = require('../out/runtime/processCapture');
    const capture = new ProcessCapture(4, 16);
    capture.appendOutput('\uFEFF ');
    capture.appendOutput('{"x":1}');
    capture.appendError('1234');
    capture.appendError('5');
    const result = capture.result(false);
    assert.deepEqual(result.report, { x: 1 });
    assert.match(result.stdout, /stdout capture truncated/);
    assert.equal(result.stderr, '1234\n[stderr capture truncated]\n');
    capture.appendOutput(' '.repeat(20));
    assert.throws(() => capture.result(false), /capture limit/);
    assert.equal(capture.result(true).report, undefined);
});
