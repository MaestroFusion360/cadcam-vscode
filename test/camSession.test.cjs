const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const load = Module._load;
Module._load = function (name, ...args) {
    if (name === 'vscode') return { l10n: { t: (text) => text } };
    return load.call(this, name, ...args);
};
const { CamSession, runCamStep, runCamExcel, runCamStock } = require('../out/preview/cam/camSession');
const { previewWebviewRequest } = require('../out/preview/editor/previewMessages');
Module._load = load;

const signal = new AbortController().signal;
const edit = { operations: [{ id: 'op1', parameters: { bottom: -4 } }] };

async function fixture(t, fail, exports) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const source = path.join(directory, 'part.cnc');
    await fs.writeFile(source, 'v0');
    const steps = [];
    const writes = [];
    const session = new CamSession(
        source,
        async (step) => {
            steps.push(step);
            if (fail?.()) throw new Error('bad parameter');
            await fs.writeFile(step.output, (await fs.readFile(step.source, 'utf8')) + '+');
        },
        async (data) => writes.push(String(data)),
        exports,
    );
    return { directory, source, session, steps, writes };
}

test('a draft costs no MiniCAD call and Save applies it in one', async (t) => {
    const { directory, session, steps, writes } = await fixture(t);
    session.setDraft({ ...edit, order: ['op2', 'op1'] });
    assert.equal(steps.length, 0);
    assert.equal(session.state.unsaved, true);
    await session.perform('save', [], signal);
    assert.equal(steps.length, 1);
    assert.deepEqual(steps[0].order, ['op2', 'op1']);
    assert.deepEqual(steps[0].edits, edit.operations);
    assert.deepEqual(writes, ['v0+']);
    assert.equal(session.state.unsaved, false);
    assert.deepEqual(await fs.readdir(directory), ['part.cnc']);
});

test('Recalculate keeps the result in memory until Save', async (t) => {
    const { session, steps, writes } = await fixture(t);
    await session.perform('regenerate', ['op1'], signal);
    assert.deepEqual(writes, []);
    assert.equal(String(session.working), 'v0+');
    await session.perform('save', [], signal);
    assert.equal(steps.length, 1);
    assert.deepEqual(writes, ['v0+']);
});

test('Discard drops the draft and Save without changes does nothing', async (t) => {
    const { session, steps, writes } = await fixture(t);
    session.setDraft(edit);
    await session.perform('discard', [], signal);
    await session.perform('save', [], signal);
    assert.equal(steps.length + writes.length, 0);
});

test('a failed step keeps the draft and the next action still runs', async (t) => {
    let fail = true;
    const { directory, session, writes } = await fixture(t, () => fail);
    session.setDraft(edit);
    await assert.rejects(session.perform('save', [], signal), /bad parameter/);
    assert.deepEqual(session.state.operations, edit.operations);
    assert.deepEqual(await fs.readdir(directory), ['part.cnc']);
    fail = false;
    await session.perform('save', [], signal);
    assert.deepEqual(writes, ['v0+']);
});

test('Save snapshots the draft at enqueue time and leaves subsequent edits dirty', async (t) => {
    const { session, steps, writes } = await fixture(t);
    session.setDraft(edit);
    const save = session.perform('save', [], signal);
    const later = { operations: [], order: ['op2', 'op1'] };
    session.setDraft(later);
    await save;
    assert.deepEqual(steps[0].edits, edit.operations);
    assert.equal(steps[0].order, undefined);
    assert.deepEqual(session.state, { ...later, unsaved: true });
    assert.deepEqual(writes, ['v0+']);
});

test('Queued actions apply a shared draft once', async (t) => {
    const { session, steps, writes } = await fixture(t);
    session.setDraft(edit);
    await Promise.all([session.perform('regenerate', ['op1'], signal), session.perform('save', [], signal)]);
    assert.equal(steps.length, 1);
    assert.deepEqual(writes, ['v0+']);
});

