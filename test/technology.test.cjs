const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { describeRules, applicableStrategy, nativeKinds, mergeRules } = require('../out/technology/rules');
const { ToolLibrary, parseLibrary, fingerprint } = require('../out/technology/library');
const { selectTools, parseSelection, geometryCheck, cuttingParameters } = require('../out/technology/selectTool');
const { CuttingDataStore, fields } = require('../out/technology/cuttingDatabase');
const { readRules } = require('../out/technology/rules');
const { DatabaseSync } = require('node:sqlite');
const seed = new DatabaseSync(path.resolve(__dirname, '../technology/catalog.sqlite3'), { readOnly: true });
const rules = readRules(seed);
seed.close();

test('bundled catalog keeps unified ISO material groups with consistent reference rates', () => {
    const catalog = new DatabaseSync(path.resolve(__dirname, '../technology/catalog.sqlite3'), { readOnly: true });
    try {
        assert.deepEqual(
            catalog
                .prepare("SELECT name FROM tech_materials WHERE kind='work' ORDER BY name")
                .all()
                .map((row) => row.name),
            ['ISO K', 'ISO M', 'ISO N', 'ISO P', 'ISO S'],
        );
        assert.deepEqual(
            catalog
                .prepare("SELECT name FROM tech_materials WHERE kind='cutter' ORDER BY name")
                .all()
                .map((row) => row.name),
            ['Carbide', 'Carbide · AlTiN', 'HSS', 'PCD'],
        );
        assert.equal(catalog.prepare('SELECT count(*) AS count FROM tech_rates').get().count, 332);
        assert.equal(catalog.prepare('SELECT count(*) AS count FROM tech_rates WHERE approved=1').get().count, 332);
        assert.equal(catalog.prepare('SELECT count(DISTINCT strategy) AS count FROM tech_rates').get().count, 31);
        assert.deepEqual(
            catalog
                .prepare(
                    'SELECT w.name AS name, count(DISTINCT r.strategy) AS count FROM tech_rates r JOIN tech_materials w ON w.id=r.work GROUP BY w.id ORDER BY w.name',
                )
                .all()
                .map((row) => [row.name, row.count]),
            [
                ['ISO K', 31],
                ['ISO M', 31],
                ['ISO N', 31],
                ['ISO P', 31],
                ['ISO S', 31],
            ],
        );
        for (const strategy of [
            'tapping',
            'threadmill.internal',
            'threadmill.external',
            'turn.thread.od',
            'turn.thread.id',
            'contour.slot',
            'adaptive.inside',
            'bore.internal',
        ]) {
            assert.ok(
                catalog
                    .prepare(
                        "SELECT count(*) AS count FROM tech_rates r JOIN tech_materials w ON w.id=r.work WHERE w.name='ISO N' AND r.strategy=?",
                    )
                    .get(strategy).count > 0,
                strategy,
            );
        }
        assert.deepEqual(catalog.prepare('PRAGMA foreign_key_check').all(), []);
        assert.equal(catalog.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
        catalog.close();
    }
});

function saveRate(store, profile) {
    const state = store.state();
    const work = state.materials.find((m) => m.name === 'TEST-MATERIAL').id;
    const cutter = state.materials.find((m) => m.name === 'HSS').id;
    const id =
        state.rates.find((r) => r.work === work && r.cutter === cutter && r.strategy === profile.strategy)?.id ?? 0;
    store.change({
        action: 'rate',
        revision: state.revision,
        work,
        cutter,
        id,
        approved: true,
        source: profile.source,
        strategy: profile.strategy,
        ...Object.fromEntries(fields.map((f) => [f, profile[f] ?? null])),
    });
}
const tool = (overrides = {}) => ({
    number: 1,
    name: 'Test mill',
    type: 'mill_flat',
    diameter: 10,
    h: 1,
    d: 1,
    tool_angle: 90,
    tip_diameter: 0,
    length: 40,
    flute_length: 20,
    body_length: 20,
    shank_diameter: 10,
    corner_radius: 0,
    taper_angle: 6,
    tip_angle: 118,
    thread_root_diameter: 8,
    thread_angle: 60,
    thread_tip_width: 0.1,
    spindle_direction: 'cw',
    ...overrides,
});
const entry = (key, overrides = {}) => ({ key, kind: 'milling', tool: tool(overrides) });
const profile = (overrides = {}) => ({
    material: 'TEST-MATERIAL',
    strategy: 'bore.internal',
    source: 'Synthetic test data; not machining recommendations',
    vc: 100,
    feedMode: 'per_tooth',
    feed: 0.05,
    flutes: 4,
    plungePerRev: 0.02,
    maxHelixStep: 1,
    maxRadialStep: 2,
    minHelixRadiusMm: 0.5,
    ...overrides,
});
const query = {
    machine: 'milling',
    feature: 'through_hole',
    strategy: 'bore.internal',
    diameterMm: 30,
    depthMm: 10,
    material: 'test-material',
    toolMaterial: 'HSS',
    flutes: 4,
    maxRpm: 2000,
    maxFeedMmMin: 300,
    confirmed: ['helixPossible'],
};
async function fixture(t) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cadcam-technology-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const store = new CuttingDataStore(path.join(dir, 'catalog.sqlite3'));
    // Catalog publication has its own integration suite. These tests edit an isolated seeded database.
    await fs.copyFile(require('../out/technology/catalogFile').bundledCatalog, store.file);
    store.change({ action: 'material', id: 0, kind: 'work', name: 'TEST-MATERIAL', revision: store.state().revision });
    return {
        dir,
        store,
        database: path.join(dir, 'test.sqlite3'),
    };
}
test('rules use native kinds; round holes cannot be assigned Pocket; open pockets are a native Pocket mode', () => {
    assert.deepEqual(describeRules(rules, {}).machines, ['milling', 'turning', 'cutting']);
    for (const id of ['round_hole', 'through_hole', 'blind_hole', 'internal_cylinder']) {
        const result = describeRules(rules, { machine: 'milling', feature: id });
        assert.ok(result.preferred.some((s) => s.kind === 'bore'));
        assert.ok([...result.preferred, ...result.alternatives].every((s) => s.kind !== 'pocket'));
        assert.throws(() => applicableStrategy(rules, 'milling', id, 'pocket.closed'), /not allowed/);
    }
    assert.equal(applicableStrategy(rules, 'milling', 'open_pocket', 'pocket.open').kind, 'pocket');
    const inner = applicableStrategy(rules, 'milling', 'round_hole', 'contour.inside');
    assert.ok(
        geometryCheck(
            entry('OVERSIZE', { diameter: 30 }),
            inner,
            parseSelection({ ...query, strategy: 'contour.inside' }),
        ).rejected.includes('tool_size'),
    );
    assert.ok(nativeKinds.includes('turn_bore'));
    assert.ok(nativeKinds.includes('auto_holes'));
    assert.throws(() => describeRules(rules, { machine: 'smelter' }));
});
test('user rules extend and override by ID without modifying built-ins', () => {
    const overlay = {
        version: 1,
        strategies: {
            'bore.internal': { conditions: ['Shop procedure'] },
            'shop.bore': { ...rules.strategies['bore.internal'], conditions: ['Local procedure'] },
        },
        features: {
            milling: [
                { id: 'through_hole', preferred: ['bore.internal', 'drilling.G81'] },
                {
                    id: 'precision_hole',
                    label: 'Precision hole',
                    preferred: ['shop.bore'],
                    alternatives: [],
                    notes: [],
                },
            ],
        },
        guidance: ['Local guidance'],
    };
    const merged = mergeRules(rules, overlay);
    assert.deepEqual(merged.strategies['bore.internal'].conditions, ['Shop procedure']);
    assert.equal(merged.strategies['bore.internal'].kind, 'bore');
    assert.deepEqual(merged.strategies['bore.internal'].parameters, rules.strategies['bore.internal'].parameters);
    assert.notDeepEqual(merged.strategies['bore.internal'].conditions, rules.strategies['bore.internal'].conditions);
    assert.equal(
        describeRules(merged, { machine: 'milling', feature: 'through_hole' }).preferred[0].id,
        'bore.internal',
    );
    assert.equal(describeRules(rules, { machine: 'milling', feature: 'through_hole' }).preferred[0].id, 'drilling.G81');
    assert.deepEqual(merged.features.turning, rules.features.turning);
    assert.deepEqual(merged.guidance, [...rules.guidance, 'Local guidance']);
});
test('SQLite rates follow material pairs across tools and respect revisions', async (t) => {
    const { store } = await fixture(t);
    const old = store.state();
    assert.deepEqual(store.lookup('AISI 1018', 'HSS'), []);
    saveRate(store, profile());
    assert.equal(new CuttingDataStore(store.file).lookup('test-material', 'HSS').length, 1);
    assert.deepEqual(store.lookup('test-material', 'PCD'), []);
    assert.throws(
        () => store.change({ id: 0, action: 'material', kind: 'work', name: 'stale', revision: old.revision }),
        /Reload/,
    );
    const row = store.state().materials.find((m) => m.name === 'TEST-MATERIAL');
    assert.throws(
        () => store.change({ action: 'removeMaterial', id: row.id, revision: store.state().revision }),
        /FOREIGN KEY/,
    );
    assert.throws(() => saveRate(store, profile({ vc: NaN })));
    assert.throws(() => parseSelection({ ...query, flutes: 2.5 }));
    store.change({ action: 'material', kind: 'work', name: 'Other', id: row.id, revision: store.state().revision });
    assert.equal(store.lookup('Other', 'HSS').length, 1);
});
test('SQLite machining rules can be created, edited and removed', async (t) => {
    const { store } = await fixture(t);
    let state = store.state();
    assert.ok(state.strategies.some((strategy) => strategy.machine === 'cutting'));
    store.change({
        action: 'rule',
        id: 0,
        machine: 'milling',
        feature: 'test_feature',
        label: 'Test feature',
        order: ['drilling.G81', 'bore.internal'],
        preferredCount: 1,
        notes: ['Test note'],
        revision: state.revision,
    });
    state = store.state();
    let rule = state.features.find((feature) => feature.machine === 'milling' && feature.id === 'test_feature');
    assert.deepEqual(rule, {
        machine: 'milling',
        id: 'test_feature',
        label: 'Test feature',
        preferred: ['drilling.G81'],
        alternatives: ['bore.internal'],
        notes: ['Test note'],
    });
    assert.throws(
        () =>
            store.change({
                action: 'rule',
                id: 0,
                machine: 'milling',
                feature: 'test_feature',
                label: 'Duplicate',
                order: ['drilling.G81'],
                preferredCount: 1,
                revision: state.revision,
            }),
        /already exists/,
    );
    store.change({
        action: 'rule',
        id: 0,
        original: { machine: 'milling', feature: 'test_feature' },
        machine: 'milling',
        feature: 'test_feature_renamed',
        label: 'Renamed feature',
        order: ['bore.internal', 'drilling.G81'],
        preferredCount: 2,
        notes: ['Updated note'],
        revision: state.revision,
    });
    state = store.state();
    rule = state.features.find((feature) => feature.machine === 'milling' && feature.id === 'test_feature_renamed');
    assert.equal(rule.label, 'Renamed feature');
    assert.deepEqual(rule.preferred, ['bore.internal', 'drilling.G81']);
    assert.deepEqual(rule.alternatives, []);
    assert.deepEqual(rule.notes, ['Updated note']);
    assert.equal(
        state.features.some((feature) => feature.machine === 'milling' && feature.id === 'test_feature'),
        false,
    );
    store.change({
        action: 'removeFeature',
        id: 0,
        machine: 'milling',
        feature: 'test_feature_renamed',
        revision: state.revision,
    });
    state = store.state();
    assert.equal(
        state.features.some((feature) => feature.machine === 'milling' && feature.id === 'test_feature_renamed'),
        false,
    );
});
test('invalid overrides are rejected rather than ignored', () => {
    for (const overlay of [
        { version: 2 },
        { version: 1, typo: {} },
        { version: 1, strategies: { 'shop.unknown': { kind: 'imaginary' } } },
        { version: 1, strategies: { 'bore.internal': { kind: 'pocket' } } },
        { version: 1, strategies: { 'bore.internal': { requiers: ['x'] } } },
        { version: 1, features: { mill: [] } },
        { version: 1, features: { milling: [{ id: 'through_hole', preferred: ['unknown'] }] } },
        { version: 1, features: { milling: [{ id: 'through_hole' }, { id: 'through_hole' }] } },
        { version: 1, features: { milling: [{ id: 'new' }] } },
        { version: 1, guidance: 'string' },
    ])
        assert.throws(() => mergeRules(rules, overlay));
    const customTap = mergeRules(rules, { version: 1, strategies: { 'shop.tap': { ...rules.strategies.tapping } } });
    assert.equal(customTap.strategies['shop.tap'].parameters.cycle, 'G84');
});

