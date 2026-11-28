const assert = require('node:assert/strict');
const { access, mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { execute, preparePreset, rawJob } = require('../out/workflow');
const { loadPresets, parsePresets } = require('../out/presets');

const project = path.resolve(__dirname, '..');
const fixtures = path.join(project, 'examples');

async function workspace(t) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam test '));
    t.after(() => rm(root, { recursive: true, force: true }));
    const fake = path.join(root, 'cli.cjs');
    await writeFile(
        fake,
        [
            'const fs = require("node:fs");',
            'const [action, ...args] = process.argv.slice(2);',
            'if (action === "fail") { process.stderr.write("specific CLI error"); process.exit(2); }',
            'if (action === "wait") { console.log("ready"); setInterval(() => {}, 1000); }',
            'const output = args.indexOf("-o");',
            'if (output !== -1) { fs.writeFileSync(args[output + 1], JSON.stringify(args)); }',
            'if (action === "cam" && args[0] === "postprocess") {',
            '    if (args.includes("--json")) console.log(JSON.stringify({ source: args.at(-1), files: [args[output + 1]] }));',
            '    process.exit(0);',
            '}',
            'if (action === "cam" && args[0] === "list") {',
            '    console.log(JSON.stringify({ setup: { machine: "milling", lcs: "wcs", wcs: "G54", stock: [0, 1, 0, 1, -1, 0] },',
            '        operations: [{ lcs: "wcs", parameters: { tool: 1 } }], tools: [{ number: 1, type: "mill_flat" }] }));',
            '    process.exit(0);',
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

test('passes each argument unchanged and returns stdout JSON and output paths', async (t) => {
    const { root, settings } = await workspace(t);
    const output = path.join(root, 'отчёт с пробелом.json');
    const input = '$(echo shell) & literal; %TEMP%';
    const result = await execute([rawJob('egp', ['analyze', input, '-o', output], settings)], settings, context());
    assert.equal(result.status, 'ok', result.error);
    assert.deepEqual(result.files, [output]);
    assert.deepEqual(result.steps[0].report.args, [input, '-o', output]);
});

test('refuses an existing destination or DXF sidecar before starting the CLI', async (t) => {
    const { root, settings } = await workspace(t);
    const source = path.join(root, 'original.dxf');
    const sidecar = path.join(root, 'result.cam.json');
    await writeFile(source, 'original geometry');
    await writeFile(sidecar, 'existing CAM');
    for (const destination of [source, path.join(root, 'result.dxf')]) {
        const result = await execute(
            [rawJob('minicad', ['dimension', source, '-o', destination], settings)],
            settings,
            context(),
        );
        assert.equal(result.status, 'error');
        assert.equal(result.steps.length, 0);
        assert.match(result.error, /already exists/);
    }
    assert.equal(await readFile(sidecar, 'utf8'), 'existing CAM');
    assert.equal(await readFile(source, 'utf8'), 'original geometry');
});

test('protects batch input trees and rejects implicit batch destinations', async (t) => {
    const { root, settings } = await workspace(t);
    const source = path.join(root, 'inputs');
    await mkdir(source);
    for (const flags of [[], ['--output-dir', path.join(source, 'generated')]]) {
        const result = await execute([rawJob('egp', ['batch', source, ...flags], settings)], settings, context());
        assert.equal(result.status, 'error');
        assert.equal(result.steps.length, 0);
        assert.match(result.error, /batch result directory|outside the input tree/);
    }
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
    assert.deepEqual(accepted.steps[1].args, ['cam', 'list', '--json', '--units=4', '--', path.basename(source)]);
    assert.ok(accepted.files.includes(path.join(right.directory, 'simulation.json')));
    assert.deepEqual(accepted.steps[2].simulation, {
        status: 'submitted',
        completion: 'unreported',
    });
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

test(
    'real MiniCAD and EGP CLIs complete all preset workflows',
    {
        skip: !(process.env.CADCAM_MINICAD_LAUNCHER && process.env.CADCAM_EGP_LAUNCHER),
        timeout: 240000,
    },
    async (t) => {
        const { root, settings } = await workspace(t);
        settings.launchers.minicad = JSON.parse(process.env.CADCAM_MINICAD_LAUNCHER);
        settings.launchers.egp = JSON.parse(process.env.CADCAM_EGP_LAUNCHER);
        const presets = new Map(
            (await loadPresets(path.join(project, 'presets/builtin.json'))).map((preset) => [preset.id, preset]),
        );

        async function run(id, inputs, parameters, signal = new AbortController().signal) {
            const plan = await preparePreset(presets.get(id), settings, {
                inputs,
                parameters,
            });
            let log = '';
            const result = await execute(
                plan.jobs,
                settings,
                {
                    signal,
                    log(text) {
                        log += text;
                    },
                },
                undefined,
                plan.directory,
            );
            return {
                result,
                log,
                file(name) {
                    assert.ok(result.files.includes(path.join(plan.directory, name)), log);
                    return path.join(plan.directory, name);
                },
            };
        }

        const drawing = await run('json-to-drawing', {
            recipe: path.join(fixtures, 'drawing.json'),
        });
        assert.equal(drawing.result.status, 'ok', drawing.log);
        drawing.file('drawing.svg');
        const step = await run('json-to-step', {
            scene: path.join(fixtures, 'scene.json'),
        });
        assert.equal(step.result.status, 'ok', step.log);
        step.file('model.step');
        const cam3d = await run('3d-to-cam', {
            scene: path.join(fixtures, 'scene.json'),
        });
        assert.equal(cam3d.result.status, 'ok', cam3d.log);
        cam3d.file('reference.cnc');
        const nc = await run('dxf-to-nc', {
            drawing: drawing.file('drawing.dxf'),
            recipe: path.join(fixtures, 'milling.json'),
        });
        assert.equal(nc.result.status, 'ok', nc.log);
        const analysis = await run('nc-to-analysis', { program: nc.file('program.nc') }, { language: 'fanuc_mill' });
        assert.equal(analysis.result.status, 'ok', analysis.log);
        analysis.file('analysis.json');

        if (process.env.CADCAM_RUN_SIMULATION) {
            // Observe the source GUI's existing diagnostic and close its event loop only at the last frame.
            await writeFile(
                path.join(root, 'sitecustomize.py'),
                String.raw`
import logging
import os
import re

class PlaybackProbe(logging.Handler):
    def emit(self, record):
        match = re.fullmatch(r"playback_reached_end value=(\d+) maximum=(\d+) stock_animation=True", record.getMessage())
        if match and int(match[1]) == int(match[2]) and int(match[2]) > 0:
            from PyQt6.QtCore import QTimer
            print("CADCAM_TEST_STOCK_PLAYBACK_COMPLETED", flush=True)
            # The test observes playback. The offscreen Qt teardown is outside the probe.
            QTimer.singleShot(0, lambda: os._exit(0))

logger = logging.getLogger("app.ui.windows.main_window_execution")
logger.setLevel(logging.DEBUG)
logger.addHandler(PlaybackProbe())
`,
            );
            const pythonPath = process.env.PYTHONPATH;
            process.env.PYTHONPATH = pythonPath ? [root, pythonPath].join(path.delimiter) : root;
            try {
                const simulation = await run(
                    'minicad-to-simulation',
                    { project: nc.file('cam.cnc') },
                    undefined,
                    AbortSignal.timeout(60000),
                );
                assert.equal(simulation.result.status, 'ok', simulation.log);
                const step = simulation.result.steps.at(-1);
                assert.deepEqual(step.simulation, {
                    status: 'submitted',
                    completion: 'unreported',
                });
                assert.match(step.stdout, /CADCAM_TEST_STOCK_PLAYBACK_COMPLETED/);
                const manifest = JSON.parse(await readFile(simulation.file('simulation.json'), 'utf8'));
                assert.deepEqual(manifest.stock, {
                    xmin: -5,
                    xmax: 75,
                    ymin: -5,
                    ymax: 55,
                    zmin: -8,
                    zmax: 0,
                });
                assert.equal(manifest.tools[0].diameter, 4);
            } finally {
                if (pythonPath === undefined) {
                    delete process.env.PYTHONPATH;
                } else {
                    process.env.PYTHONPATH = pythonPath;
                }
            }
        }
    },
);
