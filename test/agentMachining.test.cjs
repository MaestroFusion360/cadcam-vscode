const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { CuttingDataStore } = require('../out/technology/cuttingDatabase');
const { bundledCatalog } = require('../out/technology/catalogFile');
const { queryTechnology } = require('../out/technology/agentSelection');
const { planOperations } = require('../out/technology/planning');
const { checkRecipe } = require('../out/technology/agentValidation');
const { validateCam, useTool, verificationResult } = require('../out/technology/agentService');
const { inspectModel } = require('../out/technology/modelInspection');
const { readCncProject } = require('../out/minicad/zip');
const store = new CuttingDataStore(bundledCatalog, false);
const project = JSON.parse(readCncProject(require('node:fs').readFileSync('examples/fusion_sample.cnc')).cam);
const mill = project.tools[3];
const base = {
    machine: 'milling',
    feature: 'outside_profile',
    strategy: 'contour.outside',
    material: 'ISO K',
    toolMaterial: 'Carbide',
    depthMm: 2,
    maxRpm: 6500,
    maxFeedMmMin: 600,
};
const entry = (key, z) => ({ kind: 'milling', key, tool: { ...mill, ...(z ? { z } : {}) } });
const snapshot = { database: 'test', tools: [entry('A'), entry('B'), entry('C', 2), entry('D', 4)] };
const ask = (input) => queryTechnology('select_tool', input, store, async () => snapshot);
async function dir(t) {
    const workspaceFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-agent-'));
    t.after(() => fs.rm(workspaceFolder, { recursive: true, force: true }));
    return { workspaceFolder, allowedRoots: [workspaceFolder] };
}
test('unscoped flutes never fill missing z across tools, detailed records are opt-in', async () => {
    const result = await ask({ ...base, flutes: 4 });
    const { candidates, total } = result.strategies[0];
    assert.equal(total, 4);
    assert.equal(candidates.length, 3);
    assert.equal(candidates.find((c) => c.key === 'C').z, 2);
    assert.equal(candidates.find((c) => c.key === 'A').status, 'needs_input');
    assert.ok(!JSON.stringify(result).includes('thread_root_diameter'));
    const full = await ask({ ...base, flutes: 4, details: true, limit: 10 });
    assert.equal(full.candidates.filter((c) => c.missing.includes('flutes')).length, 2);
    assert.equal(full.candidates[0].tool.thread_root_diameter, 8);
});
test('plan retains all feature groups and reports unassigned/open contours', () => {
    const rules = store.catalog();
    const input = {
        machine: 'milling',
        features: [
            { id: 'tap', feature: 'internal_thread', after: ['drill'] },
            { id: 'drill', feature: 'through_hole', handles: ['b', 'a'] },
            { id: 'top', feature: 'planar_face' },
        ],
        contours: [
            { handles: ['A', 'B'], closed: true },
            { handles: ['C'], closed: false },
        ],
    };
    const plan = planOperations(rules, input);
    assert.deepEqual(
        plan.operations.map((o) => o.id),
        ['top', 'drill', 'tap'],
    );
    assert.deepEqual(plan.coverage.unassigned, [['C']]);
    assert.deepEqual(plan.coverage.open, [['C']]);
    assert.throws(
        () => planOperations(rules, { ...input, features: [{ ...input.features[1], handles: ['A'] }] }),
        /incomplete/,
    );
    assert.throws(() => planOperations(rules, { ...input, features: [input.features[0]] }), /dependencies/);
});
test('turning splits boring and finish, cutting retains internal before external', () => {
    const plan = (machine, features) =>
        planOperations(store.catalog(), { machine, features: features.map((feature) => ({ id: feature, feature })) })
            .operations;
    const stages = plan('turning', ['internal_cylinder']);
    assert.deepEqual(
        stages.map((s) => s.stage),
        ['turn_bore', 'turn_finish'],
    );
    assert.ok(stages.every((s) => s.choices.length));
    assert.equal(plan('cutting', ['outside_profile', 'round_hole'])[0].id, 'round_hole');
});
async function example() {
    const input = { ...base, toolKey: 'A', flutes: 4 };
    const c = (await ask(input)).strategies[0].candidates[0];
    assert.equal(c.status, 'candidate');
    const recipe = {
        version: 1,
        setup: { machine: 'milling' },
        tools: { end: { tool: mill.number, diameter: mill.diameter } },
        operations: [
            {
                kind: 'contour',
                tool: 'end',
                select: { handles: ['A'] },
                parameters: { ...c.parameters, top: 0, bottom: -2, safe: 5 },
            },
        ],
    };
    return { recipe, checks: [{ ...input, fingerprint: c.fingerprint }], source: 'part.cnc' };
}
test('CAM preflight rejects stale geometry, project T, feeds, strategy, depth and duplicate passes', async () => {
    const { recipe, checks } = await example();
    const validate = (r, c = checks) => checkRecipe(r, c, project, store, snapshot);
    assert.deepEqual(validate(recipe), []);
    assert.throws(() => validate(recipe, []), /per operation/);
    for (const edit of [
        (r) => (r.tools.end.tool = 1),
        (r) => (r.operations[0].parameters.bottom = -5),
        (r) => r.operations[0].parameters.feed++,
        (r) => (r.operations[0].parameters.safe = -1),
        (r) => (r.operations[0].kind = 'pocket'),
    ]) {
        const copy = structuredClone(recipe);
        edit(copy);
        assert.equal(validate(copy).length, 1);
    }
    assert.match(validate(recipe, [{ ...checks[0], fingerprint: 'stale' }])[0].reason, /changed/);
    assert.match(
        validate({ ...recipe, operations: recipe.operations.concat(recipe.operations) }, checks.concat(checks))[0]
            .reason,
        /Duplicate/,
    );
});
test('preflight calls native validation with temporary recipe only after technology passes', async (t) => {
    const settings = await dir(t),
        sample = await example();
    let file;
    const check = (input, ok) =>
        validateCam(
            input,
            settings,
            store,
            async () => snapshot,
            async (args) => {
                if (args[1] === 'list') return project;
                assert.equal(args[1], 'validate');
                file = args.find((a) => a.startsWith('--recipe=')).slice(9);
                assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), sample.recipe);
                return { status: ok ? 'ok' : 'error' };
            },
        );
    sample.checks[0].maxRpm = 100;
    assert.equal((await check(sample, true)).stage, 'technology');
    assert.equal(file, undefined);
    sample.checks[0].maxRpm = 6500;
    assert.equal((await check(sample, true)).status, 'ok');
    await assert.rejects(fs.stat(file), /ENOENT/);
    await assert.rejects(check(sample, false), /validation failed/);
    await assert.rejects(check({ ...sample, source: '../outside.cnc' }, true), /outside/i);
});
test('copy tool requires a current fingerprint and preserves existing projects', async (t) => {
    const settings = await dir(t),
        source = 'part.cnc',
        output = 'copy.cnc';
    await fs.writeFile(path.join(settings.workspaceFolder, source), 'source');
    const req = { kind: 'milling', key: 'A', source, output };
    let called = 0;
    const use = (x) =>
        useTool(x, settings, { list: async () => snapshot, use: async () => ++called }, new AbortController().signal);
    await assert.rejects(use(req), /fingerprint/);
    await assert.rejects(use({ ...req, fingerprint: 'old' }), /fingerprint/);
    assert.equal(called, 0);
    await use({ ...req, fingerprint: (await example()).checks[0].fingerprint });
    assert.equal(called, 1);
    await assert.rejects(use({ ...req, output: source }), /separate/);
});
test('model inspection isolates views and stops on a failed export', async (t) => {
    const settings = await dir(t);
    const calls = [];
    const r = await inspectModel(
        { source: 'plate.step', views: ['TOP', 'FRONT', 'RIGHT'], outputDirectory: 'views' },
        settings,
        async (name, { options }) => {
            calls.push(name);
            if (options.views?.[0] === 'FRONT')
                return { status: 'error', steps: [], files: [], error: 'export failed' };
            return {
                status: 'ok',
                steps: [{ report: { contour_details: [{ handles: ['A'], closed: true }] }, stdout: '', stderr: '' }],
                files: [],
            };
        },
    );
    assert.equal(r.status, 'error');
    assert.equal(r.view, 'FRONT');
    assert.equal(r.projections[0].closed, 1);
    assert.deepEqual(calls, ['minicad.3d.stats', 'minicad.3d.apply', 'minicad.inspect', 'minicad.3d.apply']);
});
test('a GUI submission never counts as completed verification', () => {
    for (const [simulation, status] of [
        [{ status: 'submitted', completion: 'unreported' }, 'error'],
        [{ verdict: 'failed', completion: 'complete' }, 'error'],
        [{ status: 'incomplete', verdict: 'passed', completion: 'complete' }, 'error'],
        [{ status: 'completed', verdict: 'passed', completion: 'complete' }, 'ok'],
    ]) {
        assert.equal(verificationResult({ status: 'ok', steps: [{ simulation }], files: [] }).status, status);
    }
});
test('standalone CLI resolves material keys and approved rates through stdin', () => {
    const cli = (action, input) => {
        const r = spawnSync(process.execPath, ['out/cli.js', '--restrict-workspace', action, '-'], {
            input: JSON.stringify(input),
            encoding: 'utf8',
        });
        assert.equal(r.status, 0, r.stdout + r.stderr);
        return JSON.parse(r.stdout);
    };
    assert.equal(cli('list-materials', { kind: 'work' }).total, 5);
    assert.equal(cli('get-cutting-profiles', base).items[0].strategy, base.strategy);
    assert.equal(
        cli('plan-operations', { machine: 'milling', features: [{ feature: 'outside_profile', id: 'A' }] })
            .operations[0].id,
        'A',
    );
});
test('standalone generation runs native checks before writing output', async (t) => {
    const { workspaceFolder: cwd } = await dir(t);
    await fs.copyFile('examples/fusion_sample.cnc', path.join(cwd, 'part.cnc'));
    const fake = path.join(cwd, 'fake.cjs');
    await fs.writeFile(
        fake,
        `
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync('calls',JSON.stringify(args)+'\\n');
let result={status:'ok'};
if(args.includes('library')) Object.assign(result,${JSON.stringify(snapshot)});
else if(args.includes('list')) Object.assign(result,${JSON.stringify({ tools: [mill], setup: { machine: 'milling' } })});
else if(args.includes('validate')) result.valid=!process.env.FAIL_NATIVE;
else if(args.includes('generate')) fs.copyFileSync('part.cnc','output.cnc');
else throw Error('unexpected command');
console.log(JSON.stringify(result));
`,
    );
    const input = JSON.stringify({ ...(await example()), output: 'output.cnc' });
    function launch(fail) {
        return spawnSync(process.execPath, [path.resolve('out/cli.js'), '--restrict-workspace', 'generate-cam', '-'], {
            cwd,
            input,
            encoding: 'utf8',
            env: {
                ...process.env,
                FAIL_NATIVE: fail,
                CADCAM_MINICAD_LAUNCHER: JSON.stringify({ path: process.execPath, args: [fake] }),
            },
        });
    }
    const bad = launch('1');
    assert.notEqual(bad.status, 0);
    await assert.rejects(fs.access(path.join(cwd, 'output.cnc')));
    const good = launch('');
    assert.equal(good.status, 0, good.stdout + good.stderr);
    const calls = await fs.readFile(path.join(cwd, 'calls'), 'utf8');
    assert.equal(calls.match(/"validate"/g)?.length, 2);
    assert.equal(calls.match(/"generate"/g)?.length, 1);
});