test('library parser preserves native data and rejects wrong records', () => {
    const rec = entry('A');
    assert.deepEqual(parseLibrary({ status: 'ok', database: path.resolve('test.sqlite3'), tools: [rec] }).tools, [rec]);
    assert.throws(() => parseLibrary({ status: 'ok', database: 'x', tools: [rec, rec] }), /Duplicate/);
    assert.throws(() => parseLibrary({ status: 'ok', database: 'x', tools: [entry('B', { diameter: '10' })] }));
    assert.equal(fingerprint(rec), fingerprint(entry('A', { number: 2, h: 2, d: 2, name: 'Renamed' })));
    assert.notEqual(fingerprint(rec), fingerprint(entry('A', { diameter: 8 })));
});
test('optional tooth data is validated only for milling and null keys are omitted', () => {
    const parse = (...tools) => parseLibrary({ status: 'ok', database: 'x', tools }).tools;
    const valid = entry('A', { z: 4, fz: 0.025 });
    assert.deepEqual(parse(valid), [valid]);
    assert.equal(fingerprint(entry('A', { z: 4, fz: null })), fingerprint(entry('A', { z: 4 })));
    assert.notEqual(fingerprint(valid), fingerprint(entry('A', { z: 4 })));
    assert.deepEqual(parse(entry('B', { z: null, fz: null })), [entry('B')]);
    for (const z of [0, -1, 2.5, '4', NaN, Infinity])
        assert.throws(() => parse(valid, entry('B', { z })), /tooth count/);
    for (const fz of [0, -0.05, '0.05', NaN, Infinity])
        assert.throws(() => parse(valid, entry('B', { fz })), /feed per tooth/);
    const turning = {
        key: 'T',
        kind: 'turning',
        tool: {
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
    };
    assert.deepEqual(parse(turning), [turning]);
    for (const field of ['z', 'fz'])
        for (const value of [null, 1])
            assert.throws(() => parse(valid, { ...turning, tool: { ...turning.tool, [field]: value } }));
});
test('per-tooth selection uses tool tooth count and the smaller feed ceiling', async (t) => {
    const { store, database } = await fixture(t);
    saveRate(store, profile());
    async function select(overrides, input = query) {
        const response = await selectTools(rules, { database, tools: [entry('A', overrides)] }, store, {
            ...input,
            toolKey: 'A',
        });
        return response.candidates[0];
    }
    const original = await select({});
    assert.equal(original.parameters.speed, 1500);
    assert.equal(original.parameters.feed, 300);
    assert.equal(original.z, 4);
    assert.equal(original.fz, 0.05);
    assert.equal(original.fzSource, 'profile');
    const lower = await select({ fz: 0.025 });
    assert.equal(lower.parameters.speed, 2000);
    assert.equal(lower.parameters.feed, 200);
    assert.equal(lower.fz, 0.025);
    assert.equal(lower.fzSource, 'tool');
    assert.equal(lower.z, 4);
    for (const fz of [0.05, 0.08]) {
        const higher = await select({ fz });
        assert.deepEqual(higher.parameters, original.parameters);
        assert.equal(higher.fz, 0.05);
        assert.equal(higher.fzSource, 'profile');
    }
    for (const input of [query, { ...query, flutes: undefined }]) {
        const fromTool = await select({ z: 2 }, input);
        assert.equal(fromTool.z, 2);
        assert.equal(fromTool.parameters.speed, 2000);
        assert.equal(fromTool.parameters.feed, 200);
    }
    const missing = await select({}, { ...query, flutes: undefined });
    assert.equal(missing.status, 'needs_input');
    assert.ok(missing.missing.includes('flutes'));
    assert.equal(missing.parameters, undefined);
});
test('per-revolution drilling, pitch tapping and turning ignore milling tooth limits', () => {
    const drill = entry('DRILL', { type: 'drill' });
    const dq = parseSelection({ ...query, strategy: 'drilling.G81' });
    const dp = profile({ strategy: 'drilling.G81', feedMode: 'per_rev', feed: 0.1 });
    const drilling = rules.strategies['drilling.G81'];
    const baseline = cuttingParameters(drill, drilling, dp, dq);
    assert.equal(baseline.parameters.feed, baseline.parameters.speed * 0.1);
    assert.deepEqual(cuttingParameters(entry('DRILL', { type: 'drill', z: 2, fz: 0.01 }), drilling, dp, dq), baseline);
    assert.equal(baseline.fzSource, undefined);
    const tap = entry('TAP', { type: 'tap', diameter: 6 });
    const tq = parseSelection({ ...query, strategy: 'tapping', feature: 'internal_thread', diameterMm: 6, pitchMm: 1 });
    const tp = profile({ strategy: 'tapping', feedMode: 'pitch', feed: 1 });
    const tapping = cuttingParameters(tap, rules.strategies.tapping, tp, tq);
    assert.equal(tapping.parameters.feed, tapping.parameters.speed);
    assert.deepEqual(
        cuttingParameters(entry('TAP', { type: 'tap', diameter: 6, z: 3, fz: 0.01 }), rules.strategies.tapping, tp, tq),
        tapping,
    );
    const turning = { key: 'T', kind: 'turning', tool: { spindle_direction: 'cw' } };
    const turningQuery = parseSelection({
        ...query,
        machine: 'turning',
        feature: 'external_cylinder',
        strategy: 'turn.rough.od',
        cuttingDiameterMm: 30,
    });
    const result = cuttingParameters(
        turning,
        rules.strategies['turn.rough.od'],
        profile({
            strategy: 'turn.rough.od',
            feedMode: 'per_rev',
            feed: 0.2,
            maxStepdown: 1,
        }),
        turningQuery,
    );
    assert.equal(result.parameters.feed, 0.2);
    assert.equal(result.parameters.feed_mode, 'G99');
    assert.equal(result.fzSource, undefined);
});
test('selector filters incompatible types, oversized/short tools and missing modes; deterministic from saved data', async (t) => {
    const { store, database } = await fixture(t);
    const good = entry('A', { z: 4 });
    const snapshot = {
        database,
        tools: [
            entry('Z', { z: 4 }),
            entry('TOO_BIG', { diameter: 30 }),
            entry('TOO_SHORT', { flute_length: 5 }),
            entry('DRILL', { type: 'drill' }),
            good,
        ],
    };
    saveRate(store, profile());
    const result = await selectTools(rules, snapshot, store, query);
    assert.equal(result.total, 2);
    assert.equal(result.candidates[0].key, 'A');
    assert.equal(result.candidates[0].status, 'candidate');
    assert.equal(result.candidates[0].parameters.speed, 1500);
    assert.equal(result.candidates[0].parameters.feed, 300);
    assert.equal(result.candidates[0].parameters.plunge, 30);
    assert.equal(result.candidates[0].parameters.bore_mode, 'internal');
    assert.equal(result.candidates[0].parameters.radial_step, 2);
    assert.equal(result.candidates[1].status, 'candidate');
    assert.deepEqual(result.candidates[1].parameters, result.candidates[0].parameters);
    assert.deepEqual(result.rejected, { tool_size: 1, tool_reach: 1, tool_type: 1 });
    assert.deepEqual(result, await selectTools(rules, snapshot, store, query));
    assert.equal(
        (await selectTools(rules, snapshot, store, { ...query, confirmed: [] })).candidates[0].parameters,
        undefined,
    );
    assert.equal(
        (await selectTools(rules, snapshot, store, { ...query, material: 'unknown' })).candidates[0].status,
        'needs_input',
    );
    const withoutRpmLimit = await selectTools(rules, snapshot, store, { ...query, maxRpm: undefined });
    assert.equal(withoutRpmLimit.candidates[0].status, 'candidate');
    assert.ok(withoutRpmLimit.candidates[0].parameters);
    await assert.rejects(selectTools(rules, snapshot, store, { ...query, strategy: 'pocket.closed' }), /not allowed/);
});
test('tapping uses the requested pitch and turning orientation is screened, no invented feed', () => {
    const tap = entry('TAP', { type: 'tap', diameter: 6 });
    const p = profile({ strategy: 'tapping', feedMode: 'pitch', feed: 1, flutes: undefined });
    const strategy = rules.strategies.tapping;
    const q = parseSelection({ ...query, strategy: 'tapping', feature: 'internal_thread', diameterMm: 6, pitchMm: 1 });
    assert.deepEqual(geometryCheck(tap, strategy, q).rejected, []);
    const calculated = cuttingParameters(tap, strategy, p, q);
    assert.equal(calculated.parameters.feed, calculated.parameters.speed);
    assert.equal(calculated.parameters.thread_pitch, 1);
    const otherPitch = cuttingParameters(tap, strategy, p, { ...q, pitchMm: 1.5 });
    assert.equal(otherPitch.parameters.thread_pitch, 1.5);
    assert.equal(otherPitch.parameters.feed, otherPitch.parameters.speed * 1.5);
    const turning = {
        key: 'LATHE',
        kind: 'turning',
        tool: {
            number: 1,
            name: 'Insert',
            spindle_direction: 'cw',
            insert: {
                number: 1,
                shape: 'groove',
                application: 'od',
                nose_radius: 0.2,
                insert_length: 12,
                groove_width: 3,
                orientation: 3,
                drill_diameter: 10,
            },
        },
    };
    assert.ok(
        geometryCheck(
            turning,
            rules.strategies['turn.groove.id'],
            parseSelection({ machine: 'turning', feature: 'internal_groove', strategy: 'turn.groove.id', widthMm: 4 }),
        ).rejected.includes('insert_application'),
    );
});
test('native library adapter passes parent database, exact geometry and project output', async (t) => {
    const { database, dir } = await fixture(t);
    const toolRecord = entry('TEST');
    const calls = [];
    const lib = new ToolLibrary(async (args) => {
        calls.push(args);
        if (args.includes('save')) {
            const file = args.at(-1);
            assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), toolRecord.tool);
        }
        return { status: 'ok', database, tools: [toolRecord], key: 'TEST' };
    }, database);
    await lib.list();
    await lib.save('milling', toolRecord.tool);
    await lib.copy(toolRecord);
    await lib.delete(toolRecord);
    await lib.use(toolRecord, path.join(dir, 'in.cnc'), path.join(dir, 'out.cnc'), 5);
    assert.deepEqual(calls[0], ['cam', 'library', '--database=' + database, 'list', '--json']);
    assert.ok(calls[4].includes('--number=5'));
    assert.deepEqual(calls[4].slice(-2), [path.join(dir, 'in.cnc'), 'TEST']);
    assert.ok(calls[4].some((v) => v.includes('out.cnc')));
});
test('native library save retains provided tooth limits, omits nulls and propagates MiniCAD rejection', async () => {
    const saved = [];
    const lib = new ToolLibrary(async (args) => {
        saved.push(JSON.parse(await fs.readFile(args.at(-1), 'utf8')));
        return saved.length === 2 ? { status: 'error', error: 'MiniCAD does not support z/fz' } : { status: 'ok' };
    });
    await lib.save('milling', tool({ z: null, fz: null }));
    assert.deepEqual(saved[0], tool());
    await assert.rejects(lib.save('milling', tool({ z: 4, fz: 0.03 })), /MiniCAD does not support z\/fz/);
    assert.deepEqual(saved[1], tool({ z: 4, fz: 0.03 }));
});
test('real MiniCAD CLI isolated database round trip', { skip: !process.env.CADCAM_TECHNOLOGY_MINICAD }, async (t) => {
    const { dir, database } = await fixture(t);
    const cli = process.env.CADCAM_TECHNOLOGY_MINICAD;
    const call = async (args) =>
        JSON.parse(
            (
                await promisify(execFile)(process.env.MINICAD_PYTHON || 'python', [cli, ...args], {
                    env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1' },
                    maxBuffer: 10 * 1024 * 1024,
                })
            ).stdout,
        );
    const lib = new ToolLibrary(call, database);
    assert.deepEqual((await lib.list()).tools, []);
    const saved = await lib.save('milling', tool());
    const snapshot = await lib.list();
    assert.equal(snapshot.tools[0].key, saved.key);
    assert.deepEqual(snapshot.tools[0].tool, tool());
    const copy = await lib.copy(snapshot.tools[0]);
    const file = path.join(dir, 'plate.cnc');
    const out = await lib.use(snapshot.tools[0], path.resolve('examples/plate.dxf'), file, 7);
    assert.equal(out.tool.number, 7);
    assert.equal(out.tool.h, 7);
    assert.ok((await fs.stat(file)).size > 0);
    await lib.delete((await lib.list()).tools.find((e) => e.key === copy.key));
    assert.equal((await lib.list()).tools.length, 1);
    const exported = path.join(dir, 'tools.json');
    await lib.run('export', { file: exported });
    assert.equal(JSON.parse(await fs.readFile(exported, 'utf8')).tools.length, 1);
});

