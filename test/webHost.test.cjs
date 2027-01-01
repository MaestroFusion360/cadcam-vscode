const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { WebServer } = require('../out/ui/webServer');
const { allowedRequest, insideRoot } = require('../out/web/security');
const { createSession, sessions, sendSse, reviveJson } = require('../out/web/sessions');
const root = path.resolve(__dirname, '..');

test('web host keeps local host, port, origin and file boundaries', () => {
    const request = {
        method: 'POST',
        socket: { localPort: 4242 },
        headers: { host: 'localhost:4242', origin: 'http://127.0.0.1:4242' },
    };
    assert.equal(allowedRequest(request), true);
    request.headers.origin = 'http://localhost:4243';
    assert.equal(allowedRequest(request), false);
    request.headers.host = 'external.invalid:4242';
    delete request.headers.origin;
    assert.equal(allowedRequest(request), false);
    assert.equal(insideRoot(path.join(root, 'examples', 'plate.pdf')), true);
    assert.equal(insideRoot(path.resolve(root, '..', 'other')), false);
});
test('web sessions isolate queued messages and preserve binary slices', () => {
    const first = createSession('preview'),
        second = createSession('scene');
    try {
        sendSse(first, { bytes: new Uint8Array([0, 24, 255, 1]).subarray(1, 3) });
        assert.equal(second.queue.length, 0);
        const value = reviveJson(JSON.parse(first.queue[0].slice(6)));
        assert.deepEqual([...new Uint8Array(value.bytes)], [24, 255]);
    } finally {
        sessions.delete(first.id);
        sessions.delete(second.id);
    }
});
test('managed web host serves compiled client, localized home, previews and byte ranges', async () => {
    const server = new WebServer(root);
    try {
        const base = await server.start('ru', {
            minicad: { path: 'minicad_cli' },
            egp: { path: 'easy_gcode_plot_cli' },
        });
        const home = await (await fetch(base)).text();
        assert.match(home, /Открыть файл/);
        assert.doesNotMatch(home, /\{\{\w+\}\}/);
        assert.match(home, /__dev\/upload/);
        assert.match(await (await fetch(base + '__dev/adapter.js')).text(), /acquireVsCodeApi/);
        for (const view of ['drawing', 'tool-library', 'preview?file=examples/plate.dxf']) {
            const response = await fetch(base + 'view/' + view);
            assert.equal(response.status, 200, view);
            assert.match(await response.text(), /adapter\.js\?session=/);
        }
        const range = await fetch(base + '__dev/fs/examples/plate.pdf', { headers: { Range: 'bytes=0-3' } });
        assert.equal(range.status, 206);
        assert.equal(await range.text(), '%PDF');
        assert.equal((await fetch(base + '__dev/fs/%zz')).status, 400);
    } finally {
        server.dispose();
    }
});

