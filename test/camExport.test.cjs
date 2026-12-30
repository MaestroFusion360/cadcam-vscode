const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const vscode = {
    l10n: { t: (text) => text },
    Uri: { file: (file) => ({ fsPath: file, path: file }) },
    window: {},
    workspace: { fs: {} },
};
const load = Module._load;
Module._load = function (name, ...args) {
    return name === 'vscode' ? vscode : load.call(this, name, ...args);
};
const { exportCam } = require('../out/preview/cam/camExport');
Module._load = load;
const signal = new AbortController().signal;

test('Excel asks once and publishes staged bytes through workspace.fs', async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cam-host-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const target = vscode.Uri.file(path.join(root, 'part.xlsx'));
    let dialogs = 0;
    let temporary;
    vscode.window.showSaveDialog = async () => {
        dialogs++;
        return target;
    };
    vscode.workspace.fs.writeFile = async (uri, bytes) => {
        assert.equal(uri, target);
        assert.equal(String(bytes), 'workbook');
        await fs.writeFile(uri.fsPath, bytes);
    };
    const session = {
        exportExcel: async (output) => {
            temporary = output;
            await fs.writeFile(output, 'workbook');
        },
    };
    const result = await exportCam(
        session,
        vscode.Uri.file(path.join(root, 'part.cnc')),
        { type: 'camExcel', id: 4, draft: { operations: [] } },
        signal,
    );
    assert.equal(result.status, 'ok');
    assert.equal(dialogs, 1);
    assert.equal(await fs.readFile(target.fsPath, 'utf8'), 'workbook');
    await assert.rejects(fs.access(temporary), { code: 'ENOENT' });
});

test('cancelled Excel and lifetime cancellation cannot publish a file', async () => {
    let runs = 0;
    vscode.window.showSaveDialog = async () => undefined;
    vscode.workspace.fs.writeFile = async () => assert.fail('cancelled export wrote a file');
    const request = { type: 'camExcel', id: 1, draft: { operations: [] } };
    const uri = vscode.Uri.file('/part.cnc');
    const session = { exportExcel: async () => runs++ };
    assert.equal((await exportCam(session, uri, request, signal)).status, 'cancelled');
    assert.equal(runs, 0);
    const controller = new AbortController();
    vscode.window.showSaveDialog = async () => ({ path: '/out.xlsx' });
    session.exportExcel = async (output) => {
        await fs.writeFile(output, 'complete');
        controller.abort();
    };
    await assert.rejects(exportCam(session, uri, request, controller.signal));
});

test('stock transfers STL plus the native report and cleans output on success and failure', async () => {
    vscode.window.showSaveDialog = async () => assert.fail('stock opened a save dialog');
    let temporary;
    const report = {
        remaining_volume_mm3: 42,
        verification: { material_removal_verified: false, limits: 'native limits' },
    };
    const session = {
        stock: async (ids, output) => {
            assert.deepEqual(ids, ['stop']);
            temporary = output;
            await fs.writeFile(output, 'solid bytes');
            return report;
        },
    };
    const uri = vscode.Uri.file('/part.cnc');
    const request = { type: 'camStock', id: 8, ids: ['stop'], draft: { operations: [] } };
    const result = await exportCam(session, uri, request, signal);
    assert.deepEqual(result.stock.report, report);
    assert.equal(Buffer.from(result.stock.bytes).toString(), 'solid bytes');
    await assert.rejects(fs.access(temporary), { code: 'ENOENT' });
    session.stock = async (ids, output) => {
        temporary = output;
        await fs.writeFile(output, 'partial');
        throw Error('Regenerate this operation before stock removal');
    };
    await assert.rejects(exportCam(session, uri, request, signal), /Regenerate/);
    await assert.rejects(fs.access(temporary), { code: 'ENOENT' });
});

test('aborting an in-flight stock rejects and removes the staged output', async () => {
    const started = Promise.withResolvers();
    const controller = new AbortController();
    let temporary;
    const session = {
        stock: async (_ids, output, stockSignal) => {
            temporary = output;
            await fs.writeFile(output, 'partial solid');
            started.resolve();
            await new Promise((_, reject) => {
                const fail = () => reject(new Error('Operation cancelled.'));
                if (stockSignal.aborted) fail();
                else stockSignal.addEventListener('abort', fail, { once: true });
            });
            return {};
        },
    };
    const uri = vscode.Uri.file('/part.cnc');
    const request = { type: 'camStock', id: 9, ids: [], draft: { operations: [] } };
    const pending = exportCam(session, uri, request, controller.signal);
    await started.promise;
    controller.abort();
    await assert.rejects(pending, /Operation cancelled\./);
    await assert.rejects(fs.access(temporary), { code: 'ENOENT' });
});