test('checked prerequisites distinguish false, unknown and true; malformed checks fail', () => {
    const feature = {
        machine: 'milling',
        feature: 'through_hole',
        confirmed: ['drillingSuitable', 'peckRequired'],
        denied: ['dwellRequired'],
    };
    const result = describeRules(rules, feature);
    assert.equal(result.preferred.find((s) => s.id === 'drilling.G81').applicability.status, 'not_applicable');
    assert.equal(
        result.alternatives.find((s) => s.id === 'drilling.G83').applicability.status,
        'eligible_for_tool_check',
    );
    assert.equal(
        describeRules(rules, { ...feature, confirmed: ['drillingSuitable'], denied: [] }).preferred[0].applicability
            .status,
        'needs_input',
    );
    assert.throws(() => describeRules(rules, { ...feature, denied: ['peckRequired'] }), /both confirmed and denied/);
    const check = {
        id: 'shop.depth',
        left: { field: 'feature.depthMm' },
        op: 'lte',
        right: 12,
        reason: 'Local verified limit',
        source: 'Test fixture',
    };
    const custom = mergeRules(rules, { version: 1, strategies: { 'bore.internal': { checks: [check] } } });
    const describe = (depthMm) =>
        describeRules(custom, { ...query, depthMm }).preferred.find((s) => s.id === 'bore.internal').applicability;
    assert.equal(describe(12).status, 'eligible_for_tool_check');
    assert.equal(describe(13).status, 'not_applicable');
    assert.equal(describe(13).decisions.find((d) => d.id === check.id).left, 13);
    for (const bad of [
        { ...check, left: { field: 'process.env' } },
        { ...check, op: 'eval' },
        { ...check, source: '' },
        { ...check, right: { field: 'feature.depthMm', factor: -1 } },
    ])
        assert.throws(
            () => mergeRules(rules, { version: 1, strategies: { 'bore.internal': { checks: [bad] } } }),
            /Invalid/,
        );
});

