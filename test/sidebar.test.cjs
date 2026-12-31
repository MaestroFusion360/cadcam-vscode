const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { RunHistory, repeatInvocation } = require('../out/workflow/runHistory');
const { contributes } = require('../package.json');

test('CAD/CAM contributes three visible views to its own Activity Bar container', () => {
    const [container] = contributes.viewsContainers.activitybar;
    assert.match(container.id, /^[a-z0-9_-]+$/i);
    assert.deepEqual(Object.keys(contributes.views), [container.id]);
    const views = contributes.views[container.id];
    assert.deepEqual(
        views.map(({ id }) => id),
        ['cadcam-sidebar-commands', 'cadcam-sidebar-history', 'cadcam-sidebar-recipes'],
    );
    for (const view of views) {
        assert.equal(view.visibility, 'visible');
        assert.equal(view.when, undefined);
    }
    for (const { icon } of [container, ...views]) {
        assert.ok(existsSync(path.join(__dirname, '..', icon)), icon);
    }
});

test('run history survives reopening and keeps the newest runs on concurrent completion', async () => {
    const values = new Map();
    let saving = false;
    const storage = {
        get: (key, fallback) => (values.has(key) ? JSON.parse(values.get(key)) : fallback),
        async update(key, value) {
            assert.equal(saving, false);
            saving = true;
            await Promise.resolve();
            values.set(key, JSON.stringify(value));
            saving = false;
        },
    };
    const history = new RunHistory(storage);
    const files = Array.from({ length: 35 }, (_, i) => `/workspace/out/result-${i}.json`);
    const result = { status: 'error', error: 'analysis error', files, steps: [], runDirectory: '/workspace/out' };
    await Promise.all(Array.from({ length: 32 }, (_, i) => history.record(`Run ${i}`, '/workspace', result)));

    const { entries } = new RunHistory(storage);
    assert.equal(entries.length, 30);
    assert.equal(entries.at(-1).title, 'Run 2');
    assert.equal(new Set(entries.map(({ id }) => id)).size, 30);
    const latest = entries[0];
    assert.equal(latest.title, 'Run 31');
    assert.equal(latest.status, 'error');
    assert.equal(latest.error, 'analysis error');
    assert.equal(latest.fileCount, 35);
    assert.deepEqual(latest.files, files.slice(0, 30));
    assert.equal(latest.directory, '/workspace/out');

    await Promise.all([
        history.record('Before clear', '/workspace', result),
        history.clear(),
        history.record('After clear', '/workspace', result),
    ]);
    assert.deepEqual(
        new RunHistory(storage).entries.map(({ title }) => title),
        ['After clear'],
    );
});

test('sidebar actions use native view title and item menus', () => {
    const titles = contributes.menus['view/title'];
    const items = contributes.menus['view/item/context'];
    for (const [command, view] of [
        ['openWeb', 'commands'],
        ['openSettings', 'commands'],
        ['clearHistory', 'history'],
        ['addScenario', 'recipes'],
        ['refreshScenarios', 'recipes'],
        ['clearScenarios', 'recipes'],
    ]) {
        assert.ok(
            titles.some(
                (item) =>
                    item.command === `cadcam.${command}` &&
                    item.when === `view == cadcam-sidebar-${view}` &&
                    item.group.startsWith('navigation'),
            ),
        );
    }
    for (const command of ['editScenario', 'deleteScenario', 'repeatHistory']) {
        assert.ok(items.some((item) => item.command === `cadcam.${command}` && item.group.startsWith('inline')));
    }
});

test('sidebar web launcher shares a local server across clicks', async () => {
    const { WebServer } = require('../out/ui/webServer');
    const server = new WebServer(path.resolve(__dirname, '..'));
    try {
        const launchers = { minicad: { path: 'minicad_cli' }, egp: { path: 'easy_gcode_plot_cli' } };
        const first = server.start('en', launchers);
        assert.equal(server.start('en', launchers), first);
        const url = await first;
        assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
        const response = await fetch(url);
        assert.equal(response.status, 200);
        assert.match(await response.text(), /CAD\/CAM Tools/);
        assert.equal(await server.start('en', launchers), url);
        const scene = await fetch(url + 'view/scene');
        assert.equal(scene.status, 200);
    } finally {
        server.dispose();
    }
});

test('history replays resolved inputs and parameters without reusing declared output paths', async () => {
    let saved;
    const storage = {
        get: (_key, fallback) => saved ?? fallback,
        async update(_key, value) {
            saved = JSON.parse(JSON.stringify(value));
        },
    };
    const history = new RunHistory(storage);
    const replay = {
        command: 'runPreset',
        preset: true,
        workingDirectory: '/workspace/previous',
        request: {
            preset: 'user-scenario',
            inputs: { source: '/workspace/program.nc' },
            outputs: { report: '/workspace/analysis.json', optional: '' },
            parameters: { language: 'fanuc_mill' },
            outputDirectory: '/workspace',
        },
    };
    const result = { status: 'ok', steps: [], files: ['/workspace/analysis.json'] };
    await history.record('Analyze', '/workspace', result, replay);
    replay.request.inputs.source = 'changed';
    const [entry] = new RunHistory(storage).entries;
    assert.deepEqual(repeatInvocation(entry), {
        command: 'runPreset',
        workingDirectory: '/workspace/previous',
        request: {
            preset: 'user-scenario',
            inputs: { source: '/workspace/program.nc' },
            outputs: { optional: '' },
            parameters: { language: 'fanuc_mill' },
            workspaceFolder: '/workspace',
            interactive: true,
        },
    });
    assert.equal(entry.replay.request.outputs.report, '/workspace/analysis.json');
    delete entry.replay.workingDirectory;
    assert.equal(repeatInvocation(entry).workingDirectory, undefined);
    assert.equal(repeatInvocation({ ...entry, replay: undefined }), undefined);
});
