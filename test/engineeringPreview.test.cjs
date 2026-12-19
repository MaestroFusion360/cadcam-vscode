const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');

const uri = (fsPath) => ({ scheme: 'file', fsPath, toString: () => fsPath });
const vscode = {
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
