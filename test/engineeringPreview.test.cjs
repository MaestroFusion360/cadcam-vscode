const { importPreviewModule } = require('./previewModules.cjs');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const uri = (fsPath) => ({ scheme: 'file', fsPath, toString: () => fsPath });
const vscode = {
    workspace: {},
    Selection: undefined,
    TextEditorRevealType: undefined,
    Uri: { file: uri, joinPath: (root, ...parts) => uri(path.join(root.fsPath, ...parts)) },
    ViewColumn: { Active: -1 },
    commands: { executeCommand: async () => {} },
    window: { onDidChangeTextEditorSelection: () => ({ dispose() {} }) },
};

function loadProvider() {
    const load = Module._load;
    Module._load = function (name, ...args) {
        if (name === 'vscode') return vscode;
        if (name === './previewAssets') return { resolvePreviewAssets: async () => '/assets' };
        if (name === './previewHtml') return { previewHtml: () => '<html></html>' };
        if (name === './drawingFonts')
            return {
                drawingFontDirectories: () => [],
                drawingFontPaths: () => [],
                drawingFontUrls: async () => '',
            };
        return load.call(this, name, ...args);
    };
    try {
        return require('../out/preview/editor/engineeringPreview').EngineeringPreview;
    } finally {
        Module._load = load;
    }
}
const EngineeringPreview = loadProvider();
const file = uri('/model.dxf');
const create = () => new EngineeringPreview(uri('/extension'), () => {}, {});
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('same URI opens own their settings until openWith finishes, including failure', async () => {
    const provider = create();
    const gate = Promise.withResolvers();
    const documents = [];
    vscode.commands.executeCommand = async (_, resource) => {
        if (resource === file && documents.length === 0) {
            await gate.promise;
            documents.push(await provider.openCustomDocument(resource));
            throw Error('A failed');
        }
        documents.push(await provider.openCustomDocument(resource));
    };
    const a = provider.open(file, 'workspace-a');
    const b = provider.open(file, 'workspace-b');
    await provider.open(uri('/other.dxf'), 'independent');
    assert.deepEqual(
        documents.map((d) => d.settings),
        ['independent'],
    );
    gate.resolve();
    await assert.rejects(a, /A failed/);
    await b;
    assert.deepEqual(
        documents.map((d) => d.settings),
        ['independent', 'workspace-a', 'workspace-b'],
    );
    assert.equal((await provider.openCustomDocument(file)).settings, undefined);
});

function panel() {
    const listeners = [];
    return {
        webview: { onDidReceiveMessage: () => ({ dispose() {} }) },
        onDidChangeViewState() {},
        onDidDispose(listener) {
            listeners.push(listener);
        },
        dispose() {
            this.closed = true;
            for (const listener of listeners) listener();
        },
        reveal() {
            this.revealed = true;
        },
    };
}

test('late panel A cannot satisfy selection B even after the command has returned', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const provider = create();
    const gate = Promise.withResolvers();
    const documents = [];
    vscode.commands.executeCommand = async (_, resource) => {
        documents.push(await provider.openCustomDocument(resource));
        if (documents.length === 1) await gate.promise;
    };
    const a = provider.select(file, {});
    await tick();
    t.mock.timers.tick(15000);
    await assert.rejects(a, /Could not open/);
    const b = provider.select(file, {});
    gate.resolve();
    await tick();
    assert.equal(documents.length, 2);
    const old = panel(),
        fresh = panel();
    await provider.resolveCustomEditor(documents[0], old, {});
    await tick();
    assert.equal(old.closed, true);
    assert.ok(!old.revealed);
    await provider.resolveCustomEditor(documents[1], fresh, {});
    await tick();
    assert.equal(fresh.revealed, true);
    fresh.dispose();
    assert.equal(await b, null);
});

