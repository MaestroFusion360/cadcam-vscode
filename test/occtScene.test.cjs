const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { sceneQuery, exportSceneStep, runSolidJob } = require('../out/afr/gateway');
const { stepInspection, disposeKernel } = require('../out/afr/node');
const { createCommands } = require('../out/commands/commands');
const { commandText } = require('../out/commands/commandText');
const { resolveSettings } = require('../out/config/settings');
const { execute } = require('../out/workflow/workflow');
const { nativeScenePreview } = require('../out/minicad/nativeRecipe');
const { scenePickFrame } = require('../out/recipeEditor/scenePicking');
const { inspectModel } = require('../out/technology/modelInspection');

const catalog = createCommands(resolve('presets/builtin.json'), commandText);
const signal = new AbortController().signal;
const inspect = Object.assign(
    () => {
        throw Error('Unexpected MiniCAD invocation');
    },
    { query: (q) => sceneQuery(q, signal) },
);
const box = { name: 'Plate', primitive: 'box', size: [40, 30, 20] };
const recipe = (...actions) => ({ version: 1, objects: [box], actions });
const close = (v, n) => assert.ok(Math.abs(v - n) < 1e-5, v + ' != ' + n);
after(disposeKernel);
async function fixture(t) {
    const root = await fs.mkdtemp(join(tmpdir(), 'cadcam-occt-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const settings = resolveSettings(root, () => undefined, {});
    settings.launchers.minicad = { path: join(root, 'unavailable-minicad') };
    settings.allowedRoots = [root];
    const run = (command, request) =>
        catalog.invoke(command, request, settings, (_label, jobs) =>
            execute(jobs, settings, { signal, log: () => {} }),
        );
    return { root, settings, run };
}

test('scene previews and local pick coordinates do not need MiniCAD', async () => {
    const r = await nativeScenePreview(inspect, require('../examples/scene-actions.json'), { separate: true });
    assert.deepEqual(r.meshNames, ['part', 'part[2]']);
    assert.ok(Buffer.from(r.meshes[0], 'base64').length > 84);
    const assembly = await sceneQuery({ method: 'preview', scene: 'examples/bearing-housing.json' }, signal);
    assert.deepEqual(assembly.meshNames, ['Housing']);
    const local = await scenePickFrame(
        inspect,
        recipe(
            { op: 'rotate', axis: 'Z', angle: 90, object: 'Plate' },
            { op: 'position', object: 'Plate', point: [15, 5, 0] },
        ),
        'Plate',
    );
    local([11, 8, 2]).forEach((v, i) => close(v, [3, 4, 2][i]));
});
test('all seven v1 primitives, hole pattern, undo/redo and feature replay', async () => {
    const objects = ['box', 'pyramid', 'cylinder', 'sphere', 'cone', 'torus', 'prism'].map((primitive) => ({
        name: primitive,
        primitive,
    }));
    const result = await nativeScenePreview(inspect, { version: 1, objects }, { separate: true });
    assert.equal(result.meshes.length, 7);
    for (const obj of result.report.objects) assert.ok(obj.volume > 0);
    const hole = { op: 'hole', face: 6, object: 'Plate', diameter: 6, through: true, offsets: [10, 10] };
    const pattern = { op: 'rectangular_array', object: 'Plate', counts: [2, 1], steps: [20, 0], source_action: 0 };
    const r = await nativeScenePreview(inspect, recipe(hole, pattern, { op: 'undo' }, { op: 'redo' }), {
        separate: true,
    });
    close(r.report.objects[0].volume, 24000 - 2 * Math.PI * 9 * 20);
    const edit = await nativeScenePreview(
        inspect,
        recipe(hole, { op: 'edit_feature', object: 'Plate', index: 0, parameters: { diameter: 4 } }),
        { separate: true },
    );
    close(edit.report.objects[0].volume, 24000 - Math.PI * 4 * 20);
});
test('scene measurements include detected hole dimensions for cylindrical faces', async (t) => {
    const { root } = await fixture(t);
    const scene = join(root, 'hole-measure.json');
    const hole = { op: 'hole', face: 6, object: 'Plate', diameter: 8, through: true, offsets: [20, 15] };
    const base = { version: 1, objects: [box], actions: [hole] };
    await fs.writeFile(scene, JSON.stringify(base));
    const topology = await sceneQuery({ method: 'topology', scene, object: 'Plate', kind: 'face' }, signal);
    const wall = topology.faces.find((face) => face.diameter === 8);
    assert.ok(wall);
    await fs.writeFile(
        scene,
        JSON.stringify({
            ...base,
            actions: [...base.actions, { op: 'measure', first: { object: 'Plate', kind: 'face', index: wall.index } }],
        }),
    );
    const report = await sceneQuery({ method: 'stats', scene }, signal);
    const measured = report.actions.at(-1);
    assert.equal(measured.properties.diameter, 8);
    assert.deepEqual(measured.holes, [{ subtype: 'through', diameter: 8, depth: 20, through: true }]);
});
test('fillet after a boolean action uses the contained solid', async (t) => {
    const { root } = await fixture(t);
    const scene = join(root, 'fillet-after-hole.json');
    await fs.writeFile(
        scene,
        JSON.stringify({
            version: 1,
            objects: [box],
            actions: [
                { op: 'hole', object: 'Plate', face: 6, diameter: 8, through: true, offsets: [20, 15] },
                {
                    op: 'fillet',
                    object: 'Plate',
                    size: 1,
                    select: { kind: 'edge', selector: { kind: 'top', value: [0, 0, 1] } },
                },
            ],
        }),
    );
    const report = await sceneQuery({ method: 'stats', scene }, signal);
    assert.deepEqual(
        report.actions.map(({ op }) => op),
        ['hole', 'fillet'],
    );
    assert.ok(report.objects[0].volume > 0);
    assert.equal(report.objects[0].features.length, 2);
});
test('direct STEP export refuses resolve history instead of sending it to OCCT', async (t) => {
    const { root } = await fixture(t);
    const target = join(root, 'resolve.step');
    await assert.rejects(
        exportSceneStep(
            {
                version: 1,
                objects: [box],
                actions: [{ op: 'resolve', object: 'Plate', from_step: 0, kind: 'face', indices: [1] }],
            },
            target,
            signal,
        ),
        /MiniCAD.*resolve|resolve.*MiniCAD/i,
    );
});
test('STEP export, AFR, stats, topology, selector and measurements run with an unavailable launcher', async (t) => {
    const { root, run, settings } = await fixture(t);
    const scene = join(root, 'plate.json'),
        model = join(root, 'part.step');
    await fs.writeFile(
        scene,
        JSON.stringify(
            recipe({ op: 'hole', face: 6, object: 'Plate', diameter: 8, depth: 5, drill_angle: 0, offsets: [20, 15] }),
        ),
    );
    const exported = await run('export3DModel', {
        inputs: { scene },
        outputs: { result: model },
        parameters: { object: 'Plate' },
    });
    assert.equal(exported.status, 'ok', exported.error);
    assert.match(await fs.readFile(model, 'utf8'), /^ISO-10303-21/);
    const map = await stepInspection(model, [[20, 15]], false);
    close(map.samples[0].z, 15);
    const report = await inspectModel({ source: model }, settings, run, signal);
    assert.equal(report.status, 'ok', report.error);
    close(report.stats.objects[0].volume, 24000 - 80 * Math.PI);
    const command = async (name, options) => {
        const result = await run('minicad.3d.' + name, { options: { scene, json: true, ...options } });
        assert.equal(result.status, 'ok', result.error);
        return result.steps[0].report;
    };
    const topology = await command('topology', { kind: 'face', object: 'Plate' });
    const cylinder = topology.faces.find((f) => f.diameter === 8);
    assert.ok(cylinder);
    const query = join(root, 'query.json');
    await fs.writeFile(query, JSON.stringify({ kind: 'face', selector: { kind: 'cylinder' } }));
    const selected = await command('select', { object: 'Plate', query });
    assert.deepEqual(selected.indices, [cylinder.index]);
    const ref = (index) => ({ kind: 'face', object: 'Plate', index });
    await fs.writeFile(query, JSON.stringify({ first: ref(cylinder.index) }));
    assert.equal((await command('measure', { query })).properties.radius, 4);
    const planes = topology.faces.filter((f) => f.normal?.[2] === 1);
    await fs.writeFile(query, JSON.stringify({ first: ref(planes[0].index), second: ref(planes[1].index) }));
    close((await command('measure', { query })).measurement.distance, 5);
    assert.equal(await runSolidJob(['3d', 'apply', scene, '--all', '-o', model], root, [root], signal), undefined);
});
test('editor exports visible solids only, protects imports and keeps display sections out of STEP', async (t) => {
    const { root } = await fixture(t);
    const model = join(root, 'visible.stp');
    await exportSceneStep(
        recipe(
            { op: 'copy', object: 'Plate', name: 'other' },
            { op: 'visible', object: 'other', value: false },
            { op: 'section', object: 'Plate', axis: 'Z', offset: 15 },
        ),
        model,
        signal,
    );
    const { report } = await sceneQuery({ method: 'preview', source: model }, signal);
    close(report.objects[0].volume, 24000);
    await assert.rejects(
        exportSceneStep({ version: 1, objects: [{ source: model, name: 'source' }] }, model, signal),
        /replace/,
    );
    const scene = join(root, 'outside.json');
    await fs.writeFile(
        scene,
        JSON.stringify({ version: 1, objects: [{ source: resolve('examples/fusion_sample.step'), name: 'outside' }] }),
    );
    await assert.rejects(sceneQuery({ method: 'stats', scene }, signal, [root]), /outside|scope|allowed/i);
});
test('a failed or cancelled request leaves subsequent OCCT jobs usable', async () => {
    const scene = resolve('examples/scene-actions.json');
    await assert.rejects(sceneQuery({ method: 'topology', object: 'missing', scene, kind: 'edge' }, signal), /missing/);
    const controller = new AbortController();
    const request = sceneQuery({ method: 'stats', scene }, controller.signal);
    controller.abort();
    await assert.rejects(request, { name: 'AbortError' });
    const result = await sceneQuery({ method: 'stats', scene }, signal);
    assert.equal(result.objects.length, 2);
});
