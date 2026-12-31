const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { test } = require('node:test');
const { publicCatalog, validateScene } = require('../out/catalog/opCatalog');
const { migrateScene, rebaseScene } = require('../out/minicad/nativeRecipe');
const { runProcess } = require('../out/runtime/processRunner');
const { decodeDxf } = require('../out/recipeEditor/drawingSource');

test('recipe WebViews share one entry and render mode-specific controls in their initial positions', async () => {
    const uri = (fsPath) => ({ fsPath });
    const vscode = {
        Uri: { joinPath: (base, ...names) => uri(path.join(base.fsPath, ...names)) },
        ViewColumn: { Active: 1 },
        window: {
            createWebviewPanel: () => ({
                onDidDispose() {},
                webview: { cspSource: 'https://webview.example', asWebviewUri: ({ fsPath }) => fsPath },
            }),
        },
    };
    const compiled = require.resolve('../out/recipeEditor/webview');
    const exports = {};
    vm.compileFunction(readFileSync(compiled, 'utf8'), ['exports', 'require'])(exports, (name) =>
        name === 'vscode'
            ? vscode
            : name === '../preview/editor/drawingFonts'
              ? { drawingFontDirectories: () => [], drawingFontPaths: () => [], drawingFontUrls: async () => '' }
              : require('node:module').createRequire(compiled)(name),
    );
    const extension = uri(path.resolve(__dirname, '..'));
    const layout = async (options) => {
        const { html } = await exports.createRecipeWebview(extension, 'Test', options);
        assert.doesNotMatch(html, /\{\{\w+\}\}/);
        const iconRoot = html.match(/data-icon-root="([^"]+)"/)?.[1];
        assert.equal(iconRoot, path.join(extension.fsPath, 'resources', 'recipe-editor', 'icons'));
        for (const [, file] of html.matchAll(/<img src="([^"]+\.svg)"/g)) {
            assert.ok(file.startsWith(`${iconRoot}/`));
            assert.match(await readFile(file, 'utf8'), /<svg[\s>]/);
        }
        const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]);
        assert.equal(new Set(ids).size, ids.length);
        const script = html.match(/<script type="module" src="([^"?]+)\?[^"]+"><\/script>/);
        assert.ok(script);
        assert.equal(script[1], path.join(extension.fsPath, 'out', 'recipe-editor', 'app.js'));
        assert.ok((await readFile(script[1], 'utf8')).includes('ready'));
        const styles = [...html.matchAll(/<link rel="stylesheet" href="([^"?]+)\?[^"]*">/g)].map((match) => match[1]);
        assert.deepEqual(styles, [path.join(extension.fsPath, 'out', 'recipe-editor', `${options.editor}-editor.css`)]);
        const css = await readFile(styles[0], 'utf8');
        assert.ok(css.includes('.recipe-shell'));
        assert.ok(css.includes('data-ui-profile'));
        assert.match(html, /data-ui-profile="recipe"/);
        return html;
    };

    for (const mode of ['create', 'edit', 'inspect']) {
        const html = await layout({ editor: 'drawing', mode });
        assert.match(
            html,
            /id="properties"[\s\S]*id="grid-toggle"[\s\S]*id="grid-step-field"[\s\S]*id="drawing-units"/,
        );
        assert.match(
            html,
            /id="polar-settings"[\s\S]*class="check-row"[\s\S]*id="ortho"[\s\S]*id="polar"[\s\S]*id="polar-step"/,
        );
        assert.doesNotMatch(html, /id="layerSelect"/);
        assert.match(
            html,
            /id="assignLayer" data-i18n="Move selection to layer \{0\}" disabled>Move selection to layer \{0\}</,
        );
        assert.match(html, /id="left-splitter"[^>]*>[\s\S]*id="drawing-stage"[\s\S]*id="right-splitter"/);
        assert.match(html, /id="coordinate-field"[^>]*>[\s\S]*id="coordinate"[\s\S]*id="coordinate-y"/);
        const footer = html.slice(html.indexOf('<footer'), html.indexOf('</footer>'));
        assert.match(footer, /id="status"[\s\S]*id="selection"[\s\S]*id="coords"/);
        assert.equal(html.split('id="status"').length, 2);
        assert.match(html, /id="command-bar"[\s\S]*id="command-cancel"[\s\S]*id="canvas"/);
        for (const id of ['grid', 'drawing-units', 'coordinate', 'command-bar'])
            assert.equal(html.split('id="' + id + '"').length, 2);
        assert.doesNotMatch(
            html.slice(html.indexOf('id="recipe-right-panel"'), html.indexOf('</footer>')),
            /id="command-parameters"|id="unit-status"/,
        );
    }
    const sceneEditor = await layout({ editor: 'scene', mode: 'scene' });
    assert.match(sceneEditor, /id="left-splitter"[^>]*>[\s\S]*id="stage"[\s\S]*id="right-splitter"/);
    assert.match(sceneEditor, /class="toolTitle" id="scene-parameters-title" data-i18n="Parameters">Parameters</);
    assert.match(sceneEditor, /id="transform-tools"[^>]*><\/div>\s*<div[^>]*id="boolean-tools"/);
    assert.doesNotMatch(sceneEditor, /id="body-transforms"/);
    assert.doesNotMatch(sceneEditor, /role="tablist"|id="tab-json"|id="zoom-fit"/);
    const sceneInspection = await layout({ editor: 'scene', mode: 'inspect' });
    assert.match(sceneInspection, /id="tab-json"/);
    assert.match(sceneInspection, /id="zoom-fit"/);
});

