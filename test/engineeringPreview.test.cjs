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
    commands: {},
    window: { onDidChangeTextEditorSelection: () => ({ dispose() {} }) },
};

function loadProvider() {
    const load = Module._load;
    Module._load = function (name, ...args) {
        if (name === 'vscode') return vscode;
        if (name === './previewAssets') return { resolvePreviewAssets: async () => '/assets' };
        if (name === './previewHtml') return { previewHtml: () => '<html></html>' };
        if (name === '../drawingFonts')
            return {
                drawingFontDirectories: () => [],
                drawingFontPaths: () => [],
                drawingFontUrls: async () => '',
            };
        return load.call(this, name, ...args);
    };
    try {
        return require('../out/preview/engineeringPreview').EngineeringPreview;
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
    const { TraceNavigation } = require('../out/preview/traceNavigation');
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
    const { drawingSheet } = await import('../src/preview/webview/drawing-export.js');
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
    const { exportBytes } = require('../out/preview/previewExport');
    const bytes = new Uint8Array([0xff, 0xd8]).buffer;
    for (const scale of [1, 3]) {
        const data = { kind: 'jpeg', bytes, width: 827 * scale, height: 1169 * scale, widthMm: 210, heightMm: 297 };
        const pdf = exportBytes('pdf', data, { format: 'drawing', uri: file });
        assert.match(Buffer.from(pdf).toString('latin1'), /MediaBox \[0 0 595\.276 841\.890\]/);
    }
});