test('selection reuses a panel created by the preceding ordinary open', async () => {
    const provider = create();
    const current = panel();
    let commands = 0;
    vscode.commands.executeCommand = async (_, resource) => {
        commands++;
        const document = await provider.openCustomDocument(resource);
        await provider.resolveCustomEditor(document, current, {});
    };
    const opened = provider.open(file, 'workspace-a');
    const selection = provider.select(file, {});
    await opened;
    await tick();
    assert.equal(commands, 1);
    assert.equal(current.revealed, true);
    current.dispose();
    assert.equal(await selection, null);
});

function navigationFixture(t) {
    const { TraceNavigation } = require('../out/preview/trace/traceNavigation');
    const resource = uri('/part.nc');
    const source = {
        uri: resource,
        version: 1,
        lineCount: 3,
        lineAt: (index) => ({ range: { start: index, end: index } }),
    };
    const revealed = [],
        highlights = [];
    const editor = {
        document: source,
        selection: { active: { line: 1 } },
        revealRange: (range) => revealed.push(range.start),
    };
    let cursor;
    const mock = Object.assign(vscode, {
        workspace: { openTextDocument: async () => source },
        TextEditorRevealType: { InCenter: 1, InCenterIfOutsideViewport: 2 },
        Selection: class {
            constructor(start) {
                this.start = start;
            }
        },
    });
    const window = mock.window;
    mock.window = {
        visibleTextEditors: [editor],
        onDidChangeTextEditorSelection(listener) {
            cursor = listener;
            return {
                dispose() {
                    cursor = undefined;
                },
            };
        },
    };
    const nav = new TraceNavigation(resource, (id, line) => highlights.push([id, line]));
    t.after(() => {
        nav.dispose();
        vscode.window = window;
        delete vscode.workspace;
        delete vscode.TextEditorRevealType;
        delete vscode.Selection;
    });
    return { nav, source, editor, revealed, highlights, move: () => cursor?.({ textEditor: editor }) };
}

test('NC navigation binds a disk trace only to a clean document and ignores stale lines', async (t) => {
    const { nav, source, editor, revealed, highlights, move } = navigationFixture(t);
    nav.activate(1);
    source.isDirty = true;
    move();
    source.isDirty = false;
    move();
    for (const line of [0, 4, 1.5, '1']) await nav.navigate('revealTraceLine', 1, line);
    await nav.navigate('revealTraceLine', 0, 1);
    await nav.navigate('revealTraceLine', 1, 3);
    await nav.navigate('pickLine', 1, 2);
    assert.equal(editor.selection.start, 1);
    source.version++;
    move();
    await nav.navigate('pickLine', 1, 1);
    assert.deepEqual(highlights, [[1, 2]]);
    assert.deepEqual(revealed, [2, 1]);
});

test('NC picks stop after reload, disposal or a document change during editor opening', async (t) => {
    const { nav, source, editor, revealed } = navigationFixture(t);
    vscode.window.visibleTextEditors = [];
    for (const interrupt of [() => nav.activate(1, source), () => source.version++, () => nav.dispose()]) {
        nav.activate(1, source);
        vscode.window.showTextDocument = async () => {
            interrupt();
            return editor;
        };
        await nav.navigate('pickLine', 1, 1);
    }
    assert.deepEqual(revealed, []);
    assert.equal(editor.selection.active.line, 1);
});

test('NC reload during openTextDocument prevents revealing a stale editor', async (t) => {
    const { nav, source } = navigationFixture(t);
    nav.activate(2, source);
    vscode.window.visibleTextEditors = [];
    vscode.workspace.openTextDocument = async () => {
        nav.reset();
        return source;
    };
    vscode.window.showTextDocument = () => assert.fail('stale pick opened an editor');
    await nav.navigate('pickLine', 2, 1);
});