test('automatic selection observes approved drill depth and cycle and ranks eligible Bore tools by diameter', async (t) => {
    const { store, database } = await fixture(t);
    const drill = entry('DRILL', { type: 'drill', diameter: 30 });
    const small = entry('A', { diameter: 8 });
    const large = entry('Z', { diameter: 16, z: 4 });
    const tight = entry('TIGHT', { diameter: 29 });
    const snapshot = { database, tools: [drill, small, large, tight] };
    const drillProfile = (strategy, maxDrillDepthMm) =>
        profile({ strategy, maxDrillDepthMm, feedMode: 'per_rev', feed: 0.1, maxStepdown: 3 });
    saveRate(store, drillProfile('drilling.G81', 8));
    saveRate(store, drillProfile('drilling.G83', 20));
    saveRate(store, profile({ minHelixRadiusMm: 1 }));
    const q = {
        ...query,
        strategy: undefined,
        confirmed: ['helixPossible', 'drillingSuitable'],
        denied: ['peckRequired', 'dwellRequired'],
    };
    const res = await selectTools(rules, snapshot, store, q);
    assert.equal(res.recommended.strategy, 'bore.internal');
    assert.equal(res.recommended.candidate.key, 'Z');
    const g81 = res.strategies.find((s) => s.strategy === 'drilling.G81');
    const depth = g81.rejectionDetails.find((d) => d.key === 'DRILL').decisions[0];
    assert.deepEqual([depth.status, depth.left, depth.right], ['rejected', 10, 8]);
    const bore = res.strategies.find((s) => s.strategy === 'bore.internal');
    assert.equal(bore.rejectionDetails.find((d) => d.key === 'TIGHT').decisions[0].id, 'helix.clearance');
    const g83 = await selectTools(rules, snapshot, store, {
        ...q,
        confirmed: ['drillingSuitable', 'peckRequired'],
        denied: ['dwellRequired', 'helixPossible'],
    });
    assert.equal(g83.recommended.strategy, 'drilling.G83');
    assert.equal(g83.recommended.candidate.parameters.peck_depth, 3);
    const noProfile = await selectTools(rules, snapshot, store, { ...q, material: 'UNKNOWN' });
    assert.equal(noProfile.recommended, undefined);
    assert.equal(noProfile.status, 'needs_input');
    assert.equal(
        (
            await selectTools(rules, snapshot, store, {
                ...q,
                strategy: 'bore.internal',
                confirmed: [],
                denied: ['helixPossible'],
            })
        ).status,
        'not_applicable',
    );
});

