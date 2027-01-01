const assert = require('node:assert/strict');
const { access, mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const vscode = require('vscode');
const { drawingPdf } = require('./pdfFixture.cjs');

async function checkPreviewMarkup(extensionUri) {
    const { resolvePreviewAssets } = require('../out/preview/editor/previewAssets');
    const { previewHtml } = require('../out/preview/editor/previewHtml');
    const assets = vscode.Uri.file(await resolvePreviewAssets(extensionUri.fsPath));
    const pdf = vscode.Uri.joinPath(extensionUri, 'out', 'preview', 'pdfjs');
    const codicons = vscode.Uri.joinPath(assets, 'vendor', 'codicons');
    const css = await readFile(vscode.Uri.joinPath(codicons, 'codicon.css').fsPath, 'utf8');
    const font = /url\("\.\/([^?"]+)/.exec(css)?.[1];
    assert.equal(font, 'codicon.ttf');
    await access(vscode.Uri.joinPath(codicons, font).fsPath);
    const viewerCss = await readFile(vscode.Uri.joinPath(assets, 'viewer.css').fsPath, 'utf8');
    const camCss = await readFile(vscode.Uri.joinPath(assets, 'cam-panel.css').fsPath, 'utf8');
    assert.doesNotMatch(viewerCss, /\.cam-operation-panel|@import/);
    assert.doesNotMatch(camCss, /@import/);
    for (const selector of ['.cam-operation-panel', '.cam-menu', '.cam-operation-summary'])
        assert.ok(camCss.includes(selector), selector);
    assert.ok(viewerCss.includes('.cam-checkbox-control'));

    const source = 'https://preview.test';
    const webview = {
        cspSource: source,
        asWebviewUri: (uri) => uri.with({ scheme: 'https', authority: 'preview.test' }),
    };
    for (const [file, format, app] of [
        ['sample.nc', 'nc', 'egp'],
        ['sample.mpf', 'nc', 'egp'],
        ['sample.h', 'nc', 'egp'],
        ['sample.cnc', 'drawing', 'minicad'],
        ['sample.dwg', 'drawing', 'minicad'],
        ['sample.step', 'step'],
        ['sample.stl', 'stl'],
        ['sample.pdf', 'pdf'],
    ]) {
        const html = previewHtml(webview, assets, pdf, { uri: vscode.Uri.joinPath(extensionUri, file), format }, app);
        assert.equal(html.includes('/cam-panel.css'), file.endsWith('.cnc'));
        assert.match(html, /href="[^"]+\/vendor\/codicons\/codicon\.css"/);
        assert.ok(html.includes(`font-src ${source} `));
        if (format === 'pdf') assert.match(html, /id="export-dxf"[^>]+disabled>DXF</);
        else assert.doesNotMatch(html, /id="export-dxf"/);
        for (const [, icon] of html.matchAll(/class="codicon codicon-([\w-]+)/g)) {
            assert.ok(css.includes(`.codicon-${icon}:before`), `Missing Codicon ${icon} for ${file}`);
        }
        if (format === 'nc') {
            assert.match(html, /<\/header>\s+<div id="trace-readout"[\s\S]*?<main id="viewport"/);
            assert.match(html, /id="kinematics"[^>]+disabled/);
            assert.match(html, /id="diagnostics-resize"[^>]+role="separator"[^>]+aria-controls="status"/);
            assert.match(html, /id="trace-tool" for="trace-position"/);
            assert.deepEqual(
                [...html.matchAll(/id="trace-([xyzijkf])" for="trace-position"/g)].map(([, axis]) => axis),
                ['x', 'y', 'z', 'i', 'j', 'k', 'f'],
            );
            for (const [id, pressed] of [
                ['rapid', true],
                ['dashed', false],
            ]) {
                assert.match(html, new RegExp(`<button[^>]+id="${id}"[^>]+aria-pressed="${pressed}"`));
            }
        } else assert.doesNotMatch(html, /id="trace-readout"/);
    }
}

function recipeDebugClient(panel) {
    let sequence = 0;
    const pending = new Map();
    const subscription = panel.webview.onDidReceiveMessage((message) => {
        if (!message || message.type !== 'debug-response' || typeof message.id !== 'number') return;
        const request = pending.get(message.id);
        if (!request) return;
        pending.delete(message.id);
        clearTimeout(request.timer);
        if (typeof message.error === 'string') request.reject(new Error(message.error));
        else request.resolve(message.state);
    });
    return {
        request(action, fields = {}, timeout = 1500) {
            return new Promise((resolve, reject) => {
                const id = ++sequence;
                const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`Recipe editor debug request timed out: ${action}`));
                }, timeout);
                pending.set(id, { resolve, reject, timer });
                void Promise.resolve(panel.webview.postMessage({ type: 'debug-request', id, action, ...fields })).catch(
                    (error) => {
                        const request = pending.get(id);
                        if (!request) return;
                        pending.delete(id);
                        clearTimeout(timer);
                        request.reject(error);
                    },
                );
            });
        },
        dispose() {
            subscription.dispose();
            for (const request of pending.values()) {
                clearTimeout(request.timer);
                request.reject(new Error('Recipe editor debug client disposed.'));
            }
            pending.clear();
        },
    };
}

async function waitForRecipePanels(before, count = 1, timeout = 15000) {
    const { recipeWebviewPanels } = require('../out/recipeEditor/webview');
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
        const panels = recipeWebviewPanels().filter((item) => !before.has(item));
        if (panels.length >= count) return panels.slice(0, count);
        await delay(25);
    }
    throw new Error('Recipe editor panel was not created.');
}

async function waitForRecipePanel(before, timeout = 15000) {
    return (await waitForRecipePanels(before, 1, timeout))[0];
}

async function waitForRecipeState(client, predicate, timeout = 15000) {
    const deadline = Date.now() + timeout;
    let last;
    while (Date.now() < deadline) {
        try {
            last = await client.request('snapshot', {}, 1200);
            if (predicate(last)) return last;
        } catch {
            // The webview can be between document loads while it reloads.
        }
        await delay(60);
    }
    throw new Error(`Recipe editor state did not settle: ${JSON.stringify(last)}`);
}

const stateRestoreDrawing = [
    '0',
    'SECTION',
    '2',
    'ENTITIES',
    '0',
    'LINE',
    '8',
    '0',
    '10',
    '0',
    '20',
    '0',
    '11',
    '10',
    '21',
    '0',
    '0',
    'ENDSEC',
    '0',
    'EOF',
    '',
].join('\n');

