const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { SelectionController } = require('../out/preview/editor/previewSelection');
const { oneShotWorker } = require('../out/runtime/oneShotWorker');
const { saveUserPreset, recipeDatabasePath, loadUserPresets } = require('../out/recipes/recipeStore');

async function directory(t) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'cadcam-regression-'));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    return root;
}

test('SQLite lock retries allow timers to release a competing writer', async (t) => {
    const source = { workspaceFolder: await directory(t), presetsPath: '' };
    await saveUserPreset(source, { id: 'a', name: 'A', steps: [] });
    const db = new (require('node:sqlite').DatabaseSync)(recipeDatabasePath(source));
    db.exec('BEGIN IMMEDIATE');
    const timer = setTimeout(() => db.exec('ROLLBACK'), 75);
    try {
        await saveUserPreset(source, { id: 'b', name: 'B', steps: [] });
        assert.deepEqual(
            (await loadUserPresets(source)).map((p) => p.id),
            ['a', 'b'],
        );
    } finally {
        clearTimeout(timer);
        db.close();
    }
});

test('selection ignores stale readiness and rejects malformed geometry before releasing overlays', async () => {
    const posted = [];
    const controller = new SelectionController({
        webview: {
            async postMessage(m) {
                posted.push(m);
                return true;
            },
        },
    });
    controller.load(2);
    const options = { mode: 'points', count: 1, title: 'Select' };
    const first = controller.select(options);
    controller.receive({ type: 'ready', id: 1, canSelect: true });
    assert.equal(posted.length, 0);
    controller.receive({ type: 'ready', id: 2, canSelect: true });
    const second = controller.select(options);
    assert.equal(await first, null);
    controller.receive({ type: 'selection', id: posted[0].id, points: [{ x: 0, y: 0 }] });
    controller.receive({ type: 'selection', id: posted.at(-1).id, points: [{ x: NaN, y: 1 }] });
    await assert.rejects(second, /Geometry selection/);
    assert.equal(posted.at(-1).type, 'selectionClear');
    const third = controller.select(options);
    controller.dispose();
    assert.equal(await third, null);
});

test('trace worker transfers multiple vertex pages and rejects malformed reports', async (t) => {
    const destination = path.join(await directory(t), 'trace.json');
    const draw = () =>
        oneShotWorker(
            require.resolve('../out/preview/trace/traceWorker'),
            { workerData: { destination, exitCode: 0 } },
            10000,
            { timeout: 'timeout', exit: 'exit' },
        );
    const motion = {
        move: 1,
        x_scale: 1,
        start_x: 0,
        start_y: 0,
        start_z: 0,
        end_x: 1,
        end_y: 2,
        end_z: 3,
        source_block: 5,
    };
    await writeFile(destination, JSON.stringify({ motions: Array(4097).fill(motion) }));
    const { trace } = await draw();
    const points = new Float64Array(trace.cutting);
    assert.equal(points.length, 4097 * 6);
    assert.deepEqual([...points.slice(-6)], [0, 0, 0, 1, 2, 3]);
    assert.equal(new Uint32Array(trace.lines).at(-1), 6);
    await writeFile(destination, '{');
    await assert.rejects(draw(), /valid JSON trace/);
});

test('history restores order, layer metadata and entity values across edits and branching', async () => {
    const { createDrawingStore } = await import('../resources/recipe-editor/drawing-editor/document/document-store.js');
    const store = createDrawingStore();
    store.change(() => {
        for (let x = 0; x < 3; x++) store.put({ kind: 'point', p: [x, 0] }, '0');
    });
    const initial = structuredClone(store.document);
    store.markSaved();
    store.change(() => {
        store.document.entities.reverse();
        store.find(2).p[0] = 42;
        store.document.units = 4;
    });
    const modified = structuredClone(store.document);
    store.change(() => store.remove([1, 3]));
    store.travel(true);
    assert.deepEqual(store.document, modified);
    store.travel(true);
    assert.equal(store.dirty, false);
    assert.deepEqual(store.document, initial);
    store.travel(false);
    assert.deepEqual(store.document, modified);
    store.change(() => store.remove([2]));
    assert.equal(store.canRedo(), false);
});

test('DWG build identifies the WASM URL despite formatting and refuses ambiguous input', () => {
    const { prepareDwgWorker } = require('../scripts/dwg-worker.cjs');
    const expression = "new URL( 'libredwg-web.wasm', import.meta.url ).href";
    assert.equal(prepareDwgWorker('let asset=' + expression + ';'), 'let asset="__CADCAM_DWG_WASM_URL__";');
    assert.throws(() => prepareDwgWorker('// ' + expression), /expected one/);
    assert.throws(() => prepareDwgWorker(expression + ';' + expression), /expected one/);
});