test('Save detects an external change before the first calculation', async (t) => {
    const { session, source, steps, writes } = await fixture(t);
    session.loaded(await fs.readFile(source));
    session.setDraft(edit);
    await fs.writeFile(source, 'v1');
    await assert.rejects(session.perform('save', [], signal), /changed on disk/);
    assert.deepEqual(steps, []);
    assert.deepEqual(writes, []);
    assert.equal(session.state.unsaved, true);
});

test('Panel export failure leaves undo based on the original project', async (t) => {
    const { session, writes, directory } = await fixture(t, undefined, {
        excel: async () => {
            throw Error('locked');
        },
        stock: async () => ({}),
    });
    session.setDraft(edit);
    await assert.rejects(
        session.exportDraft((copy) => copy.exportExcel(path.join(directory, 'out.xlsx'), signal)),
        /locked/,
    );
    assert.deepEqual(session.state.operations, edit.operations);
    session.setDraft({ operations: [] });
    await session.perform('save', [], signal);
    assert.deepEqual(writes, []);
});

test('Save refuses to overwrite a file changed on disk', async (t) => {
    const { source, session, writes } = await fixture(t);
    await session.perform('regenerate', ['op1'], signal);
    await fs.writeFile(source, 'external');
    await assert.rejects(session.perform('save', [], signal), /changed on disk/);
    assert.deepEqual(writes, []);
});

test('old MiniCAD falls back to CLI stages; real worker errors are not replayed', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const step = {
        source: path.join(directory, 'input.cnc'),
        output: path.join(directory, 'output.cnc'),
        edits: edit.operations,
        order: ['op1'],
    };
    const calls = [];
    const cli = async (args) => calls.push(args);
    await runCamStep(step, async () => ({ status: 'ok' }), cli, signal);
    assert.equal(calls.length, 0);
    await runCamStep(step, async () => Promise.reject(new Error('Expected preview, stats or topology')), cli, signal);
    assert.deepEqual(
        calls.map((args) => args[1]),
        ['edit', 'reorder'],
    );
    assert.equal(calls[1][2], calls[0][4]);
    assert.equal(calls[1][4], step.output);
    await assert.rejects(
        runCamStep(step, async () => Promise.reject(new Error('geometry')), cli, signal),
        /geometry/,
    );
    assert.equal(calls.length, 2);
});

test('CAM messages are validated at the webview boundary', () => {
    const ok = (value) => previewWebviewRequest(value);
    assert.ok(ok({ type: 'camDraft', draft: edit }));
    assert.ok(ok({ type: 'camAction', action: 'save', ids: [], draft: edit }));
    assert.ok(!ok({ type: 'camAction', action: 'regenerate', ids: [], draft: edit }));
    assert.ok(!ok({ type: 'camAction', action: 'save', ids: [], draft: { operations: [], order: ['a', 'a'] } }));
    assert.ok(!ok({ type: 'camDraft' }));
});

test('Setup and complete tool tables are changes even without operation edits', async (t) => {
    const { session, steps, writes } = await fixture(t);
    const draft = {
        operations: [],
        setup: { machine: 'milling', name: '2000', post_formats: [['fanuc', 'keep']] },
        tools: [],
        turning_tools: [],
    };
    session.setDraft(draft);
    assert.equal(session.state.unsaved, true);
    await session.perform('save', [], signal);
    assert.deepEqual(steps[0].setup, draft.setup);
    assert.deepEqual(steps[0].tools, []);
    assert.deepEqual(steps[0].turning_tools, []);
    assert.equal(steps[0].edits, undefined);
    assert.deepEqual(writes, ['v0+']);
    assert.equal(session.state.unsaved, false);
});

test('CLI edit recipe preserves project-only edits including empty tool tables', async (t) => {
    const { directory, source } = await fixture(t);
    const fields = {
        setup: { wcs: 'G55', post_formats: [['fanuc', 'saved']], futureSetup: { offsets: [1, 2], extra: null } },
        tools: [],
        turning_tools: [],
    };
    const calls = [];
    await runCamStep(
        { source, output: path.join(directory, 'output.cnc'), ...fields },
        async () => undefined,
        async (args) => {
            calls.push(args);
            assert.deepEqual(JSON.parse(await fs.readFile(args[args.indexOf('--recipe') + 1], 'utf8')), {
                version: 1,
                ...fields,
            });
        },
        signal,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1], 'edit');
});