async function checkRecipeEditorMultipleDocuments(extension, root) {
    const { openDrawingEditor } = require('../out/recipeEditor/drawing');
    const { recipeWebviewPanels } = require('../out/recipeEditor/webview');
    const firstSource = path.join(root, 'state-restore-multi-a.dxf');
    const secondSource = path.join(root, 'state-restore-multi-b.dxf');
    await Promise.all([writeFile(firstSource, stateRestoreDrawing), writeFile(secondSource, stateRestoreDrawing)]);
    const before = new Set(recipeWebviewPanels());
    const apply = async () => ({ status: 'ok', steps: [], files: [] });
    const firstPending = openDrawingEditor(extension.extensionUri, {
        mode: 'edit',
        source: firstSource,
        apply,
    });
    const secondPending = openDrawingEditor(extension.extensionUri, {
        mode: 'edit',
        source: secondSource,
        apply,
    });
    let panels = [];
    const clients = [];
    try {
        panels = await waitForRecipePanels(before, 2);
        for (const panel of panels) clients.push(recipeDebugClient(panel));
        const initial = await Promise.all(
            clients.map((client) => waitForRecipeState(client, (value) => value?.loaded === true)),
        );
        const firstIndex = initial.findIndex((value) => value.documentSource === firstSource);
        const secondIndex = initial.findIndex((value) => value.documentSource === secondSource);
        assert.notEqual(firstIndex, -1);
        assert.notEqual(secondIndex, -1);
        const firstClient = clients[firstIndex];
        const secondClient = clients[secondIndex];
        await firstClient.request('click', { selector: '#all' });
        await waitForRecipeState(firstClient, (value) => value?.view?.selection?.length === 1);
        const untouched = await waitForRecipeState(secondClient, (value) => value?.loaded === true);
        assert.equal(untouched.view.selection.length, 0);
        assert.equal(untouched.documentSource, secondSource);
        panels[firstIndex].dispose();
        await firstPending;
        const remaining = await waitForRecipeState(secondClient, (value) => value?.loaded === true);
        assert.equal(remaining.documentSource, secondSource);
        assert.equal(remaining.document.entities.length, 1);
        assert.equal(recipeWebviewPanels().filter((panel) => !before.has(panel)).length, 1);
    } finally {
        for (const client of clients) client.dispose();
        for (const panel of panels) panel.dispose();
        await Promise.all([firstPending.catch(() => undefined), secondPending.catch(() => undefined)]);
    }
}

async function checkRecipeEditorLoadFailure(extension, root) {
    const { openDrawingEditor } = require('../out/recipeEditor/drawing');
    const { recipeWebviewPanels } = require('../out/recipeEditor/webview');
    const source = path.join(root, 'state-restore-broken.json');
    await writeFile(source, '{');
    const before = new Set(recipeWebviewPanels());
    const pending = openDrawingEditor(extension.extensionUri, {
        mode: 'edit',
        source,
        apply: async () => ({ status: 'ok', steps: [], files: [] }),
    });
    let panel;
    let debug;
    try {
        panel = await waitForRecipePanel(before);
        debug = recipeDebugClient(panel);
        const failed = await waitForRecipeState(debug, (value) => value?.loaded === false);
        assert.equal(failed.mode, 'edit');
        await writeFile(source, JSON.stringify({ format: 'MiniCAD-JS', version: 1, dxf: stateRestoreDrawing }));
        await vscode.commands.executeCommand('workbench.action.webview.reloadWebviewAction');
        const recovered = await waitForRecipeState(
            debug,
            (value) => value?.loaded === true && value?.document?.entities?.length === 1,
        );
        assert.equal(recovered.documentSource, source);
        assert.equal(recovered.dirty, false);
    } finally {
        debug?.dispose();
        panel?.dispose();
        await pending;
    }
}

async function checkDrawingSheets(extension, root) {
    const { openDrawingEditor } = require('../out/recipeEditor/drawing');
    const { recipeWebviewPanels } = require('../out/recipeEditor/webview');
    const before = new Set(recipeWebviewPanels());
    let applyCalls = 0;
    const pending = openDrawingEditor(extension.extensionUri, {
        mode: 'create',
        apply: async () => {
            applyCalls++;
            return { status: 'ok', steps: [], files: [] };
        },
    });
    const oldDialog = vscode.window.showSaveDialog;
    const file = path.join(root, 'sheets.json');
    let panel, debug;
    try {
        panel = await waitForRecipePanel(before);
        debug = recipeDebugClient(panel);
        await waitForRecipeState(debug, (state) => state?.loaded);
        const click = (selector) => debug.request('click', { selector });
        await click('#sheet-manager');
        await click('.sheet-grid input');
        await click('#sheet-dialog .primary');
        await waitForRecipeState(debug, (state) => state?.dirty && state.document?.layers?.FRAME);
        await click('#sheet-title');
        await debug.request('set-value', { selector: '[name="DRAWING_NUMBER"]', value: 'MC-123' });
        await click('#sheet-dialog .primary');
        await click('#sheet-manager');
        await click('.sheet-body > button');
        await click('#sheet-dialog .primary');
        vscode.window.showSaveDialog = async () => vscode.Uri.file(file);
        await click('#save');
        await waitForRecipeState(debug, (state) => state?.loaded && !state.dirty);
        const saved = JSON.parse(await readFile(file, 'utf8'));
        assert.match(saved.dxf, /MINICAD_SHEETS/);
        assert.ok(saved.dxf.split('MC-123').length >= 5);
        assert.match(saved.dxf, /a4-vertical2/);

        const dxfFile = path.join(root, 'sheets.dxf');
        vscode.window.showSaveDialog = async () => vscode.Uri.file(dxfFile);
        await click('#save-dxf');
        let dxf = '';
        const deadline = Date.now() + 2000;
        while (Date.now() < deadline) {
            try {
                dxf = await readFile(dxfFile, 'utf8');
                break;
            } catch {
                await new Promise((resolve) => setTimeout(resolve, 20));
            }
        }
        assert.match(dxf, /MINICAD_SHEETS/);
        assert.match(dxf, /MC-123/);
        assert.match(dxf, /LINE/);
        assert.equal(applyCalls, 0);
    } finally {
        vscode.window.showSaveDialog = oldDialog;
        debug?.dispose();
        panel?.dispose();
        await pending;
    }
}

async function checkDrawingClipboardHotkeys(extension, root) {
    const { openDrawingEditor } = require('../out/recipeEditor/drawing');
    const { recipeWebviewPanels } = require('../out/recipeEditor/webview');
    const source = path.join(root, 'clipboard.dxf');
    await writeFile(source, stateRestoreDrawing);
    const before = new Set(recipeWebviewPanels());
    const pending = openDrawingEditor(extension.extensionUri, {
        mode: 'edit',
        source,
        apply: async () => ({ status: 'ok', steps: [], files: [] }),
    });
    let panel, debug;
    try {
        panel = await waitForRecipePanel(before);
        debug = recipeDebugClient(panel);
        await waitForRecipeState(debug, (state) => state?.loaded === true && state?.document?.entities?.length === 1);
        const click = (selector) => debug.request('click', { selector });
        const setValue = (selector, value) => debug.request('set-value', { selector, value });
        const press = (key, code) => debug.request('press-key', { selector: '#canvas', key, code, ctrlKey: true });
        const pickPoint = async (x, y, tool) => {
            await setValue('#coordinate', String(x));
            await setValue('#coordinate-y', String(y));
            await click('#apply');
            await waitForRecipeState(debug, (state) => state?.view?.tool === tool);
        };
        await click('#all');
        await waitForRecipeState(debug, (state) => state?.view?.selection?.length === 1);

        await press('\u0441', 'KeyC');
        await waitForRecipeState(debug, (state) => state?.view?.tool === 'Copy base point');
        await pickPoint(0, 0, 'Select');

        await press('\u043c', 'KeyV');
        await waitForRecipeState(debug, (state) => state?.view?.tool === 'Paste insertion point');
        await pickPoint(20, 0, 'Select');
        await waitForRecipeState(debug, (state) => state?.document?.entities?.length === 2);

        await press('\u0447', 'KeyX');
        await waitForRecipeState(debug, (state) => state?.view?.tool === 'Cut base point');
        await pickPoint(20, 0, 'Select');
        await waitForRecipeState(debug, (state) => state?.document?.entities?.length === 1);
    } finally {
        debug?.dispose();
        panel?.dispose();
        await pending;
    }
}