test('drawing and scene hosts reject invalid requests before starting work', () => {
    const { drawingRequest, recipeLifecycleRequest, sceneRequest } = require('../out/recipeEditor/requests');
    assert.equal(recipeLifecycleRequest({ type: 'live-rendered', id: 1 }), true);
    for (const id of [0, -1, 1.5, '1', Infinity]) {
        assert.equal(recipeLifecycleRequest({ type: 'live-rendered', id }), false);
    }
    assert.equal(drawingRequest({ type: 'new' }), false);
    assert.equal(drawingRequest({ type: 'cancel', dirty: 'false' }), false);
    assert.equal(drawingRequest({ type: 'opened', documentSource: 'file.dxf' }), true);
    assert.equal(sceneRequest({ type: 'open', id: NaN }), false);
    assert.equal(sceneRequest({ type: 'open', id: 0 }), false);
    assert.equal(sceneRequest({ type: 'open', id: -1 }), false);
    assert.equal(sceneRequest({ type: 'open', id: 1 }), true);
    assert.equal(
        sceneRequest({ type: 'topology', object: 'a', kind: 'unknown', id: 1, base: '', document: {} }),
        false,
    );
    assert.equal(sceneRequest({ type: 'apply', id: 1, base: '', document: {} }), true);
    assert.equal(sceneRequest({ type: 'save' }), true);
    assert.equal(sceneRequest({ type: 'save', id: 0 }), false);
    assert.equal(sceneRequest({ type: 'save', base: 4 }), false);
    assert.equal(sceneRequest({ type: 'save', document: 'bad' }), false);
});

test('preview messages validate ids, payloads and binary data at the host boundary', () => {
    const { previewWebviewRequest } = require('../out/preview/editor/previewMessages');
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    assert.equal(previewWebviewRequest({ type: 'load', id: 1, language: 'fanuc_mill' }), true);
    assert.equal(previewWebviewRequest({ type: 'ready', id: 1, canSelect: false }), true);
    assert.equal(
        previewWebviewRequest({
            type: 'selection',
            id: 2,
            points: [{ x: 1, y: 2 }],
        }),
        true,
    );
    assert.equal(
        previewWebviewRequest({
            type: 'export',
            id: 3,
            format: 'pdf',
            name: 'drawing.pdf',
            data: { kind: 'jpeg', bytes, width: 80, height: 60 },
        }),
        true,
    );
    assert.equal(
        previewWebviewRequest({
            type: 'export',
            id: 3,
            format: 'txt',
            name: 'drawing.txt',
            data: { kind: 'text', text: 'hello' },
        }),
        true,
    );
    for (const invalid of [
        null,
        {},
        { type: 'unknown' },
        { type: 'load', id: 0 },
        { type: 'load', id: '1' },
        { type: 'ready', id: 1, canSelect: 'yes' },
        { type: 'selection', id: 1, points: [{ x: NaN, y: 0 }] },
        { type: 'selection', id: 1, picks: [{ x: 0, y: 0, handle: 'not-hex' }] },
        { type: 'export', id: 1, format: 'pdf', name: 'a.pdf', data: { kind: 'jpeg', width: 1, height: 1 } },
        {
            type: 'export',
            id: 1,
            format: 'pdf',
            name: 'a.pdf',
            data: { kind: 'jpeg', bytes: new Uint8Array([1, 2]).buffer, width: 0, height: 1 },
        },
        { type: 'export', id: 1, format: 'txt', name: 'a.txt', data: { kind: 'text', text: 1 } },
        { type: 'pickLine', id: 1, line: 0 },
        { type: 'exportPdfDxf', id: 1, page: 1.5 },
        { type: 'sourceText', id: 0 },
    ])
        assert.equal(previewWebviewRequest(invalid), false);
});

test('sidebar and point picker messages reject malformed payloads', () => {
    const { commandViewRequest, pointPickerRequest } = require('../out/ui/webviewMessages');
    assert.equal(commandViewRequest({ ready: true }), true);
    assert.equal(commandViewRequest({ command: 'inspectDrawing' }), true);
    assert.equal(commandViewRequest({ command: '' }), false);
    assert.equal(commandViewRequest({ command: 4 }), false);
    assert.equal(commandViewRequest({ ready: 'true' }), false);
    assert.equal(pointPickerRequest({ type: 'cancel' }), true);
    assert.equal(pointPickerRequest({ type: 'done', points: [{ x: 1, y: 2 }] }), true);
    assert.equal(pointPickerRequest({ type: 'done', points: [{ x: 1, y: Infinity }] }), false);
    assert.equal(pointPickerRequest({ type: 'done', points: '1,2' }), false);
    assert.equal(pointPickerRequest({ type: 'other' }), false);
});