test('explicit empty edits remain a valid no-op copy in CLI fallback', async (t) => {
    const { directory, source } = await fixture(t);
    const output = path.join(directory, 'copy.cnc');
    await runCamStep(
        { source, output, edits: [] },
        async () => undefined,
        async (args) => {
            assert.deepEqual(JSON.parse(await fs.readFile(args[args.indexOf('--recipe') + 1], 'utf8')), {
                version: 1,
                operations: [],
            });
            await fs.copyFile(args[2], args[4]);
        },
        signal,
    );
    assert.equal(await fs.readFile(output, 'utf8'), 'v0');
});

test('Excel/stock use the latest working copy in the same queue and never write the source', async (t) => {
    const order = [];
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    const sources = [];
    const { directory, source, session, steps, writes } = await fixture(t, undefined, {
        excel: async (step) => {
            sources.push(step.source);
            assert.equal(await fs.readFile(step.source, 'utf8'), 'v0+');
            order.push('excel');
            started.resolve();
            await gate.promise;
            await fs.writeFile(step.output, 'xlsx');
            return { sheets: ['Operations', 'Tools'] };
        },
        stock: async (step) => {
            sources.push(step.source);
            order.push('stock');
            assert.equal(await fs.readFile(step.source, 'utf8'), 'v0+');
            assert.deepEqual(step.operations, ['op1']);
            await fs.writeFile(step.output, 'stl');
            return { remaining_volume_mm3: 42 };
        },
    });
    session.setDraft(edit);
    const excel = session.exportExcel(path.join(directory, 'part.xlsx'), signal);
    await started.promise;
    const stock = session.stock(['op1'], path.join(directory, 'part.stl'), signal);
    const save = session.perform('save', [], signal);
    assert.deepEqual(order, ['excel']);
    assert.deepEqual(writes, []);
    gate.resolve();
    assert.deepEqual(await excel, { sheets: ['Operations', 'Tools'] });
    assert.deepEqual(await stock, { remaining_volume_mm3: 42 });
    await save;
    assert.equal(steps.length, 1);
    assert.deepEqual(order, ['excel', 'stock']);
    assert.deepEqual(writes, ['v0+']);
    assert.equal(await fs.readFile(source, 'utf8'), 'v0');
    for (const temporary of sources) await assert.rejects(fs.access(temporary), { code: 'ENOENT' });
});

test('a newer draft survives a calculation and a failed export preserves the working result', async (t) => {
    const gate = Promise.withResolvers();
    const { source, directory } = await fixture(t);
    let started;
    const ready = new Promise((resolve) => {
        started = resolve;
    });
    const session = new CamSession(
        source,
        async (step) => {
            started();
            await gate.promise;
            await fs.writeFile(step.output, 'working');
        },
        async () => {},
        {
            excel: async () => {
                throw Error('output busy');
            },
            stock: async () => ({}),
        },
    );
    session.setDraft(edit);
    const exported = session.exportExcel(path.join(directory, 'part.xlsx'), signal);
    await ready;
    const newer = { operations: [], setup: { wcs: 'G56' } };
    session.setDraft(newer);
    gate.resolve();
    await assert.rejects(exported, /output busy/);
    assert.deepEqual(session.state.setup, newer.setup);
    assert.equal(session.state.unsaved, true);
    assert.equal(String(session.working), 'working');
    assert.deepEqual(await fs.readdir(directory), ['part.cnc']);
});

test('Save does not erase a new draft received while writing', async (t) => {
    const { source } = await fixture(t);
    let session;
    session = new CamSession(
        source,
        async (step) => fs.writeFile(step.output, 'changed'),
        async () => {
            session.setDraft({ operations: [], tools: [] });
        },
    );
    session.setDraft(edit);
    await session.perform('save', [], signal);
    assert.equal(session.working, undefined);
    assert.deepEqual(session.state.tools, []);
    assert.equal(session.state.unsaved, true);
});