async function checkRecipeEditorStateRestoration(extension, root) {
    const { openDrawingEditor } = require('../out/recipeEditor/drawing');
    const { openSceneEditor } = require('../out/recipeEditor/scene');
    const { recipeWebviewPanels } = require('../out/recipeEditor/webview');
    const source = path.join(root, 'state-restore.dxf');
    await writeFile(source, stateRestoreDrawing);
    const before = new Set(recipeWebviewPanels());
    const pending = openDrawingEditor(extension.extensionUri, {
        mode: 'edit',
        source,
        apply: async () => ({ status: 'ok', steps: [], files: [] }),
    });
    let panel;
    let debug;
    try {
        panel = await waitForRecipePanel(before);
        debug = recipeDebugClient(panel);
        let state = await waitForRecipeState(
            debug,
            (value) => value?.loaded === true && value?.document?.entities?.length === 1,
        );
        const initialZoom = state.view.view.zoom;
        await debug.request('click', { selector: '#all' });
        state = await waitForRecipeState(debug, (value) => value?.view?.selection?.length === 1);
        await debug.request('click', { selector: '[data-mode="Line"]' });
        state = await waitForRecipeState(debug, (value) => value?.view?.tool === 'Line');
        await debug.request('click-at', { selector: '#canvas', x: 180, y: 180 });
        await debug.request('click-at', { selector: '#canvas', x: 360, y: 180 });
        state = await waitForRecipeState(
            debug,
            (value) => value?.dirty === true && value?.document?.entities?.length === 2,
        );
        assert.ok(state.view.history.undo.length > 0);
        assert.ok(state.view.history.nextId > 2);
        const editedCount = state.document.entities.length;
        await debug.request('click', { selector: '#undo' });
        await waitForRecipeState(debug, (value) => value?.document?.entities?.length === editedCount - 1);
        await debug.request('click', { selector: '#redo' });
        await waitForRecipeState(debug, (value) => value?.document?.entities?.length === editedCount);
        await debug.request('click', { selector: '[data-mode="Line"]' });
        await waitForRecipeState(debug, (value) => value?.view?.tool === 'Line');
        await debug.request('click', { selector: '#all' });
        await waitForRecipeState(debug, (value) => value?.view?.selection?.length === editedCount);
        await debug.request('set-value', { selector: '#drawing-units', value: 'in' });
        await waitForRecipeState(debug, (value) => value?.view?.displayUnit === 'in');
        await debug.request('click', { selector: '#grid' });
        await waitForRecipeState(debug, (value) => value?.view?.grid === false);
        await debug.request('wheel', { selector: '#canvas', deltaY: -400 });
        state = await waitForRecipeState(debug, (value) => value?.view?.view?.zoom !== initialZoom);
        const beforeReload = state.view;
        await waitForRecipeState(
            debug,
            (value) =>
                value?.draft?.dirty === true &&
                value?.draft?.selection?.length === editedCount &&
                value?.draft?.displayUnit === 'in' &&
                value?.draft?.tool === 'Line',
        );
        await vscode.commands.executeCommand('workbench.action.webview.reloadWebviewAction');
        state = await waitForRecipeState(
            debug,
            (value) =>
                value?.loaded === true &&
                value?.document?.entities?.length === editedCount &&
                value?.view?.selection?.length === editedCount,
        );
        assert.equal(state.dirty, true);
        assert.equal(state.view.tool, 'Line');
        assert.equal(state.view.displayUnit, 'in');
        assert.equal(state.view.grid, false);
        assert.equal(state.view.view.zoom, beforeReload.view.zoom);
        assert.equal(state.view.view.ox, beforeReload.view.ox);
        assert.equal(state.view.view.oy, beforeReload.view.oy);
        assert.equal(state.view.history.undo.length, beforeReload.history.undo.length);
        assert.equal(state.view.history.redo.length, beforeReload.history.redo.length);
        assert.deepEqual(state.view.selection, beforeReload.selection);
        const originalColumn = panel.viewColumn;
        await vscode.commands.executeCommand('workbench.action.moveEditorToNextGroup');
        state = await waitForRecipeState(
            debug,
            (value) => panel.visible && panel.viewColumn !== originalColumn && value?.loaded === true,
        );
        assert.equal(state.dirty, true);
        assert.deepEqual(state.view.selection, beforeReload.selection);
        assert.equal(state.document.entities.length, editedCount);
        await vscode.commands.executeCommand('workbench.action.moveEditorToPreviousGroup');
        await waitForRecipeState(
            debug,
            (value) => panel.visible && panel.viewColumn === originalColumn && value?.loaded === true,
        );
        const note = path.join(root, 'state-restore-note.txt');
        await writeFile(note, 'state\n');
        await vscode.window.showTextDocument(vscode.Uri.file(note), {
            viewColumn: vscode.ViewColumn.Active,
            preview: true,
        });
        panel.reveal(vscode.ViewColumn.Active);
        state = await waitForRecipeState(debug, (value) => value?.loaded === true);
        assert.equal(state.dirty, true);
        assert.equal(state.document.entities.length, editedCount);
        assert.equal(state.view.selection.length, editedCount);
        await debug.request('click', { selector: '#undo' });
        await waitForRecipeState(debug, (value) => value?.document?.entities?.length === editedCount - 1);
        assert.equal(state.view.history.nextId, beforeReload.history.nextId);
        await waitForRecipeState(
            debug,
            (value) => value?.draft?.dirty === true && value?.view?.history?.redo?.length > 0,
        );
        const originalSaveDialog = vscode.window.showSaveDialog;
        const saveDialog = Promise.withResolvers();
        vscode.window.showSaveDialog = () => saveDialog.promise;
        try {
            await debug.request('click', { selector: '#save' });
            await delay(50);
            await vscode.commands.executeCommand('workbench.action.webview.reloadWebviewAction');
            await delay(100);
            saveDialog.resolve(undefined);
            state = await waitForRecipeState(
                debug,
                (value) => value?.loaded === true && value?.document?.entities?.length === editedCount - 1,
            );
            assert.equal(state.dirty, true);
            assert.equal(state.documentSource, source);
        } finally {
            vscode.window.showSaveDialog = originalSaveDialog;
        }
    } finally {
        debug?.dispose();
        panel?.dispose();
        await pending;
    }

    const sceneSource = path.join(root, 'state-restore-scene.json');
    await writeFile(sceneSource, '{}\n');
    const sceneBefore = new Set(recipeWebviewPanels());
    const scenePending = openSceneEditor(extension.extensionUri, {
        inspect: async () => ({}),
        workingDirectory: root,
        workspaceFolder: root,
    });
    let scenePanel;
    let sceneDebug;
    try {
        scenePanel = await waitForRecipePanel(sceneBefore);
        sceneDebug = recipeDebugClient(scenePanel);
        let state = await waitForRecipeState(sceneDebug, (value) => value?.loading === false);
        await scenePanel.webview.postMessage({
            type: 'loaded',
            kind: 'scene',
            document: { version: 1, objects: [{ name: 'Body A' }, { name: 'Body B' }] },
            base: '',
            errors: [],
        });
        state = await waitForRecipeState(sceneDebug, (value) => value?.objects?.length === 2);
        await sceneDebug.request('click', { selector: '#all' });
        state = await waitForRecipeState(sceneDebug, (value) => value?.selection?.length === 2);
        await sceneDebug.request('set-value', { selector: '#operation-kind', value: 'section' });
        state = await waitForRecipeState(sceneDebug, (value) => value?.operation === 'section');
        await waitForRecipeState(
            sceneDebug,
            (value) => value?.draft?.operation === 'section' && value?.draft?.selection?.length === 2,
        );
        const beforeReload = state;
        await vscode.commands.executeCommand('workbench.action.webview.reloadWebviewAction');
        state = await waitForRecipeState(
            sceneDebug,
            (value) => value?.loading === false && value?.objects?.length === 2 && value?.selection?.length === 2,
        );
        assert.equal(state.operation, 'section');
        assert.deepEqual(state.selection, beforeReload.selection);
        assert.equal(state.selected, beforeReload.selected);
    } finally {
        sceneDebug?.dispose();
        scenePanel?.dispose();
        await scenePending;
    }
}