test('round Adaptive requires a documented minimum hole diameter, not an arbitrary large-hole assertion', async (t) => {
    const { store, database } = await fixture(t);
    const mill = entry('MILL', { z: 4 });
    const data = profile({ strategy: 'adaptive.round', minHelixRadiusMm: 1, maxStepdown: 5, maxStepover: 1 });
    const input = { ...query, strategy: 'adaptive.round' };
    const snapshot = { database, tools: [mill] };
    saveRate(store, data);
    const unresolved = await selectTools(rules, snapshot, store, input);
    assert.ok(unresolved.candidates[0].missing.includes('profile.minAdaptiveDiameterMm'));
    assert.equal(unresolved.candidates[0].parameters, undefined);
    saveRate(store, { ...data, minAdaptiveDiameterMm: 35 });
    assert.equal((await selectTools(rules, snapshot, store, input)).status, 'no_candidate');
    assert.equal((await selectTools(rules, snapshot, store, { ...input, diameterMm: 35 })).status, 'candidate');
});

test('catalog reads remain consistent during a competing edit and failed writes preserve the revision', async (t) => {
    const { store } = await fixture(t);
    saveRate(store, profile());
    const { revision, rates } = store.state();
    const rate = rates.find((r) => r.material === 'TEST-MATERIAL');
    const db = new DatabaseSync(store.file);
    try {
        db.exec('BEGIN IMMEDIATE');
        db.prepare('UPDATE tech_rates SET approved=0 WHERE id=?').run(rate.id);
        assert.equal(store.selection('test-material', 'HSS').profiles.length, 1);
        assert.equal(store.state().revision, revision);
        db.exec('ROLLBACK');
    } finally {
        db.close();
    }
    assert.throws(() => store.change({ action: 'removeRate', revision, id: 999999 }), /no longer exists/);
    assert.equal(store.state().revision, revision);
    store.change({ ...rate, action: 'rate', revision, approved: false });
    assert.deepEqual(store.selection('TEST-MATERIAL', 'HSS').profiles, []);
    assert.equal(store.state().rates.find((r) => r.id === rate.id).approved, 0);
});