test('export fallback retains JSON and never replays real failures or cancellation', async () => {
    for (const [run, step, action] of [
        [runCamExcel, { source: 'part.cnc', output: 'part.xlsx', overwrite: true }, 'export-excel'],
        [runCamStock, { source: 'part.cnc', output: 'part.stl', operations: ['op1'] }, 'stock-removal'],
    ]) {
        const calls = [];
        const cli = async (args) => {
            calls.push(args);
            return { remaining_volume_mm3: 5 };
        };
        assert.deepEqual(await run(step, async () => ({ warm: true }), cli, signal), { warm: true });
        assert.equal(calls.length, 0);
        assert.deepEqual(
            await run(
                step,
                async () => {
                    throw Error('Expected preview, stats or topology');
                },
                cli,
                signal,
            ),
            { remaining_volume_mm3: 5 },
        );
        assert.equal(calls[0][1], action);
        for (const reason of ['geometry', 'Operation cancelled.', 'unknown method cam-stock'])
            await assert.rejects(
                run(
                    step,
                    async () => {
                        throw Error(reason);
                    },
                    cli,
                    signal,
                ),
                { message: reason },
            );
        const controller = new AbortController();
        controller.abort();
        await assert.rejects(run(step, async () => assert.fail('aborted worker called'), cli, controller.signal));
        assert.equal(calls.length, 1);
    }
});

test('cancelled stock during recalculation keeps the draft and cleans temporary files', async (t) => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-'));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const source = path.join(directory, 'part.cnc');
    await fs.writeFile(source, 'v0');
    const started = Promise.withResolvers();
    const writes = [];
    let abortOnce = true;
    const session = new CamSession(
        source,
        async (step, stepSignal) => {
            if (abortOnce) {
                abortOnce = false;
                started.resolve();
                await new Promise((_, reject) => {
                    const fail = () => reject(new Error('Operation cancelled.'));
                    if (stepSignal.aborted) fail();
                    else stepSignal.addEventListener('abort', fail, { once: true });
                });
            }
            await fs.writeFile(step.output, (await fs.readFile(step.source, 'utf8')) + '+');
        },
        async (data) => writes.push(String(data)),
        {
            excel: async () => ({}),
            stock: async () => assert.fail('stock ran after cancellation'),
        },
    );
    session.setDraft(edit);
    const controller = new AbortController();
    const pending = session.stock([], path.join(directory, 'part.stl'), controller.signal);
    await started.promise;
    controller.abort();
    await assert.rejects(pending, { message: 'Operation cancelled.' });
    assert.deepEqual(session.state.operations, edit.operations);
    assert.equal(session.working, undefined);
    assert.deepEqual(writes, []);
    await session.perform('save', [], signal);
    assert.deepEqual(writes, ['v0+']);
    assert.deepEqual(await fs.readdir(directory), ['part.cnc']);
});

test('cancelled stock keeps the recalculated working copy and continues the queue', async (t) => {
    const started = Promise.withResolvers();
    const { directory, source, session, steps, writes } = await fixture(t, undefined, {
        stock: async (_step, stockSignal) => {
            started.resolve();
            await new Promise((_, reject) => {
                const fail = () => reject(new Error('Operation cancelled.'));
                if (stockSignal.aborted) fail();
                else stockSignal.addEventListener('abort', fail, { once: true });
            });
            return {};
        },
    });
    session.setDraft(edit);
    const controller = new AbortController();
    const pending = session.stock(['op1'], path.join(directory, 'part.stl'), controller.signal);
    await started.promise;
    assert.equal(steps.length, 1);
    assert.equal(String(session.working), 'v0+');
    controller.abort();
    await assert.rejects(pending, { message: 'Operation cancelled.' });
    assert.equal(session.state.unsaved, true);
    assert.deepEqual(session.state.operations, []);
    assert.deepEqual(writes, []);
    await session.perform('save', [], signal);
    assert.deepEqual(writes, ['v0+']);
    assert.equal(await fs.readFile(source, 'utf8'), 'v0');
    assert.deepEqual(await fs.readdir(directory), ['part.cnc']);
});