test('drawing export uses model units, orientation and safe fallback extents', async () => {
    const { drawingSheet } = await importPreviewModule('drawing/drawing-export.js');
    const box = { extmin: { x: 0.508, y: 0.593 }, extmax: { x: 210.481, y: 297.603 } };
    const fallback = [-5.48, -305.84, 221.94, 311.23];
    const sheet = drawingSheet(box, 1, fallback);
    assert.equal(sheet.widthMm, 210);
    assert.equal(sheet.heightMm, 297);
    assert.equal(sheet.viewBox[1], -297.603);
    assert.deepEqual(drawingSheet({ extmin: { x: 0, y: 0 }, extmax: { x: 210, y: 297 } }, 1, [20, -292, 185, 287]), {
        widthMm: 210,
        heightMm: 297,
        viewBox: [0, -297, 210, 297],
    });
    assert.deepEqual(drawingSheet({}, 25.4, [0, -5, 10, 5]), {
        widthMm: 254,
        heightMm: 127,
        viewBox: [0, -5, 10, 5],
    });
    assert.deepEqual(drawingSheet(box, 1, [0, -210, 297, 210]).viewBox, [0, -210, 297, 210]);
});

test('drawing PDF page dimensions are independent of raster resolution', () => {
    const { exportBytes } = require('../out/preview/editor/previewExport');
    const bytes = new Uint8Array([0xff, 0xd8]).buffer;
    for (const scale of [1, 3]) {
        const data = { kind: 'jpeg', bytes, width: 827 * scale, height: 1169 * scale, widthMm: 210, heightMm: 297 };
        const pdf = exportBytes('pdf', data, { format: 'drawing', uri: file });
        assert.match(Buffer.from(pdf).toString('latin1'), /MediaBox \[0 0 595\.276 841\.890\]/);
    }
});

test(
    'cancelling a CAM Excel request aborts its worker request and reports cancellation',
    { timeout: 15000 },
    async (t) => {
        const fs = require('node:fs/promises');
        const os = require('node:os');
        const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-host-'));
        t.after(() => fs.rm(root, { recursive: true, force: true }));
        const source = path.join(root, 'part.cnc');
        await fs.writeFile(source, 'v0');
        const started = Promise.withResolvers();
        let query;
        let workerSignal;
        const workers = {
            get: () => ({
                request(request, signal) {
                    query = request;
                    workerSignal = signal;
                    started.resolve();
                    return new Promise((_, reject) => {
                        const fail = () => reject(new Error('Operation cancelled.'));
                        if (signal.aborted) fail();
                        else signal.addEventListener('abort', fail, { once: true });
                    });
                },
            }),
        };
        const provider = new EngineeringPreview(uri('/extension'), () => {}, { append() {}, appendLine() {} }, workers);
        const messages = [];
        let listener;
        const disposers = [];
        const panel = {
            webview: {
                options: {},
                onDidReceiveMessage(callback) {
                    listener = callback;
                    return { dispose() {} };
                },
                postMessage(message) {
                    messages.push(message);
                    return Promise.resolve(true);
                },
                asWebviewUri: (value) => value,
                cspSource: 'vscode-resource:',
            },
            onDidChangeViewState() {},
            onDidDispose(callback) {
                disposers.push(callback);
            },
            dispose() {
                for (const callback of disposers) callback();
            },
        };
        const previous = vscode.window.showSaveDialog;
        vscode.window.showSaveDialog = async () => {
            const destination = path.join(root, 'out.xlsx');
            return { scheme: 'file', fsPath: destination, path: destination, toString: () => destination };
        };
        t.after(() => {
            vscode.window.showSaveDialog = previous;
        });
        const document = { uri: uri(source), dispose() {}, format: 'drawing', settings: {} };
        await provider.resolveCustomEditor(document, panel, { isCancellationRequested: false });
        await listener({
            type: 'camAction',
            action: 'save',
            ids: [],
            draft: { operations: [], tools: [{ number: 1.5, name: 'bad' }] },
        });
        assert.equal(messages.at(-1).type, 'camIdle');
        assert.match(messages.at(-1).message, /Invalid CAM/);
        const pending = listener({ type: 'camExcel', id: 1, draft: { operations: [] } });
        await started.promise;
        assert.equal(query.method, 'cam-excel');
        assert.equal(workerSignal.aborted, false);
        await listener({ type: 'camCancel', id: 1 });
        await pending;
        assert.equal(workerSignal.aborted, true);
        const result = messages.find((message) => message.type === 'camResult');
        assert.equal(result?.status, 'cancelled');
        assert.equal(result?.message, 'Operation cancelled.');
        assert.deepEqual(result?.camState, { operations: [], unsaved: false });
        assert.deepEqual(await fs.readdir(root), ['part.cnc']);
        const previousCommand = vscode.commands.executeCommand;
        const calls = [];
        vscode.commands.executeCommand = async (...args) => calls.push(args);
        t.after(() => {
            vscode.commands.executeCommand = previousCommand;
        });
        await listener({ type: 'camPostprocess' });
        assert.deepEqual(calls, [['cadcam.postprocess', document.uri]]);
        assert.equal(messages.at(-1).type, 'camIdle');
        await listener({ type: 'camDraft', draft: { operations: [{ id: 'op1', parameters: { bottom: -2 } }] } });
        await listener({ type: 'camRefresh' });
        assert.equal(messages.at(-1).type, 'reload');
        await listener({ type: 'camPostprocess' });
        assert.equal(calls.length, 1);
        assert.deepEqual(messages.at(-1), { type: 'camIdle', message: 'Save CAM changes before postprocessing.' });
        await listener({ type: 'camDraft', draft: { operations: [] } });
        panel.dispose();
    },
);