test('drawing edits preserve native blocks and dimensions, and keep the edited entity handle', async () => {
    const { readDxfDocument, mergeDxfDrawing, tagValue } =
        await import('../src/recipeEditor/drawing-editor/document/dxf-document.js');
    const text = (tags) => tags.flat().join('\n') + '\n';
    const drawing = (...records) =>
        text([[0, 'SECTION'], [2, 'ENTITIES'], ...records.flat(), [0, 'ENDSEC'], [0, 'EOF']]);
    const line = (handle, end) => [
        [0, 'LINE'],
        [5, handle],
        [8, '0'],
        [10, 0],
        [20, 0],
        [11, end],
        [21, 0],
    ];
    const block = [
        [0, 'INSERT'],
        [5, '20'],
        [8, '0'],
        [2, 'frame'],
        [10, 3],
        [20, 4],
    ];
    const dimension = [
        [0, 'DIMENSION'],
        [5, '21'],
        [8, '0'],
        [2, '*D1'],
        [10, 5],
        [20, 6],
    ];
    const file = readDxfDocument(drawing(line('10', 10), block, dimension));
    const initial = { entities: [{ id: 1, layer: '0', end: 10 }], layers: {} };
    const current = {
        entities: [
            { id: 1, layer: '0', end: 50 },
            { id: 4, layer: '0', end: 80 },
        ],
        layers: {},
    };
    const merged = readDxfDocument(
        mergeDxfDrawing(file, initial, current, ([entity]) => drawing(line('100', entity.end))),
    );
    assert.deepEqual(
        merged.entities.map(({ type }) => type),
        ['LINE', 'INSERT', 'DIMENSION', 'LINE'],
    );
    assert.deepEqual(
        merged.entities.slice(1, 3).map(({ tags }) => tags),
        file.entities.slice(1).map(({ tags }) => tags),
    );
    assert.equal(tagValue(merged.entities[0].tags, 5), '10');
    assert.equal(tagValue(merged.entities[0].tags, 11), '50');
    assert.equal(tagValue(merged.entities[3].tags, 11), '80');
});

test('binary DXF decoding preserves numeric coordinates and DXF entity records', () => {
    const tag = (code, value) => {
        const key = Buffer.alloc(2);
        key.writeUInt16LE(code);
        if (typeof value === 'string') return Buffer.concat([key, Buffer.from(value + '\0')]);
        const number = Buffer.alloc(8);
        number.writeDoubleLE(value);
        return Buffer.concat([key, number]);
    };
    const bytes = Buffer.concat([
        Buffer.from('AutoCAD Binary DXF\r\n\x1a\0'),
        tag(0, 'SECTION'),
        tag(2, 'ENTITIES'),
        tag(0, 'LINE'),
        tag(10, -1.25),
        tag(20, 2.5),
        tag(0, 'ENDSEC'),
        tag(0, 'EOF'),
    ]);
    assert.equal(decodeDxf(bytes), '0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n-1.25\n20\n2.5\n0\nENDSEC\n0\nEOF\n');
});

test(
    'Linux cancellation still kills a SIGTERM-resistant child after launcher close',
    { skip: process.platform !== 'linux', timeout: 10000 },
    async () => {
        const controller = new AbortController();
        let descendant;
        let resolvePid;
        const pidReady = new Promise((resolve) => {
            resolvePid = resolve;
        });
        const childScript = `process.on('SIGTERM', () => {}); process.send('ready'); setInterval(() => {}, 1000);`;
        const parentScript = `const {spawn}=require('node:child_process'); const p=spawn(process.execPath,['-e',${JSON.stringify(childScript)}],{stdio:['ignore','ignore','ignore','ipc']});p.once('message',()=>console.log('child:'+p.pid)); setInterval(()=>{},1000);`;
        const run = runProcess({ path: process.execPath }, ['-e', parentScript], os.tmpdir(), {
            signal: controller.signal,
            log: (text) => {
                const match = /child:(\d+)/.exec(text);
                if (match) {
                    descendant = Number(match[1]);
                    resolvePid();
                }
            },
        });
        try {
            await pidReady;
            controller.abort();
            await run;
            await new Promise((resolve) => setTimeout(resolve, 1900));
            const status = await readFile(`/proc/${descendant}/stat`, 'utf8').catch((error) => {
                if (error.code !== 'ENOENT') throw error;
                return '';
            });
            assert(!status || /\) Z /.test(status), 'descendant is still running');
        } finally {
            controller.abort();
            if (descendant) {
                try {
                    process.kill(descendant, 'SIGKILL');
                } catch {
                    /* already stopped */
                }
            }
        }
    },
);

