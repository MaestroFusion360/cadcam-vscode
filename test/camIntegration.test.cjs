const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const Module = require('node:module');
const load = Module._load;
Module._load = function (name, ...args) {
    return name === 'vscode' ? { l10n: { t: (text) => text } } : load.call(this, name, ...args);
};
const { CamSession, runCamStep, runCamExcel, runCamStock } = require('../out/preview/cam/camSession');
const { SceneWorker } = require('../out/minicad/sceneWorker');
const { readCncProject, readZipEntry } = require('../out/minicad/zip');
Module._load = load;

test(
    'MiniCAD 0.9.40 CAM worker and CLI round-trip full project drafts, XLSX and stock',
    {
        skip: !process.env.CADCAM_MINICAD_LAUNCHER,
        timeout: 300000,
    },
    async (t) => {
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-native-'));
        let worker;
        t.after(async () => {
            worker?.dispose();
            await fs.rm(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
        });
        const launcher = JSON.parse(process.env.CADCAM_MINICAD_LAUNCHER);
        const signal = new AbortController().signal;
        const cli = async (args) => {
            const { stdout } = await promisify(execFile)(launcher.path, [...(launcher.args ?? []), ...args], {
                cwd: launcher.cwd ?? root,
                windowsHide: true,
                timeout: 120000,
                maxBuffer: 32 * 1024 * 1024,
                env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
            });
            return JSON.parse(stdout);
        };
        const source = path.join(root, 'part.cnc');
        const drawing = path.join(root, 'drawing.dxf');
        const cad = path.join(root, 'cad.json');
        const cam = path.join(root, 'machining-recipe.json');
        await fs.writeFile(
            cad,
            JSON.stringify({ version: 1, actions: [{ op: 'rectangle', start: [0, 0], end: [20, 20] }] }),
        );
        await cli(['cad', 'apply', '--new', '--recipe', cad, '-o', drawing, '--json']);
        await fs.writeFile(
            cam,
            JSON.stringify({
                version: 1,
                setup: { name: '1000', stock: [-2, 22, -2, 22, -5, 0] },
                tools: { mill: { tool: 1, diameter: 4, speed: 1200, feed: 200 } },
                operations: [
                    { kind: 'face', name: 'First face', tool: 'mill', parameters: { bottom: -1, stepover: 2 } },
                    { kind: 'face', name: 'Second face', tool: 'mill', parameters: { bottom: -2, stepover: 2 } },
                ],
            }),
        );
        await cli(['cam', 'generate', drawing, '--recipe', cam, '-o', source, '--json']);
        const original = await fs.readFile(source);
        const project = JSON.parse(readCncProject(original).cam.toString('utf8'));
        const table = project.tools ?? (await cli(['cam', 'list', source, '--summary', '--json'])).tools;
        const ids = project.operations.map((operation) => operation.id);
        assert.equal(ids.length, 2);
        worker = new SceneWorker(launcher, launcher.cwd ?? root);
        let writes = 0;
        const session = new CamSession(
            source,
            (step, abort) =>
                runCamStep(step, (query, sig) => worker.request({ method: 'cam', ...query }, sig), cli, abort),
            async (bytes) => {
                writes++;
                await fs.writeFile(source, bytes);
            },
            {
                inspect: (source) => cli(['cam', 'list', source, '--summary', '--json']),
                excel: (step, abort) =>
                    runCamExcel(
                        step,
                        (query, sig) => worker.request({ method: 'cam-excel', ...query }, sig),
                        cli,
                        abort,
                    ),
                stock: (step, abort) =>
                    runCamStock(
                        step,
                        (query, sig) => worker.request({ method: 'cam-stock', ...query }, sig),
                        cli,
                        abort,
                    ),
            },
        );
        session.setDraft({
            operations: [],
            setup: { ...project.setup, name: '2002', wcs: 'G55' },
            tools: [...table, { ...table[0], number: 2, name: 'Spare tool', h: 2, d: 2 }],
        });
        const inspected = await session.inspect(signal);
        assert.equal(inspected.setup.wcs, 'G54');
        assert.equal(session.state.setup.wcs, 'G55');
        assert.equal(session.working, undefined);
        const workbook = path.join(root, 'tables.xlsx');
        await session.exportExcel(workbook, signal);
        assert.equal(writes, 0);
        assert.deepEqual(await fs.readFile(source), original);
        assert.equal(session.state.unsaved, true);
        const applied = JSON.parse(readCncProject(session.working).cam.toString('utf8'));
        assert.equal(applied.setup.wcs, 'G55');
        assert.equal(applied.setup.name, '2002');
        assert.deepEqual(applied.setup.post_formats, project.setup.post_formats);
        assert.equal(applied.tools.find((tool) => tool.number === 2).name, 'Spare tool');
        const xlsx = await fs.readFile(workbook);
        assert.match(readZipEntry(xlsx, 'xl/workbook.xml').toString('utf8'), /Operations/);
        assert.match(readZipEntry(xlsx, 'xl/workbook.xml').toString('utf8'), /Tools/);
        await session.perform('regenerate', ids, signal);
        const stop = await session.stock([ids[0]], path.join(root, 'stop.stl'), signal);
        const all = await session.stock([], path.join(root, 'all.stl'), signal);
        assert.deepEqual(Object.keys(stop.operations), [ids[0]]);
        assert.deepEqual(Object.keys(all.operations), ids);
        assert.ok(stop.remaining_volume_mm3 > all.remaining_volume_mm3);
        assert.ok(all.removed_volume_mm3 > 0);
        assert.equal(all.verification.material_removal_verified, true);
        const stl = await fs.readFile(path.join(root, 'all.stl'));
        assert.ok(stl.length > 84);
        const working = path.join(root, 'working.cnc');
        await fs.writeFile(working, session.working);
        const fallbackReport = await runCamStock(
            { source: working, output: path.join(root, 'cli.stl') },
            async () => undefined,
            cli,
            signal,
        );
        assert.equal(fallbackReport.remaining_volume_mm3, all.remaining_volume_mm3);
        await runCamExcel(
            { source: working, output: path.join(root, 'cli.xlsx') },
            async () => {
                throw Error('Expected preview, stats or topology');
            },
            cli,
            signal,
        );
        assert.ok(readZipEntry(await fs.readFile(path.join(root, 'cli.xlsx')), 'xl/workbook.xml'));
        await session.perform('save', [], signal);
        assert.equal(writes, 1);
        assert.equal(session.state.unsaved, false);
        assert.equal(JSON.parse(readCncProject(await fs.readFile(source)).cam).setup.wcs, 'G55');
        assert.equal(
            (await fs.readdir(root)).some((name) => name.startsWith('.cadcam-')),
            false,
        );

        for (const machine of ['turning', 'cutting']) {
            const output = path.join(root, machine + '.cnc');
            const setup = {
                machine,
                name: '1000',
                wcs: 'G54',
                lcs: 'wcs',
                postprocessor: machine === 'turning' ? 'fanuc' : 'amada_laser',
                post_formats: [],
                ...(machine === 'turning'
                    ? { turning_stock: [50, 0, 100, 0] }
                    : {
                          stock: [-50, 50, -50, 50, -10, 0],
                          laser_material: 'O-CRS0',
                          laser_thickness: '.120',
                          laser_wcs_x: 50,
                          laser_wcs_y: 50,
                      }),
            };
            const turning_tools =
                machine === 'turning'
                    ? [
                          {
                              number: 1,
                              name: 'Insert',
                              spindle_direction: 'cw',
                              insert: {
                                  number: 1,
                                  shape: 'diamond_80',
                                  application: 'od',
                                  nose_radius: 0.4,
                                  insert_length: 12,
                                  groove_width: 3,
                                  orientation: 3,
                                  drill_diameter: 10,
                              },
                          },
                      ]
                    : [];
            await runCamStep(
                { source: drawing, output, setup, tools: [], turning_tools },
                (query, abort) => worker.request({ method: 'cam', ...query }, abort),
                cli,
                signal,
            );
            const saved = JSON.parse(readCncProject(await fs.readFile(output)).cam.toString('utf8'));
            assert.equal(saved.setup.machine, machine);
            if (machine === 'turning') {
                assert.deepEqual(saved.setup.stock, [-25, 25, -25, 25, -100, 0]);
                assert.deepEqual(saved.tools, turning_tools);
            } else assert.equal(saved.setup.laser_thickness, '.120');
            await runCamExcel(
                { source: output, output: path.join(root, machine + '.xlsx') },
                (query, abort) => worker.request({ method: 'cam-excel', ...query }, abort),
                cli,
                signal,
            );
        }
    },
);