test('cutting parameters identify the effective machine limit', () => {
    const strategy = rules.strategies[query.strategy];
    const calc = (overrides) =>
        cuttingParameters(entry('A', { z: 4 }), strategy, profile(), parseSelection({ ...query, ...overrides }));
    assert.deepEqual(calc({}).limits, ['maxFeedMmMin']);
    assert.deepEqual(calc({ maxRpm: 900 }).limits, ['maxRpm']);
    assert.deepEqual(calc({ maxRpm: 4000, maxFeedMmMin: 5000 }).limits, []);
    const unconstrained = calc({ maxRpm: undefined, maxFeedMmMin: undefined });
    assert.deepEqual(unconstrained.limits, []);
    assert.ok(unconstrained.parameters);
});

test('tool queries distinguish identifiers, exact sizes and native turning insert dimensions', async () => {
    const { toolSearch } = await import('../src/toolLibrary/toolSearch.ts');
    const mill = tool({ number: 10, z: 4, fz: 0.05 });
    assert.equal(toolSearch('T1')(mill, 't10'), false);
    assert.equal(toolSearch('T10 Ø10 FL>=20 Z4 fz<=0,05 mill')(mill, 'mill'), true);
    assert.equal(toolSearch('d1')(mill, 'd10'), false);
    const groove = { insert: { shape: 'groove', drill_diameter: 8, groove_width: 3, nose_radius: 0.2 } };
    assert.equal(toolSearch('W3 r0.2')(groove, ''), true);
    assert.equal(toolSearch('D8')(groove, ''), false);
});