test('editor documents preserve native ordered actions, optional fields and unknown data', async () => {
    const { setDocument, documentValue, setActionField, setObjectField } =
        await import('../src/recipeEditor/scene-editor/document/scene-document.js');
    const scene = {
        version: 1,
        objects: [
            {
                name: 'part',
                primitive: 'box',
                size: [40, 30, 20],
                transform: {
                    rotate: [
                        ['Z', 90],
                        ['X', 30],
                        ['Z', -5],
                    ],
                },
            },
            { name: 'assembly', source: 'models/parts.step', assembly: true, transform: null },
        ],
        actions: [
            { op: 'chamfer', object: 'part', size: 1, select: { kind: 'face', selector: { kind: 'top' } } },
            { op: 'position', object: 'part', point: [50, 0, 10] },
            { op: 'rectangular_array', object: 'part', counts: [2, 1], steps: [60, 0] },
            { op: 'section', object: 'part', axis: 'Z', offset: 10, positive: false },
            { op: 'material', object: 'part', material: null },
            { op: 'undo' },
            { op: 'redo' },
        ],
    };
    assert.deepEqual(validateScene(scene), []);
    assert.equal(publicCatalog().sceneActions.length, 27);

    const state = { selected: 0 };
    const edit = (mutate) => mutate();
    setDocument(state, structuredClone(scene));
    assert.deepEqual(JSON.parse(JSON.stringify(documentValue(state))), scene);
    setActionField(state, 'size', 2, edit);
    state.selected = 1;
    setObjectField(state, 'name', 'original assembly', edit);
    assert.deepEqual(JSON.parse(JSON.stringify(documentValue(state))), {
        ...scene,
        actions: [{ ...scene.actions[0], size: 2 }, ...scene.actions.slice(1)],
        objects: [scene.objects[0], { ...scene.objects[1], name: 'original assembly' }],
    });
    const future = { ...scene, metadata: { kept: false }, actions: [{ op: 'future', data: [1, null] }] };
    setDocument(state, structuredClone(future));
    assert.deepEqual(JSON.parse(JSON.stringify(documentValue(state))), future);
    assert.match(validateScene(future).join(' '), /Unsupported fields: metadata.*Unknown operation future/);
    const absent = { version: scene.version, objects: scene.objects };
    for (const value of [absent, { ...absent, actions: [] }]) {
        setDocument(state, structuredClone(value));
        assert.deepEqual(JSON.parse(JSON.stringify(documentValue(state))), value);
    }
});

test('legacy body visibility migrates only where action ordering is unambiguous', () => {
    const body = { name: ' part ', primitive: 'box', visible: false };
    const legacy = { version: 1, objects: [body, { name: 'tool', primitive: 'sphere', visible: true }] };
    const migrated = migrateScene(legacy);
    assert.deepEqual(migrated, {
        version: 1,
        objects: [
            { name: ' part ', primitive: 'box' },
            { name: 'tool', primitive: 'sphere' },
        ],
        actions: [{ op: 'visible', object: 'part', value: false }],
    });
    assert.deepEqual(validateScene(migrated), []);
    const ambiguous = { ...legacy, actions: [{ op: 'copy', object: 'part', name: 'other' }] };
    assert.equal(migrateScene(ambiguous), ambiguous);
    assert.match(validateScene(ambiguous).join(' '), /Unsupported fields: visible/);
    const base = path.resolve('source-recipe');
    const destination = path.resolve('target-recipe');
    const scene = {
        ...migrated,
        objects: [...migrated.objects, { name: 'assembly', source: 'part.step', assembly: true }],
    };
    const rebased = rebaseScene(scene, base, destination);
    assert.equal(path.resolve(destination, rebased.objects[2].source), path.join(base, 'part.step'));
    assert.equal(scene.objects[2].source, 'part.step');
    assert.deepEqual(rebased.actions, scene.actions);
    assert.match(
        validateScene({ ...scene, objects: [{ name: 'mesh', source: 'part.stl', assembly: true }] }).join(' '),
        /requires STEP/,
    );
});