test('drawing history snapshots restore undo, redo and the next entity id together', async () => {
    const { createDrawingStore } = await import('../resources/recipe-editor/drawing-editor/document/document-store.js');
    const first = createDrawingStore();
    first.change(() => {
        first.put({ kind: 'point', p: [1, 2] }, '0');
        first.put({ kind: 'point', p: [3, 4] }, '0');
    });
    first.travel(true);
    const history = first.getHistoryState();
    assert.equal(history.undo.length, 0);
    assert.equal(history.redo.length, 1);
    const second = createDrawingStore();
    second.load({ entities: [], layers: { 0: { color: '#ffffff', visible: true, locked: false } } });
    assert.equal(second.restoreHistoryState(history), true);
    assert.equal(second.canRedo(), true);
    second.travel(false);
    assert.deepEqual(
        second.entities().map((entity) => [entity.id, entity.p]),
        [
            [1, [1, 2]],
            [2, [3, 4]],
        ],
    );
    const added = second.put({ kind: 'point', p: [5, 6] }, '0');
    assert.equal(added.id, 3);
    assert.equal(second.restoreHistoryState({ undo: [{ changes: 'bad' }], redo: [], nextId: 1 }), false);
    assert.equal(second.canUndo(), true);
});

test('scene drafts restore selection, tool state, history and camera', async () => {
    const { createEditorState } = await import('../resources/recipe-editor/scene-editor/state/editor-state.js');
    const { createDraftStore } = await import('../resources/recipe-editor/scene-editor/state/draft-store.js');
    const { setDocument } = await import('../resources/recipe-editor/scene-editor/document/scene-document.js');
    let stored;
    const original = createEditorState();
    original.loading = false;
    Object.assign(original, {
        sceneList: 'objects',
        selected: 1,
        selection: new Set([0, 1]),
        operation: 'primitives',
        tab: 'json',
        showProperties: true,
        primitivePlane: 'XY',
        showPrimitivePlanes: true,
        history: ['{"objects":[]}'],
        future: ['{"objects":[{}]}'],
        objects: [{ name: 'Body A' }, { name: 'Body B' }],
        view3d: {
            camera: { position: { x: 1, y: 2, z: 3 }, zoom: 1.25 },
            controls: { target: { x: 4, y: 5, z: 6 } },
            halfSpan: 80,
        },
    });
    const persist = createDraftStore({
        state: original,
        getState: () => stored,
        setState: (value) => {
            stored = value;
            return value;
        },
        setDocument,
    });
    persist.persistDraft();
    assert.deepEqual(stored.selection, [0, 1]);
    assert.deepEqual(stored.camera, { position: [1, 2, 3], target: [4, 5, 6], zoom: 1.25, halfSpan: 80 });
    const restored = createEditorState();
    restored.loading = false;
    const store = createDraftStore({
        state: restored,
        getState: () => stored,
        setState: (value) => {
            stored = value;
            return value;
        },
        setDocument,
    });
    assert.equal(store.restoreDraft(), true);
    assert.deepEqual([...restored.selection], [0, 1]);
    assert.equal(restored.selected, 1);
    assert.equal(restored.operation, 'primitives');
    assert.equal(restored.tab, 'json');
    assert.equal(restored.showProperties, true);
    assert.equal(restored.primitivePlane, 'XY');
    assert.equal(restored.showPrimitivePlanes, true);
    assert.deepEqual(restored.history, ['{"objects":[]}']);
    assert.deepEqual(restored.future, ['{"objects":[{}]}']);
    assert.deepEqual(restored.pendingCamera, {
        position: [1, 2, 3],
        target: [4, 5, 6],
        zoom: 1.25,
        halfSpan: 80,
    });
    stored.operation = 'not-an-operation';
    stored.camera = { position: [NaN, 0, 0], target: [0, 0, 0], zoom: 1, halfSpan: 10 };
    const invalid = createEditorState();
    invalid.loading = false;
    const invalidStore = createDraftStore({
        state: invalid,
        getState: () => stored,
        setState: (value) => {
            stored = value;
            return value;
        },
        setDocument,
    });
    assert.equal(invalidStore.restoreDraft(), true);
    assert.equal(invalid.operation, 'primitives');
    assert.equal(invalid.pendingCamera, undefined);
});