test('Only the last CAM panel asks about unsaved changes and cancellation reopens the project', async (t) => {
    const provider = create();
    const document = { uri: uri('/part.cnc'), format: 'drawing', settings: {}, dispose() {} };
    const open = async () => {
        const view = panel();
        view.webview.onDidReceiveMessage = (listener) => {
            view.receive = listener;
            return { dispose() {} };
        };
        await provider.resolveCustomEditor(document, view, { isCancellationRequested: false });
        return view;
    };
    const previous = vscode.window.showWarningMessage;
    t.after(() => {
        vscode.window.showWarningMessage = previous;
    });
    let prompts = 0;
    vscode.window.showWarningMessage = async (_text, options, discard) => {
        assert.equal(options.modal, true);
        prompts++;
        return prompts === 1 ? undefined : discard;
    };
    const reopen = t.mock.method(provider, 'open', async () => {});
    const a = await open();
    const b = await open();
    await a.receive({ type: 'camDraft', draft: { operations: [], order: ['op1'] } });
    a.dispose();
    assert.equal(prompts, 0);
    b.dispose();
    await tick();
    assert.equal(reopen.mock.callCount(), 1);
    const c = await open();
    c.dispose();
    await tick();
    assert.equal(prompts, 2);
    const d = await open();
    d.dispose();
    await tick();
    assert.equal(prompts, 2);
});

