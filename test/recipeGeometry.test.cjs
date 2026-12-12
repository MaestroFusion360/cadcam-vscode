const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { publicCatalog, validateScene } = require('../out/opCatalog');
const { migrateScene, rebaseScene } = require('../out/minicad/nativeRecipe');
const { runProcess } = require('../out/processRunner');
const { decodeDxf } = require('../out/recipeEditor/drawingSource');

// Exercise scene recipe functions from the webview IIFE.
const filename = path.join(__dirname, '../resources/recipe-editor/app.js');
const source = ts.createSourceFile(
    filename,
    readFileSync(filename, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
);
const call = source.statements.find(ts.isExpressionStatement)?.expression;
assert.ok(call && ts.isCallExpression(call) && ts.isParenthesizedExpression(call.expression));
const iife = call.expression.expression;
assert.ok(ts.isArrowFunction(iife) && ts.isBlock(iife.body));
const declarations = iife.body.statements.filter(ts.isFunctionDeclaration).map((node) => node.getText(source));

test('drawing edits preserve native blocks and dimensions, and keep the edited entity handle', async () => {
    const { readDxfDocument, mergeDxfDrawing, tagValue } =
        await import('../resources/recipe-editor/drawing-editor/dxf-document.js');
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

test('editor documents preserve native ordered actions, optional fields and unknown data', () => {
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

    const sceneEditor = vm.createContext({ state: { selected: 0 } });
    vm.runInContext(declarations.join('\n'), sceneEditor);
    sceneEditor.edit = (mutate) => mutate();
    sceneEditor.setDocument(structuredClone(scene));
    assert.deepEqual(JSON.parse(JSON.stringify(sceneEditor.documentValue())), scene);
    sceneEditor.setActionField('size', 2);
    sceneEditor.state.selected = 1;
    sceneEditor.setObjectField('name', 'original assembly');
    assert.deepEqual(JSON.parse(JSON.stringify(sceneEditor.documentValue())), {
        ...scene,
        actions: [{ ...scene.actions[0], size: 2 }, ...scene.actions.slice(1)],
        objects: [scene.objects[0], { ...scene.objects[1], name: 'original assembly' }],
    });
    const future = { ...scene, metadata: { kept: false }, actions: [{ op: 'future', data: [1, null] }] };
    sceneEditor.setDocument(structuredClone(future));
    assert.deepEqual(JSON.parse(JSON.stringify(sceneEditor.documentValue())), future);
    assert.match(validateScene(future).join(' '), /Unsupported fields: metadata.*Unknown operation future/);
    const absent = { version: scene.version, objects: scene.objects };
    for (const value of [absent, { ...absent, actions: [] }]) {
        sceneEditor.setDocument(structuredClone(value));
        assert.deepEqual(JSON.parse(JSON.stringify(sceneEditor.documentValue())), value);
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