test('new project and export messages reject invalid types, IDs and nonfinite numbers', () => {
    const draft = {
        operations: [{ id: 'turn1', parameters: { insert: { number: 2 } } }],
        setup: { machine: 'turning', turning_stock: [50, 0, 100, 0] },
        tools: [],
        turning_tools: [{ number: 2, name: 'Insert', insert: { number: 2, shape: 'diamond_80' } }],
    };
    for (const value of [
        { type: 'camExcel', id: 1, draft },
        { type: 'camStock', id: 2, ids: [], draft },
    ])
        assert.ok(previewWebviewRequest(value));
    for (const bad of [
        { ...draft, setup: { machine: 42 } },
        { ...draft, setup: { future: { nested: Infinity } } },
        { ...draft, setup: { future: { constructor: 'invalid' } } },
        { ...draft, setup: { wcs: { value: 'G54' } } },
        { ...draft, tools: [{ number: 1, name: 'T', diameter: '10' }] },
        { ...draft, turning_tools: [{ number: 1, name: 'T', insert: { orientation: '3' } }] },
        { ...draft, setup: { stock: [1, 2] } },
        { ...draft, tools: [{ number: 1, name: 'T', diameter: NaN }] },
        { ...draft, turning_tools: [{ number: 2, name: 'T', insert: 'bad' }] },
        { ...draft, operations: [...draft.operations, ...draft.operations] },
        {
            ...draft,
            tools: [
                { number: 1, name: 'A' },
                { number: 1, name: 'B' },
            ],
        },
    ])
        assert.equal(previewWebviewRequest({ type: 'camExcel', id: 1, draft: bad }), false);
    assert.equal(previewWebviewRequest({ type: 'camStock', id: 1, ids: ['a', 'a'], draft }), false);
    assert.equal(previewWebviewRequest({ type: 'camExcel', id: 0, draft }), false);
    assert.ok(previewWebviewRequest({ type: 'camCancel', id: 3 }));
    for (const bad of [{ type: 'camCancel' }, { type: 'camCancel', id: 0 }, { type: 'camCancel', id: '3' }])
        assert.equal(previewWebviewRequest(bad), false);
    assert.ok(previewWebviewRequest({ type: 'camSaveStock', id: 4 }));
    for (const bad of [{ type: 'camSaveStock' }, { type: 'camSaveStock', id: 0 }, { type: 'camSaveStock', id: '4' }])
        assert.equal(previewWebviewRequest(bad), false);
});

test('CAM save passes opaque setup, tool and insert fields from the webview to the worker', async (t) => {
    const { session, steps, writes } = await fixture(t);
    const original = {
        operations: [],
        setup: {
            machine: 'turning',
            wcs: 'G54',
            post_formats: [['fanuc', 'saved']],
            future: { offsets: [1, 2], extra: null },
        },
        tools: [{ number: 1, name: 'Mill', type: 'mill_flat', diameter: 10, future: { holder: 'A' } }],
        turning_tools: [
            {
                number: 2,
                name: 'Insert',
                insert: { number: 2, shape: 'diamond_80', future: [1, 2] },
                future: { holder: 'B' },
            },
        ],
    };
    const draft = structuredClone(original);
    draft.setup.wcs = 'G55';
    const request = { type: 'camAction', action: 'save', ids: [], draft };
    assert.ok(previewWebviewRequest(request));
    session.setDraft(request.draft);
    await session.perform(request.action, request.ids, signal);
    assert.deepEqual(steps[0].setup, { ...original.setup, wcs: 'G55' });
    assert.deepEqual(steps[0].tools, original.tools);
    assert.deepEqual(steps[0].turning_tools, original.turning_tools);
    assert.deepEqual(writes, ['v0+']);
});