test('saved STL is the displayed stock and does not call the worker again', { timeout: 15000 }, async (t) => {
    const fs = require('node:fs/promises');
    const os = require('node:os');
    const JSZip = require('jszip');
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-stock-host-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const zip = new JSZip();
    zip.file('manifest.json', JSON.stringify({ schema: 'minicad.cnc', version: 1, units: 'mm' }));
    zip.file('drawing.dxf', '0\nEOF\n');
    zip.file('cam.json', JSON.stringify({ setup: { machine: 'milling' }, operations: [] }));
    const source = path.join(root, 'part.cnc');
    await fs.writeFile(source, await zip.generateAsync({ type: 'nodebuffer' }));
    const calls = [];
    const workers = {
        get: () => ({
            async request(request) {
                calls.push(request.method);
                assert.equal(request.method, 'cam-stock');
                await fs.writeFile(request.output, 'stock-bytes');
                return {
                    remaining_volume_mm3: 1,
                    removed_volume_mm3: 2,
                    verification: { material_removal_verified: true },
                };
            },
        }),
    };
    const provider = new EngineeringPreview(uri('/extension'), () => {}, { append() {}, appendLine() {} }, workers);
    const messages = [];
    let listener;
    const disposers = [];
    const panel = {
        webview: {
            options: {},
            onDidReceiveMessage(callback) {
                listener = callback;
                return { dispose() {} };
            },
            postMessage(message) {
                messages.push(message);
                return Promise.resolve(true);
            },
            asWebviewUri: (value) => value,
            cspSource: 'vscode-resource:',
        },
        onDidChangeViewState() {},
        onDidDispose(callback) {
            disposers.push(callback);
        },
        dispose() {
            for (const callback of disposers) callback();
        },
    };
    const document = { uri: uri(source), dispose() {}, format: 'drawing', settings: {} };
    await provider.resolveCustomEditor(document, panel, { isCancellationRequested: false });
    await listener({ type: 'camStock', id: 1, ids: [], draft: { operations: [] } });
    assert.deepEqual(calls, ['cam-stock']);
    const stockResult = messages.find((message) => message.type === 'camResult');
    assert.equal(stockResult?.status, 'ok');
    const target = path.join(root, 'saved.stl');
    const previousDialog = vscode.window.showSaveDialog;
    const previousWorkspace = vscode.workspace;
    vscode.workspace ??= {};
    const previousFs = vscode.workspace.fs;
    const written = [];
    vscode.window.showSaveDialog = async (options) => {
        assert.deepEqual(options.filters, { STL: ['stl'] });
        return { scheme: 'file', fsPath: target, path: target, toString: () => target };
    };
    vscode.workspace.fs = {
        async writeFile(destination, bytes) {
            written.push([destination.path, Buffer.from(bytes).toString()]);
            await fs.writeFile(target, bytes);
        },
    };
    t.after(() => {
        vscode.window.showSaveDialog = previousDialog;
        if (previousWorkspace) {
            vscode.workspace = previousWorkspace;
            if (previousFs === undefined) delete previousWorkspace.fs;
            else previousWorkspace.fs = previousFs;
        } else vscode.workspace = previousWorkspace;
    });
    await listener({ type: 'camSaveStock', id: 2 });
    const saved = messages.find((message) => message.type === 'camSaveStockDone' && message.id === 2);
    assert.equal(saved?.status, 'ok');
    assert.deepEqual(written, [[target, 'stock-bytes']]);
    assert.equal(await fs.readFile(target, 'utf8'), 'stock-bytes');
    assert.deepEqual(calls, ['cam-stock']);
    panel.dispose();
});

test('PDF files default to CAD/CAM and explicit opens use the same provider', async (t) => {
    const { customEditors, configurationDefaults } = require('../package.json').contributes;
    assert.equal(configurationDefaults['workbench.editorAssociations']['*.pdf'], 'cadcam.engineeringPreview');
    const editor = customEditors.find((item) =>
        item.selector.some(({ filenamePattern }) => path.matchesGlob('a.pdf', filenamePattern)),
    );
    assert.equal(editor.viewType, 'cadcam.engineeringPreview');
    assert.equal(editor.priority, 'default');
    const provider = create();
    const opens = [];
    t.mock.method(vscode.commands, 'executeCommand', async (_, resource, id) => opens.push([resource.fsPath, id]));
    await provider.open(uri('/sheet.PDF'));
    await provider.open(file);
    await provider.open(uri('/part.iso'));
    assert.deepEqual(opens, [
        ['/sheet.PDF', editor.viewType],
        ['/model.dxf', 'cadcam.engineeringPreview'],
        ['/part.iso', 'cadcam.engineeringNcPreview'],
    ]);
});