test('web API rejects missing resources and malformed messages without losing the session', async (t) => {
    const server = new WebServer(root);
    t.after(() => server.dispose());
    const base = await server.start('en', { minicad: { path: 'unused' }, egp: { path: 'unused' } });
    const post = (id, body) =>
        fetch(base + '__dev/message?session=' + id, {
            method: 'POST',
            headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
            body,
        });
    for (const name of ['missing', 'constructor']) {
        assert.equal((await fetch(base + 'view/' + name)).status, 404);
    }
    assert.equal((await post('missing', '{}')).status, 404);
    const html = await (await fetch(base + 'view/drawing')).text();
    const id = /adapter.js\?session=([^"]+)/.exec(html)?.[1];
    assert.ok(id);
    for (const body of ['{', 'null', '[]', '"load"', '{}', '{"type":42}', '{"action":"ready"}']) {
        assert.equal((await post(id, body)).status, 400, body);
    }
    const accepted = await post(id, '{"type":"ready"}');
    assert.equal(accepted.status, 200);
    assert.equal(await accepted.text(), 'ok');
});

test('managed browser shares VS Code catalogs, updates live paths and never substitutes demo tools', async (t) => {
    const fs = require('node:fs');
    const { DatabaseSync } = require('node:sqlite');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'web data-'));
    const server = new WebServer(root);
    t.after(() => {
        server.dispose();
        fs.rmSync(dir, { recursive: true, force: true });
    });
    const file = path.join(dir, 'catalog.sqlite3');
    fs.copyFileSync(path.join(root, 'technology/catalog.sqlite3'), file);
    const db = new DatabaseSync(file);
    try {
        db.exec("UPDATE tech_rates SET vc=173.25,source='TEST_WEB' WHERE id=1");
    } finally {
        db.close();
    }
    const library = path.join(dir, 'tools.sqlite3');
    new DatabaseSync(library).close();
    const fake = path.join(dir, 'mini.cjs');
    const { readCncProject } = require('../out/minicad/zip');
    const tool = JSON.parse(readCncProject(fs.readFileSync(path.join(root, 'examples/fusion_sample.cnc'))).cam)
        .tools[3];
    fs.writeFileSync(
        fake,
        `if(!process.argv.includes('--database='+${JSON.stringify(library)})||!process.argv.includes('list'))process.exit(2);
console.log(JSON.stringify(${JSON.stringify({ status: 'ok', database: library, tools: [{ key: 'REAL-1', kind: 'milling', tool }] })}));`,
    );
    const launchers = { minicad: { path: process.execPath, args: [fake] }, egp: { path: 'unused' } };
    const start = (file, managed = false, lib = library) =>
        server.start('en', launchers, { technology: { file, managed }, library: lib });
    const base = await start(file);
    async function open(view) {
        const html = await (await fetch(base + 'view/' + view)).text();
        const id = /adapter.js\?session=([^"]+)/.exec(html)?.[1];
        assert.ok(id, html.slice(0, 200));
        return async (input) => {
            const r = await fetch(base + '__dev/message?session=' + id, {
                method: 'POST',
                headers: { Origin: new URL(base).origin, 'Content-Type': 'application/json' },
                body: JSON.stringify(input),
            });
            assert.equal(r.status, 200);
            const events = await fetch(base + '__dev/events?session=' + id, { signal: AbortSignal.timeout(6000) });
            const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
            let data = '';
            try {
                for (;;) {
                    data += (await reader.read()).value;
                    const lines = data.split('\n\n');
                    data = lines.pop();
                    for (const line of lines) {
                        const payload = JSON.parse(line.slice(6)).data;
                        if (!payload.type || ['state', 'error', 'traceToolsResult'].includes(payload.type))
                            return payload;
                    }
                }
            } finally {
                await reader.cancel();
            }
        };
    }
    const first = await open('cutting');
    const state = await first('load');
    assert.equal(state.file, file);
    assert.equal(state.rates.find((r) => r.id === 1).vc, 173.25);
    const tools = await (await open('tool-library'))({ action: 'ready' });
    assert.equal(tools.value?.tools[0].key, 'REAL-1', tools.message);
    const trace = await open('preview?file=examples/fanuc-mill.nc');
    assert.equal((await trace({ type: 'traceTools', id: 1 })).tools[0].key, 'REAL-1');
    const next = path.join(dir, 'storage', 'catalog.sqlite3');
    assert.equal(await start(next, false, library + '-missing'), base);
    assert.match((await first('load')).error, /changed/);
    assert.match((await (await open('cutting'))('load')).error, /Missing technology database/);
    assert.equal(fs.existsSync(next), false);
    const failed = await trace({ type: 'traceTools', id: 2 });
    assert.ok(failed.message && !failed.tools);
    assert.equal((await (await open('tool-library'))({ action: 'ready' })).type, 'error');
    assert.equal(await start(next, true), base);
    assert.equal((await (await open('cutting'))('load')).file, next);
    assert.ok(fs.existsSync(next));
});