test('idle scene workers are evicted and cannot restart after disposal', async (t) => {
    const { SceneWorkers } = require('../out/minicad/sceneWorkers');
    t.mock.timers.enable({ apis: ['Date', 'setInterval'] });
    const workers = new SceneWorkers(1, 1000);
    t.after(() => workers.dispose());
    const settings = { launchers: { minicad: { path: process.execPath } }, workingDirectory: process.cwd() };
    const first = workers.get(settings);
    t.mock.timers.tick(1001);
    assert.notEqual(workers.get(settings), first);
    await assert.rejects(first.warmUp(), /cancelled/);
});

test('drawing size checks reject oversized and empty input before decoding', async (t) => {
    const { readBoundedFile } = require('../out/runtime/readBoundedFile');
    const file = path.join(await directory(t), 'drawing.dxf');
    await writeFile(file, '');
    await assert.rejects(readBoundedFile(file, 3), /non-empty drawing/);
    await writeFile(file, 'abcd');
    await assert.rejects(readBoundedFile(file, 3), /non-empty drawing/);
    assert.equal((await readBoundedFile(file, 4)).toString(), 'abcd');
    await assert.rejects(readBoundedFile(file, 4, AbortSignal.abort()), { name: 'AbortError' });
});

test('history handles appending and trimming multiple entities without changing their order', async () => {
    const { createDrawingStore } = await import('../resources/recipe-editor/drawing-editor/document/document-store.js');
    const store = createDrawingStore();
    store.change(() => {
        for (let x = 0; x < 5; x++) store.put({ kind: 'point', p: [x, 0] }, '0');
    });
    const ids = () => store.entities().map((e) => e.id);
    store.change(() => store.remove([4, 5]));
    store.travel(true);
    assert.deepEqual(ids(), [1, 2, 3, 4, 5]);
    store.travel(false);
    assert.deepEqual(ids(), [1, 2, 3]);
    store.change(() => store.remove([2]));
    store.travel(true);
    assert.deepEqual(ids(), [1, 2, 3]);
    store.travel(true);
    store.travel(true);
    assert.deepEqual(ids(), []);
    store.travel(false);
    assert.deepEqual(ids(), [1, 2, 3, 4, 5]);
});

test('failed fit restores drawing, history, selection, viewport and rendered data', async () => {
    const { createDrawingStore } = await import('../resources/recipe-editor/drawing-editor/document/document-store.js');
    const { createDocumentIo } = await import('../resources/recipe-editor/drawing-editor/io/document-io.js');
    const store = createDrawingStore();
    store.change(() => store.put({ kind: 'point', p: [3, 4] }, '0'));
    store.setSelection([1]);
    let rendered;
    const viewport = {
        zoom: 2,
        ox: 3,
        oy: 4,
        setView(view) {
            Object.assign(this, view);
        },
        fit() {
            this.zoom = 10;
            throw Error('fit failed');
        },
    };
    function refresh() {
        rendered = structuredClone({ entities: store.entities(), zoom: viewport.zoom });
    }
    refresh();
    const snapshot = () =>
        structuredClone({
            document: store.document,
            history: store.getHistoryState(),
            selection: [...store.selection],
            rendered,
            view: [viewport.zoom, viewport.ox, viewport.oy],
        });
    const before = snapshot();
    const io = createDocumentIo({ store, viewport, refresh, nativeView: { open() {} } });
    assert.throws(() => io.load({ ...store.document, entities: [] }), /fit failed/);
    assert.deepEqual(snapshot(), before);
});

test('scoped drawing transactions preserve order, history, selection and saved state across failures', async () => {
    const { createDrawingStore } = await import('../resources/recipe-editor/drawing-editor/document/document-store.js');
    const store = createDrawingStore();
    store.change(() => {
        for (let x = 0; x < 5; x++) store.put({ kind: 'point', p: [x, 0] }, '0');
    }, []);
    store.markSaved();
    const initial = structuredClone(store.document);
    store.change(() => store.remove([5, 4]), []);
    store.travel(true);
    assert.deepEqual(store.document, initial);
    assert.equal(store.dirty, false);
    store.change(() => {
        store.remove([2]);
        store.put({ kind: 'point', p: [5, 0] }, '0');
    }, []);
    const modified = structuredClone(store.document);
    store.travel(true);
    assert.deepEqual(store.document, initial);
    assert.equal(store.dirty, false);
    store.travel(false);
    assert.deepEqual(store.document, modified);
    store.setSelection([1]);
    const history = store.getHistoryState();
    assert.throws(
        () =>
            store.change(() => {
                store.find(1).p[0] = NaN;
                store.remove([3]);
                store.clearSelection();
            }, [1]),
        /Invalid document/,
    );
    assert.deepEqual(store.document, modified);
    assert.deepEqual(store.getHistoryState(), history);
    assert.deepEqual([...store.selection], [1]);
    store.travel(true);
    assert.deepEqual(store.document, initial);
});