exports.run = async function () {
    const extension = vscode.extensions.getExtension('MaestroFusion360.cadcam-vscode');
    assert.ok(extension);
    await extension.activate();
    await vscode.commands.executeCommand('setContext', 'vscode.chat.tools.global.autoApprove.testMode', true);
    await vscode.workspace
        .getConfiguration('chat')
        .update('tools.global.autoApprove', true, vscode.ConfigurationTarget.Global);
    await checkPreviewMarkup(extension.extensionUri);
    const { views, viewsContainers } = extension.packageJSON.contributes;
    const [container] = viewsContainers.activitybar;
    assert.ok(container);
    // Opening each view alone also succeeds if VS Code falls back to Explorer.
    // Open the Activity Bar container itself to validate its registration.
    await vscode.commands.executeCommand(`workbench.view.extension.${container.id}`);
    const tested = new Set();
    async function command(id, request) {
        tested.add('cadcam.' + id);
        const result = await vscode.commands.executeCommand('cadcam.' + id, request);
        assert.equal(result?.status, 'ok', result?.error);
        return result;
    }

    await command('start');
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab?.input?.viewType?.endsWith('cadcam.start'), true);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const folder = vscode.workspace.workspaceFolders[0].uri;
    const root = folder.fsPath;
    const applicationSettings = Object.entries(extension.packageJSON.contributes.configuration.properties).filter(
        ([key]) => /^cadcam\.(minicad|egp)\./.test(key),
    );
    assert.deepEqual(applicationSettings.map(([key]) => key).sort(), [
        'cadcam.egp.cliPath',
        'cadcam.egp.guiPath',
        'cadcam.minicad.cliPath',
        'cadcam.minicad.guiPath',
    ]);
    // A union with object replaces the Settings text box with an Edit in settings.json link.
    for (const [key, schema] of applicationSettings) {
        assert.equal(schema.type, 'string', `${key} must have a text box in Settings`);
    }
    const config = vscode.workspace.getConfiguration('cadcam', folder);
    const target = vscode.ConfigurationTarget.Workspace;
    const script = path.join(root, 'cli with spaces.cjs');
    await writeFile(
        script,
        String.raw`
const fs = require('node:fs');
const path = require('node:path');
const [app, ...args] = process.argv.slice(2);
const output = args.indexOf('-o');
if (app === 'minicad-gui') {
    fs.writeFileSync('minicad-gui.json', JSON.stringify(args));
    process.exit();
}
if (app === 'egp-gui') {
    fs.writeFileSync('egp-gui.json', JSON.stringify(args));
    setInterval(() => { if (fs.existsSync('egp-gui-close')) process.exit(0); }, 40);
    setTimeout(() => process.exit(2), 10000);
    return;
}
let report = { app, args, cwd: process.cwd() };
if (output >= 0) {
    const destination = args[output + 1];
    if (args[0] === 'batch' || args[0] === 'batch-export') {
        fs.mkdirSync(destination);
        fs.writeFileSync(path.join(destination, 'batch.json'), JSON.stringify(report));
    } else {
        if (args[0] === 'render') {
            fs.writeFileSync(destination, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" /></svg>');
        } else if(args[0]==='analyze' && path.basename(args[1])==='source.nc') {
            fs.writeFileSync(destination,JSON.stringify({complete:true,statistics:{total_length:fs.readFileSync(args[1],'utf8').includes('X20')?20:10},diagnostics:[]}));
        } else if (args[0] === 'trace') {
            fs.writeFileSync(destination, JSON.stringify({ ok: true, complete: true, diagnostics: [],
                motions: [{ move: 1, start_x: 0, start_y: 0, start_z: 0, end_x: 10, end_y: 3, end_z: 0, x_scale: 1 }] }));
        } else {
            fs.writeFileSync(destination, JSON.stringify(report));
        }
    }
    if (args[0] === 'cam' && args[1] === 'postprocess') {
        report.source = args[2];
        report.files = [destination];
    }
}
if (args[0] === 'cam' && args[1] === 'list') {
    Object.assign(report, {
        setup: { machine: 'milling', lcs: 'wcs', wcs: 'G54', stock: [0, 1, 0, 1, -1, 0] },
        operations: [{ lcs: 'wcs', parameters: { tool: 1 } }],
        tools: [{ number: 1, type: 'mill_flat' }],
    });
}
if (args[0] === 'simulate' && args.includes('--verify')) {
    const hash = (file) => require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const manifest = args[args.indexOf('--bundle') + 1];
    report = { kind: 'egp.simulation.verification', version: 1, dialect: JSON.parse(fs.readFileSync(manifest)).dialect,
        programSha256: hash(args[1]), manifestSha256: hash(manifest), completion: 'complete', verdict: 'passed',
        analysis: { ok: true, complete: true, programEnd: 'M30', motionCount: 1, diagnostics: [], review: [] },
        collisions: { status: 'clear', scope: 'rapid_tool_stock' }, stock: { status: 'computed', model: 'gpu_milling_heightfield', motionsProcessed: 1, initialVolumeMm3: 2, remainingVolumeMm3: 1 },
        issues: [], limitations: ['Modeled stock only'] };
    if (output >= 0) fs.writeFileSync(args[output + 1], JSON.stringify(report));
}
const recipe = args.indexOf('--recipe');
if (recipe >= 0) {
    const data = fs.readFileSync(args[recipe + 1], 'utf8');
    if (data.startsWith('{')) report.recipe = JSON.parse(data);
}
process.stdout.write(JSON.stringify(report));
`,
    );
    const launcher = (app) => ({ path: process.env.CADCAM_TEST_NODE, args: [script, app] });
    for (const app of ['minicad', 'egp']) {
        for (const kind of ['cliPath', 'guiPath']) {
            const setting = app + '.' + kind;
            await config.update(setting, '', target);
            await command('configureApplications', { setting, path: process.env.CADCAM_TEST_NODE });
            assert.equal(
                vscode.workspace.getConfiguration('cadcam', folder).get(setting),
                process.env.CADCAM_TEST_NODE,
            );
        }
        const raw = await command(app === 'minicad' ? 'runMiniCadCommand' : 'runEgpCommand', { args: ['--version'] });
        assert.match(raw.steps[0].stdout, /^v\d+/);
        await config.update(app + '.cliPath', launcher(app), target);
        await config.update(app + '.guiPath', launcher(app + '-gui'), target);
    }
    await config.update('presetsPath', 'custom/my-presets.json', target);

    const drawing = path.join(root, 'input.dxf');
    const recipe = path.join(root, 'recipe.json');
    const scene = path.join(root, 'scene.json');
    const sourceFolder = path.join(root, 'inputs');
    const program = path.join(sourceFolder, 'program.nc');
    await mkdir(sourceFolder);
    await writeFile(
        scene,
        JSON.stringify({ version: 1, objects: [{ name: 'Body A', primitive: 'box', size: [40, 30, 20] }] }),
    );
    for (const file of [drawing, recipe, program]) {
        await writeFile(file, 'input retained');
    }
    const source = drawing;
    const cases = [
        ['inspectDrawing', 'minicad', ['inspect', source, '--json'], { source }, 'drawing-report.json'],
        ['createDrawing', 'minicad', ['cad', 'apply', '--new', '--recipe', recipe], { recipe }, 'drawing.dxf'],
        [
            'applyCadRecipe',
            'minicad',
            ['cad', 'apply', source, '--recipe', recipe],
            { source, recipe },
            'selected/applied.dxf',
        ],
        [
            'generateDimensions',
            'minicad',
            ['dimension', source, '--dimension-mode', 'table'],
            { source },
            'dimensioned.dxf',
            { dimensionMode: 'table' },
        ],
        [
            'renderDrawing',
            'minicad',
            ['render', source, '--sheet', 'Sheet A'],
            { source },
            'drawing.svg',
            { sheet: 'Sheet A' },
        ],
        ['create3DModel', 'minicad', ['3d', 'apply', scene, '--all'], { scene }, 'model.step'],
        [
            'inspect3DModel',
            'minicad',
            ['3d', 'stats', scene, '--object', 'Body A'],
            { scene },
            'scene-report.json',
            { object: 'Body A' },
        ],
        [
            'export3DModel',
            'minicad',
            ['3d', 'apply', scene, '--object', 'Body A'],
            { scene },
            'model.stl',
            { object: 'Body A' },
        ],
        [
            'transfer3DToCam',
            'minicad',
            ['3d', 'to-cam', scene, '--drawing', drawing],
            { scene, drawing },
            'reference.cnc',
        ],
        [
            'extrudeProfiles',
            'minicad',
            ['3d', 'extrude', source, '--thickness', '5', '--plane', 'XZ'],
            { source },
            'extruded.step',
            { thickness: '5', plane: 'XZ', handles: 'AB AC' },
        ],
        [
            'revolveProfiles',
            'minicad',
            ['3d', 'revolve', source, '--axis', 'Y', '--angle', '180'],
            { source },
            'revolved.step',
            { axis: 'Y', angle: '180' },
        ],
        [
            'generateCamOperations',
            'minicad',
            ['cam', 'generate', source, '--recipe', recipe],
            { source, recipe },
            'cam.cnc',
        ],
        ['regenerateToolpath', 'minicad', ['cam', 'regenerate', source], { source }, 'regenerated.cnc'],
        ['calculateStockRemoval', 'minicad', ['cam', 'stock-removal', source], { source }, 'stock-removal.json'],
        [
            'postprocess',
            'minicad',
            ['cam', 'postprocess', source, '--postprocessor', 'fanuc'],
            { source },
            'program.nc',
            { postprocessor: 'fanuc' },
        ],
        [
            'analyzeGCode',
            'egp',
            ['analyze', program, '--lang', 'fanuc_mill'],
            { source: program },
            'analysis.json',
            { language: 'fanuc_mill' },
        ],
        [
            'exportNc',
            'egp',
            ['export', program, '--format', 'nc', '--mode', 'full'],
            { source: program },
            'export.nc',
            { mode: 'full' },
        ],
        ['exportDxf', 'egp', ['export', program, '--format', 'dxf'], { source: program }, 'toolpath.dxf'],
        ['batchAnalysis', 'egp', ['batch', sourceFolder], { source: sourceFolder }, 'analysis-results'],
        [
            'batchExport',
            'egp',
            ['batch-export', sourceFolder, '--format', 'dxf'],
            { source: sourceFolder },
            'export-results',
            { format: 'dxf' },
        ],
    ];
    for (const [id, app, expected, inputs, filename, parameters] of cases) {
        const outputs = ['applyCadRecipe', 'generateDimensions', 'export3DModel'].includes(id)
            ? { result: filename }
            : undefined;
        const result = await command(id, { inputs, outputs, parameters });
        assert.equal(result.files[0], path.join(root, filename), id);
        if (id === 'inspect3DModel') assert.ok(Math.abs(result.steps[0].report.objects[0].volume - 24000) < 1e-6);
        else if (id === 'create3DModel') assert.match(await readFile(result.files[0], 'utf8'), /^ISO-10303-21/);
        else if (id === 'export3DModel') assert.equal((await readFile(result.files[0])).readUInt32LE(80), 12);
        else assert.equal(result.steps[0].report.app, app, id);
        assert.deepEqual(result.steps[0].args.slice(0, expected.length), expected, id);
        if (!id.startsWith('batch')) {
            assert.ok((await readFile(result.files[0], 'utf8')).length, id);
        }
    }

    const { showQuickPick, showInputBox: originalInputBox, showSaveDialog } = vscode.window;
    try {
        const selected = ['build', 'rectangle', '', 'no'];
        const values = ['0 0', '70 50'];
        vscode.window.showQuickPick = async (items) => {
            const value = selected.shift();
            const item = (await items).find((choice) => choice.value === value);
            assert.ok(item, value);
            return item;
        };
        vscode.window.showInputBox = async (options) => {
            const value = values.shift();
            assert.equal(await options.validateInput(value), undefined);
            return value;
        };
        const destination = path.join(root, 'interactive drawing.dxf');
        vscode.window.showSaveDialog = async () => vscode.Uri.file(destination);
        const built = await command('createDrawing', { interactive: true });
        assert.deepEqual(built.files, [destination]);
        assert.deepEqual(
            built.steps.map(({ args }) => args.slice(0, 2)),
            [
                ['cad', 'validate'],
                ['cad', 'apply'],
            ],
        );
        assert.deepEqual(built.steps[1].report.recipe, {
            version: 1,
            actions: [{ op: 'rectangle', start: [0, 0], end: [70, 50] }],
        });
        assert.deepEqual(selected, []);
        assert.deepEqual(values, []);
        vscode.window.showQuickPick = async () => undefined;
        const cancelledRecipe = await vscode.commands.executeCommand('cadcam.createDrawing', { interactive: true });
        assert.deepEqual(cancelledRecipe, { status: 'cancelled', steps: [], files: [] });
    } finally {
        vscode.window.showQuickPick = showQuickPick;
        vscode.window.showInputBox = originalInputBox;
        vscode.window.showSaveDialog = showSaveDialog;
    }

    const opened = await command('openResult', path.join(root, 'drawing-report.json'));
    assert.deepEqual(opened.files, [vscode.window.activeTextEditor.document.uri.fsPath]);
    const openedDrawing = await command('openResult', path.join(root, 'drawing.dxf'));
    assert.deepEqual(openedDrawing.files, [path.join(root, 'drawing.dxf')]);
    const drawingTab = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.ok(drawingTab instanceof vscode.TabInputCustom);
    assert.equal(drawingTab.viewType, 'cadcam.engineeringPreview');
    const openedNc = await command('openResult', path.join(root, 'export.nc'));
    assert.deepEqual(openedNc.files, [path.join(root, 'export.nc')]);
    const ncTab = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.ok(ncTab instanceof vscode.TabInputCustom);
    assert.equal(ncTab.viewType, 'cadcam.engineeringPreview');
    assert.equal(ncTab.uri.fsPath, path.join(root, 'export.nc'));
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(program), { preview: true });
    const programTab = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.ok(programTab instanceof vscode.TabInputCustom);
    assert.equal(programTab.viewType, 'cadcam.engineeringPreview');
    assert.equal(programTab.uri.fsPath, program);
    // A plain click on a drawing or model opens the preview editor directly.
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(root, 'dimensioned.dxf')), {
        preview: true,
    });
    const clickedTab = vscode.window.tabGroups.activeTabGroup.activeTab.input;
    assert.ok(clickedTab instanceof vscode.TabInputCustom);
    assert.equal(clickedTab.viewType, 'cadcam.engineeringPreview');

    const manifest = path.join(root, 'simulation.json');
    const simulationRequest = { inputs: { source: program, bundle: manifest }, parameters: { language: 'fanuc_turn' } };
    const missingBundle = await vscode.commands.executeCommand('cadcam.simulateNc', simulationRequest);
    assert.equal(missingBundle.status, 'error');
    assert.match(missingBundle.error, /simulation\.json/);
    await writeFile(manifest, JSON.stringify({ version: 2, dialect: 'fanuc_mill' }));
    const wrongLanguage = await vscode.commands.executeCommand('cadcam.simulateNc', simulationRequest);
    assert.equal(wrongLanguage.status, 'error');
    assert.deepEqual(wrongLanguage.steps, []);
    await writeFile(manifest, JSON.stringify({ version: 2, dialect: 'fanuc_turn' }));
    const expectedArgs = ['--simulate', program, '--lang', 'fanuc_turn', '--bundle', manifest];
    const desktopLog = path.join(root, 'egp-gui.json');
    try {
        const simulation = await command('simulateNc', simulationRequest);
        assert.deepEqual(simulation.steps[0].args, expectedArgs);
        assert.equal(simulation.steps[0].exitCode, null);
        assert.deepEqual(simulation.steps[0].simulation, { status: 'submitted', completion: 'unreported' });
        for (let attempt = 0; attempt < 50; attempt++) {
            if (
                await access(desktopLog).then(
                    () => true,
                    () => false,
                )
            ) {
                break;
            }
            await delay(40);
        }
        assert.deepEqual(JSON.parse(await readFile(desktopLog, 'utf8')), expectedArgs);
    } finally {
        await writeFile(path.join(root, 'egp-gui-close'), '');
    }
    const automatic = await command('simulateNc', { inputs: { source: program } });
    assert.equal(automatic.steps[0].report.app, 'egp');

    await mkdir(path.join(root, 'custom'));
    await writeFile(
        path.join(root, 'custom/my-presets.json'),
        JSON.stringify({
            version: 1,
            presets: [
                {
                    id: 'local-custom',
                    name: 'Local custom',
                    cwd: '${workspaceFolder}/custom',
                    steps: [
                        { app: 'minicad', command: ['inspect'] },
                        { app: 'egp', command: ['analyze'] },
                    ],
                },
            ],
        }),
    );
    const custom = await command('runPreset', { preset: 'local-custom' });
    assert.deepEqual(
        custom.steps.map((step) => step.report.app),
        ['minicad', 'egp'],
    );
    assert.equal(custom.steps[1].report.cwd, path.join(root, 'custom'));

    async function tool(name, input) {
        const result = await vscode.lm.invokeTool(name, { input, toolInvocationToken: undefined });
        return JSON.parse(result.content[0].value);
    }
    async function runTool(input) {
        return await tool('cadcam_run_command', input);
    }
    await writeFile(path.join(root, 'drawing.pdf'), drawingPdf());
    const inspectedPdf = await tool('cadcam_inspect_pdf', { file: 'drawing.pdf', page: 2 });
    assert.equal(inspectedPdf.result.text, 'Notes on page two');
    assert.equal(inspectedPdf.result.pageCount, 2);
    await assert.rejects(() => tool('cadcam_inspect_pdf', { file: '../outside.pdf' }), /outside|разреш/i);
    const pdfDxfFile = path.join(root, 'pdf-drawing.dxf');
    const convertedPdf = await tool('cadcam_convert_pdf_to_dxf', { file: 'drawing.pdf', output: pdfDxfFile, scale: 1 });
    assert.equal(convertedPdf.output, pdfDxfFile);
    assert.equal(convertedPdf.geometry.circle, 1);
    assert.equal(convertedPdf.miniCadInspection.status, 'ok', convertedPdf.miniCadInspection.error);
    assert.deepEqual(convertedPdf.miniCadInspection.steps[0].args, ['inspect', pdfDxfFile, '--json']);
    const { savePdfPageAsDxf } = require('../out/preview/editor/engineeringPreview');
    const previewDxf = path.join(root, 'preview-export.dxf');
    const originalPdfInput = vscode.window.showInputBox;
    const originalPdfSave = vscode.window.showSaveDialog;
    try {
        vscode.window.showInputBox = async (options) => {
            assert.equal(options.validateInput('1,5'), undefined);
            assert.ok(options.validateInput('0'));
            return '2';
        };
        vscode.window.showSaveDialog = async (options) => {
            assert.equal(path.basename(options.defaultUri.fsPath), 'drawing.dxf');
            return vscode.Uri.file(previewDxf);
        };
        await savePdfPageAsDxf(
            extension.extensionPath,
            path.join(root, 'drawing.pdf'),
            1,
            new AbortController().signal,
        );
        const exported = await readFile(previewDxf, 'utf8');
        assert.match(exported, /PDF_DIMENSIONS/);
        assert.match(exported, /\n14\.11\d*\r?\n/);
    } finally {
        vscode.window.showInputBox = originalPdfInput;
        vscode.window.showSaveDialog = originalPdfSave;
    }
    // Inspect the registered metadata without asking a real model to select a tool.
    const drawingTool = vscode.lm.tools.find(({ name }) => name === 'cadcam_create_drawing');
    assert.ok(drawingTool);
    assert.ok(drawingTool.inputSchema.properties.actions.items.properties.tolerance);
    const invalidDrawing = await tool('cadcam_create_drawing', {
        actions: [{ op: 'dimension', kind: 'diameter', location: [20, 20] }],
        output: 'invalid.dxf',
        previewSteps: false,
    });
    assert.equal(invalidDrawing.status, 'error');
    const registered = vscode.lm.tools.find(({ name }) => name === 'cadcam_list_commands');
    assert.ok(registered);
    assert.match(registered.description, /drawing-cam/);
    assert.match(registered.description, /readReport/);
    assert.deepEqual(registered.inputSchema.properties.workflow.enum, ['drawing-cam']);
    const templates = await tool('cadcam_list_templates', {});
    assert.equal(templates.length, 12);
    const template = await tool('cadcam_get_template', { id: 'plate-with-hole-grid' });
    assert.ok(template.title.en && template.title.ru);
    assert.equal(template.parameters.nx.type, 'integer');
    const expanded = await tool('cadcam_expand_template', { id: template.id, values: { nx: 3, ny: 2 } });
    assert.deepEqual(expanded.errors, []);
    assert.equal(expanded.recipe.version, 1);
    assert.equal(expanded.recipe.actions.filter(({ op }) => op === 'circle').length, 6);
    const invalidTemplate = await tool('cadcam_expand_template', { id: template.id, values: { nx: '3' } });
    assert.deepEqual(invalidTemplate.errors, [vscode.l10n.t('Invalid template parameter: {0}', 'nx')]);
    const unknownTemplate = await tool('cadcam_get_template', { id: 'missing' });
    assert.deepEqual(unknownTemplate.errors, [vscode.l10n.t('Unknown template: {0}', 'missing')]);
    const catalog = await tool('cadcam_list_commands', {});
    const compact = await tool('cadcam_list_commands', { workflow: 'drawing-cam' });
    assert.deepEqual(
        compact.commands.map(({ id }) => id),
        ['minicad.inspect', 'generateCamOperations', 'postprocess'],
    );
    assert.ok(Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify(catalog)) / 5);

    assert.equal(catalog.commands.length, cases.length + 5);
    assert.ok(catalog.presets.some((preset) => preset.id === 'local-custom'));
    if (process.env.CADCAM_TEST_LOCALE === 'ru') {
        assert.equal(vscode.env.language, 'ru');
        assert.equal(extension.packageJSON.displayName, 'Инструменты CAD/CAM');
        assert.equal(vscode.l10n.bundle['Saved {0}.'], 'Сохранён результат {0}.');
        assert.equal(catalog.commands.find(({ id }) => id === 'inspectDrawing').name, 'Проверить чертёж');
        assert.equal(
            catalog.commands.find(({ id }) => id === 'inspectDrawing').inputs.source.label,
            'Чертёж или проект',
        );
        const title = extension.packageJSON.contributes.commands.find(
            ({ command }) => command === 'cadcam.inspectDrawing',
        ).title;
        assert.equal(typeof title === 'string' ? title : title.value, 'Проверить чертёж');
    }
    for (const preset of catalog.presets.filter(({ id }) => id !== 'local-custom')) {
        const inputs = Object.fromEntries(
            Object.keys(preset.inputs).map((key) => [key, { recipe, scene, drawing, program, project: drawing }[key]]),
        );
        const destination = path.join(root, 'chosen folder', preset.id);
        const result = await runTool({
            command: 'cadcam.runPreset',
            preset: preset.id,
            inputs,
            outputDirectory: destination,
        });
        if (preset.id === 'dxf-to-nc') {
            assert.equal(result.status, 'error');
            assert.match(result.error, /cadcam_generate_cam/);
            await assert.rejects(access(path.join(destination, 'cam.cnc')));
            continue;
        }
        assert.equal(result.status, 'ok', result.error);
        assert.equal(result.runDirectory, destination);
        assert.ok(result.files.length && result.files.every((file) => path.dirname(file) === destination));
    }
    const confirmedOutput = path.join(root, 'confirmed.nc');
    const request = {
        command: 'runMiniCadCommand',
        args: ['cam', 'postprocess', drawing, '-o', 'confirmed.nc', '--overwrite'],
    };
    await writeFile(confirmedOutput, 'original output');
    const accepted = await runTool(request);
    assert.equal(accepted.status, 'ok', accepted.error);
    assert.deepEqual(accepted.files, [confirmedOutput]);
    assert.equal(accepted.steps[0].report.cwd, root);
    const foreign = await vscode.commands.executeCommand('cadcam.inspectDrawing', {
        workspaceFolder: path.dirname(root),
        inputs: { source: drawing },
    });
    assert.equal(foreign.status, 'error');
    assert.equal(foreign.steps.length, 0);
    const bad = await runTool({ command: 'inspectDrawing', inputs: { typo: drawing } });
    assert.equal(bad.status, 'error');
    assert.equal(bad.steps.length, 0);
    await assert.rejects(access(path.join(root, '.cadcam')));
    assert.equal(await readFile(drawing, 'utf8'), 'input retained');

    const existingRecipes = path.join(root, 'custom', 'my-presets.json');
    const originalRecipes = await readFile(existingRecipes, 'utf8');
    const databasePath = path.join(root, '.cadcam', 'scenarios.sqlite3');
    const { showInputBox, showWarningMessage } = vscode.window;
    try {
        vscode.window.showInputBox = async () => 'User analysis';
        await command('addScenario', folder);
        const editor = vscode.window.activeTextEditor;
        const document = editor.document;
        assert.equal(document.uri.scheme, 'cadcam-scenario');
        assert.equal(document.languageId, 'json');
        const initial = JSON.parse(document.getText());
        assert.equal(initial.name, 'User analysis');
        assert.deepEqual(initial.steps, []);
        await access(databasePath);
        assert.ok((await tool('cadcam_list_commands', {})).presets.some(({ id }) => id === initial.id));
        await assert.rejects(vscode.workspace.fs.writeFile(document.uri, Buffer.from('{')));
        assert.deepEqual(JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(document.uri))), initial);
        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        await command('editScenario', { folder, id: initial.id });
        assert.deepEqual(JSON.parse(vscode.window.activeTextEditor.document.getText()), initial);
        await vscode.workspace.fs.writeFile(document.uri, Buffer.from(JSON.stringify(initial, null, 4) + '\n'));
        const emptyRun = await vscode.commands.executeCommand('cadcam.runPreset', { preset: initial.id });
        assert.equal(emptyRun.status, 'error');
        assert.equal(emptyRun.error, vscode.l10n.t('Scenario "{0}" has no steps.', initial.name));
        assert.deepEqual(emptyRun.steps, []);

        const userRecipe = {
            ...initial,
            inputs: { source: { label: 'Program', extensions: ['nc'] } },
            outputs: { report: { label: 'Report', path: 'analysis.json' } },
            steps: [
                { app: 'egp', command: ['analyze'], args: ['${source}', '-o', '${report}'], inputs: ['${source}'] },
            ],
        };
        const definition = JSON.stringify(userRecipe, null, 4) + '\n';
        async function replace(text) {
            const active = vscode.window.activeTextEditor;
            const doc = active.document;
            const range = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
            assert.ok(await active.edit((builder) => builder.replace(range, text)));
            assert.ok(await doc.save());
        }
        await replace(definition);
        await access(databasePath);
        assert.deepEqual(JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(document.uri))), userRecipe);
        assert.ok((await tool('cadcam_list_commands', {})).presets.some(({ id }) => id === initial.id));
        await assert.rejects(vscode.workspace.fs.writeFile(document.uri, Buffer.from('{')));
        assert.deepEqual(JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(document.uri))), userRecipe);

        await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
        await command('editScenario', { folder, id: initial.id });
        const reopened = vscode.window.activeTextEditor.document;
        assert.deepEqual(JSON.parse(reopened.getText()), userRecipe);
        const renamed = { ...userRecipe, name: 'Renamed analysis' };
        await replace(JSON.stringify(renamed, null, 4) + '\n');
        assert.ok(
            (await tool('cadcam_list_commands', {})).presets.some(
                ({ id, name }) => id === initial.id && name === renamed.name,
            ),
        );
        const dirty = { ...renamed, name: 'Unsaved analysis' };
        const active = vscode.window.activeTextEditor;
        const doc = active.document;
        const range = new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length));
        assert.ok(await active.edit((builder) => builder.replace(range, JSON.stringify(dirty, null, 4) + '\n')));
        assert.ok(doc.isDirty);
        const fromEditor = path.join(root, 'editor-analysis.json');
        const fromEditorResult = await command('runPreset', {
            preset: initial.id,
            workspaceFolder: root,
            interactive: true,
            inputs: { source: program },
            outputs: { report: fromEditor },
        });
        assert.deepEqual(fromEditorResult.files, [fromEditor]);
        assert.equal(doc.isDirty, false);
        assert.deepEqual(JSON.parse(Buffer.from(await vscode.workspace.fs.readFile(doc.uri))), dirty);

        vscode.window.showWarningMessage = async (_message, options, action) => {
            assert.equal(options.modal, true);
            return action;
        };
        await command('deleteScenario', { folder, id: initial.id });
        await assert.rejects(vscode.workspace.fs.writeFile(reopened.uri, Buffer.from(definition)));
        assert.ok(!(await tool('cadcam_list_commands', {})).presets.some(({ id }) => id === initial.id));
        await command('clearScenarios', folder);
        assert.ok(!(await tool('cadcam_list_commands', {})).presets.some(({ id }) => id === 'local-custom'));
        assert.equal(await readFile(existingRecipes, 'utf8'), originalRecipes);
        await assert.rejects(access(path.join(root, '.cadcam', 'presets.json')));
        await command('clearHistory');
        await access(fromEditor);
    } finally {
        vscode.window.showInputBox = showInputBox;
        vscode.window.showWarningMessage = showWarningMessage;
    }

    tested.add('cadcam.copyDiagnostics');
    await vscode.commands.executeCommand('cadcam.copyDiagnostics');
    tested.add('cadcam.repeatHistory');
    assert.equal((await vscode.commands.executeCommand('cadcam.repeatHistory')).status, 'cancelled');
    tested.add('cadcam.refreshScenarios');
    await vscode.commands.executeCommand('cadcam.refreshScenarios');
    for (const { id } of views[container.id]) {
        await vscode.commands.executeCommand(`${id}.focus`);
    }
    const checkFile = path.join(root, 'editor.nc');
    const before = 'G17 G90\nS1000 M3\nG1 X10 F100\nM30\n';
    await writeFile(checkFile, before);
    if (process.env.CADCAM_EGP_PYTHON) {
        await config.update(
            'egp.cliPath',
            { path: process.env.CADCAM_EGP_PYTHON, args: [process.env.CADCAM_EGP_ENTRY] },
            target,
        );
    }
    const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(checkFile));
    tested.add('cadcam.analyzeEditor');
    const baseline = await vscode.commands.executeCommand('cadcam.analyzeEditor');
    assert.equal(baseline.current.statistics.total_length, 10);
    await editor.edit((builder) => builder.replace(editor.document.lineAt(2).range, 'G1 X20 F100'));
    const revised = await tool('cadcam_analyze_editor', {});
    assert.equal(revised.previous.statistics.total_length, 10);
    assert.equal(revised.current.statistics.total_length, 20);
    assert.equal(revised.delta.total_length, 10);
    assert.equal(await readFile(checkFile, 'utf8'), before);
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await command('engineeringResources', { parameters: { provider: 'egp-milling' } });
    tested.add('cadcam.openSettings');
    await vscode.commands.executeCommand('cadcam.openSettings');
    tested.add('cadcam.chooseCatalog');
    tested.add('cadcam.cuttingData');
    const quickPick = vscode.window.showQuickPick;
    try {
        vscode.window.showQuickPick = async (items) => {
            const choices = await items;
            const choice = choices.find(({ id }) => id === 'default');
            assert.ok(choice, 'Use VS Code profile catalog');
            return choice;
        };
        await vscode.commands.executeCommand('cadcam.chooseCatalog');
    } finally {
        vscode.window.showQuickPick = quickPick;
    }
    assert.equal(vscode.workspace.getConfiguration('cadcam').get('technology.database'), '');
    async function waitForTab(viewType) {
        for (let attempt = 0; attempt < 100; attempt++) {
            const tab = vscode.window.tabGroups.all
                .flatMap((group) => group.tabs)
                .find((tab) => tab.input?.viewType?.endsWith(viewType));
            if (tab) return tab;
            await delay(50);
        }
        assert.fail(`Tab ${viewType} did not open`);
    }
    const cuttingTab = await waitForTab('cadcam.cuttingData');
    await vscode.commands.executeCommand('cadcam.cuttingData');
    await delay(50);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, cuttingTab);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    tested.add('cadcam.toolLibrary');
    await vscode.commands.executeCommand('cadcam.toolLibrary');
    const toolLibraryTab = await waitForTab('cadcam.toolLibrary');
    await vscode.commands.executeCommand('cadcam.toolLibrary');
    await delay(50);
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab, toolLibraryTab);
    await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
    const { operations } = require('../out/workflow/adapters');
    const { listNativeCommands } = require('../out/commands/nativeCommands');
    const guidedNativeIds = new Set(
        operations.flatMap((operation) => operation.steps.map((step) => `${step.app}.${step.command.join('.')}`)),
    );
    const registeredCommands = await vscode.commands.getCommands(true);
    assert.ok(registeredCommands.includes('cadcam.openWeb'));
    tested.add('cadcam.openWeb');
    const showInformationMessage = vscode.window.showInformationMessage;
    let mcpMessage;
    vscode.window.showInformationMessage = async (message) => {
        mcpMessage = message;
    };
    try {
        await vscode.commands.executeCommand('cadcam.showMcpServer');
    } finally {
        vscode.window.showInformationMessage = showInformationMessage;
    }
    assert.match(mcpMessage, /MCP/);
    assert.ok(mcpMessage.includes(root));
    tested.add('cadcam.showMcpServer');
    const paletteOnly = [];
    for (const app of ['minicad', 'egp']) {
        for (const { id } of listNativeCommands(app).commands) {
            if (guidedNativeIds.has(id)) continue;
            const command = `cadcam.${id}`;
            assert.ok(
                extension.packageJSON.contributes.commands.some((item) => item.command === command),
                command,
            );
            assert.ok(registeredCommands.includes(command), command);
            // Native execution has its own tests; this checks the contributed
            // Command Palette entry and runtime registration.
            paletteOnly.push(command);
        }
    }
    assert.deepEqual(
        [...tested, ...paletteOnly].sort(),
        extension.packageJSON.contributes.commands.map(({ command }) => command).sort(),
    );
    await checkDrawingSheets(extension, root);
    await checkDrawingClipboardHotkeys(extension, root);
    await checkRecipeEditorStateRestoration(extension, root);
    await checkRecipeEditorMultipleDocuments(extension, root);
    await checkRecipeEditorLoadFailure(extension, root);
    if (process.env.CADCAM_TEST_COMPLETION) {
        await writeFile(process.env.CADCAM_TEST_COMPLETION, 'ok');
    }
    console.log(
        `CAD/CAM extension host passed all ${tested.size} commands and the registered agent tools; verified ${paletteOnly.length} additional native palette registrations.`,
    );
};
