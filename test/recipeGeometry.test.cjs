const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { mkdtemp, readFile, writeFile, rm, stat } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const { nativeCadPreview, nativeCadStage } = require('../out/minicad/cadPreview');
const { annotationEditor } = require('../out/minicad/cadAnnotations');
const { normalizeCad, publicCatalog, validateCad, validateScene } = require('../out/opCatalog');
const { migrateScene, rebaseScene } = require('../out/minicad/nativeRecipe');
const { runProcess } = require('../out/processRunner');

// Exercise the actual functions in the webview IIFE without mocking the geometry.
const filename = path.join(__dirname, '../resources/recipe-editor/app.js');
const source = ts.createSourceFile(
    filename,
    readFileSync(filename, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
);
const iife = source.statements[0].expression.expression.expression;
const declarations = iife.body.statements.filter(ts.isFunctionDeclaration).map((node) => node.getText(source));
function editor(entities = [], actions = []) {
    const state = {
        base: { entities },
        actions,
        scale: 6,
        pan: { x: 0, y: 0 },
        gridSize: 10,
        snap: true,
        hiddenLayers: new Set(),
        currentLayer: '0',
        nativePreview: null,
    };
    const rect = { left: 0, top: 0, width: 800, height: 600 };
    const context = vm.createContext({ state, canvas: { getBoundingClientRect: () => rect } });
    vm.runInContext(
        `const RAD = Math.PI / 180;
        let paintRect = null;
        const rectOf = () => paintRect ?? canvas.getBoundingClientRect();
        const isPoint = (value) => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
        const layerName = (value) => typeof value === 'string' && value.trim() ? value.trim() : '0';
        const isLayerVisible = (value) => !state.hiddenLayers.has(layerName(value));
        function isCadMode() { return state.mode === 'create' || state.mode === 'edit'; }
        ${declarations.join('\n')}`,
        context,
    );
    return context;
}
function near(actual, expected, tolerance = 1e-8) {
    assert.equal(actual.length, expected.length);
    actual.forEach((value, index) =>
        assert(Math.abs(value - expected[index]) <= tolerance, `${actual} != ${expected}`),
    );
}
const line = (handle, start, end) => ({ handle, type: 'LINE', layer: '0', segments: [{ kind: 'line', start, end }] });

test('delete on a selected hatch appends a native edit, preserving the existing recipe steps', () => {
    const hatch = { handle: 'A1', type: 'HATCH', layer: '0', native: true, segments: [] };
    const previous = { op: 'circle', center: [0, 0], radius: 5 };
    const g = editor([hatch], [previous]);
    Object.assign(g.state, {
        selected: 0,
        picked: new Set(['A1']),
        cadDesired: { key: 'current' },
        cadFrame: { key: 'current', completed: 1, entities: [hatch] },
    });
    g.isCadMode = () => true;
    g.cadFrameReady = () => true;
    g.commit = (mutate, selected) => {
        mutate();
        g.state.selected = selected;
    };
    g.deleteSelection();
    assert.deepEqual(JSON.parse(JSON.stringify(g.state.actions)), [
        previous,
        { op: 'delete', select: { handles: ['A1'] } },
    ]);
    assert.equal(g.state.selected, 1);
});

test('a late drawing result cannot become the input of a newer operation', () => {
    const g = editor();
    const circle = { op: 'circle', center: [0, 0], radius: 5 };
    const old = { version: 1, actions: [circle] };
    const newer = { version: 1, actions: [circle, { op: 'delete', select: { handles: ['2A'] } }] };
    Object.assign(g.state, {
        cadStageRequest: { id: 1, key: JSON.stringify(old), count: 1, document: old },
        cadDesired: { key: JSON.stringify(newer), count: 2, document: newer },
        cadFrames: new Map(),
    });
    let replaced = false;
    let requested = false;
    g.showCadFrame = () => {
        replaced = true;
    };
    g.requestCadStage = () => {
        requested = true;
    };
    g.receiveCadStage({ id: 1, completed: 1, bytes: 'old bytes' });
    assert.equal(replaced, false);
    assert.equal(requested, true);
});

test('preview retains the exact native prefix before an unfinished or rejected action', async () => {
    const circle = { op: 'circle', center: [0, 0], radius: 5 };
    const calls = [];
    const inspect = async (args) => {
        const recipe = JSON.parse(await readFile(args[args.indexOf('--recipe') + 1], 'utf8'));
        calls.push(recipe.actions);
        if (recipe.actions.length > 1) throw new Error('CAD action 2 (scale): invalid input');
        await writeFile(args[args.indexOf('-o') + 1], 'native circle');
    };
    const incomplete = await nativeCadStage(
        inspect,
        {
            version: 1,
            actions: [
                circle,
                {
                    op: 'scale',
                    center: [0, 0],
                    factor: 2,
                },
            ],
        },
        'create',
    );
    assert.equal(incomplete.completed, 1);
    assert.match(incomplete.error, /Operation 2/);
    assert.deepEqual(calls, [[circle]]);
    const scale = { op: 'scale', center: [0, 0], factor: 2, select: { handles: ['A'] } };
    const rejected = await nativeCadStage(inspect, { version: 1, actions: [circle, scale] }, 'create');
    assert.equal(rejected.completed, 1);
    assert.equal(Buffer.from(rejected.bytes, 'base64').toString(), 'native circle');
    assert.deepEqual(calls, [[circle], [circle, scale], [circle]]);
});

test('annotation forms use native content and preserve single-line and multiline text types', () => {
    const report = {
        texts: [
            { handle: 'AB', type: 'TEXT', text: 'Single line' },
            { handle: 'AC', type: 'MTEXT', text: 'Two\nlines' },
        ],
        hatches: [{ handle: 'AD', pattern: 'ANSI31', angle_deg: 15, scale: 2, solid: false }],
    };
    assert.deepEqual(annotationEditor(report, 'AB'), {
        op: 'text_edit',
        fields: { text: 'Single line' },
        multiline: false,
    });
    assert.deepEqual(annotationEditor(report, 'AC'), {
        op: 'text_edit',
        fields: { text: 'Two\nlines' },
        multiline: true,
    });
    assert.deepEqual(annotationEditor(report, 'AD'), {
        op: 'hatch_edit',
        fields: { pattern: 'ANSI31', angle: 15, scale: 2, solid: false },
    });
    assert.deepEqual(
        validateCad({ version: 1, actions: [{ op: 'text_edit', select: { handles: ['AC'] }, text: 'Two\nlines' }] }),
        [],
    );
});
const dxf = (...pairs) => pairs.join('\n') + '\n';
const simpleDrawing = dxf(
    0,
    'SECTION',
    2,
    'ENTITIES',
    0,
    'LINE',
    5,
    'AA',
    10,
    0,
    20,
    0,
    11,
    10,
    21,
    0,
    0,
    'ENDSEC',
    0,
    'EOF',
);
test('MLightCAD block references and annotations stay native without invented editable edges', async () => {
    const { adaptEntity } = await import('../resources/recipe-editor/recipe-drawing.mjs');
    for (const type of ['INSERT', 'TEXT', 'MTEXT', 'DIMENSION', 'HATCH']) {
        const entity = adaptEntity({
            dxfTypeName: type,
            objectId: 'bb',
            layer: 'NOTES',
            geometricExtents: {
                isEmpty: () => false,
                min: { x: -20, y: 0 },
                max: { x: 0, y: 10 },
            },
        });
        assert.equal(entity.handle, 'BB');
        assert.equal(entity.native, true);
        assert.equal(entity.localEditable, false);
        assert.deepEqual(entity.segments, []);
        near(entity.bounds, [-20, 0, 0, 10]);
    }
});

test('affine ellipse reflection and subsequent circular conversion retain the arc', () => {
    const g = editor();
    const arc = {
        kind: 'arc',
        center: [0, 0],
        radius: 10,
        startAngle: 0,
        endAngle: 90,
        counterClockwise: true,
        start: [10, 0],
        end: [0, 10],
    };
    const ellipse = g.transformSegment(arc, { a: -2, b: 0, c: 0, d: 1, e: 0, f: 0 });
    assert.equal(g.ellipseSweep(ellipse), 90);
    near(g.ellipsePoint(ellipse, 45), [-Math.sqrt(200), Math.sqrt(50)]);
    near(g.ellipsePoint(ellipse, ellipse.startAngle), ellipse.start);
    near(g.ellipsePoint(ellipse, ellipse.endAngle), ellipse.end);
    const circle = g.transformSegment(ellipse, { a: 0.5, b: 0, c: 0, d: 1, e: 0, f: 0 });
    assert.equal(circle.kind, 'arc');
    assert.equal(circle.counterClockwise, false);
    assert.equal(g.ellipseSweep(circle), -90);
    assert.equal(g.blockVertices([ellipse]), undefined);
});

test('MLightCAD planar ellipse adapter preserves the negative-normal parameter basis', async () => {
    const { adaptEntity } = await import('../resources/recipe-editor/recipe-drawing.mjs');
    const entity = adaptEntity({
        dxfTypeName: 'ELLIPSE',
        objectId: 'A',
        layer: '0',
        center: { x: 0, y: 0 },
        majorAxis: { x: 10, y: 0 },
        majorAxisRadius: 10,
        minorAxisRadius: 5,
        startAngle: 0,
        endAngle: Math.PI / 2,
        normal: { x: 0, y: 0, z: -1 },
    });
    assert.equal(entity.localEditable, true);
    const segment = entity.segments[0];
    assert.equal(segment.kind, 'ellipse');
    near(segment.start, [10, 0]);
    near(segment.end, [0, -5]);
    near(segment.u, [10, 0]);
    near(segment.v, [0, -5]);
    assert.equal(segment.counterClockwise, true);
    assert.equal(segment.endAngle - segment.startAngle, 90);
});

test('chamfer after move trims the correct ends of the transformed segments', () => {
    const entities = [line('A', [0, 0], [10, 0]), line('B', [0, 10], [0, 0])];
    const g = editor(entities, [
        { op: 'move', select: { handles: ['A', 'B'] }, delta: [20, 30] },
        {
            op: 'chamfer',
            distance: 8,
            picks: [
                { handle: 'A', point: [29, 30] },
                { handle: 'B', point: [20, 39] },
            ],
        },
    ]);
    const result = g.resultGeometry();
    assert.equal(result.incomplete, undefined);
    near(result.entities[0].segments[0].start, [28, 30]);
    near(result.entities[0].segments[0].end, [30, 30]);
    near(result.entities[1].segments[0].start, [20, 40]);
    near(result.entities[1].segments[0].end, [20, 38]);
    near(result.entities[2].segments[0].start, [28, 30]);
    near(result.entities[2].segments[0].end, [20, 38]);
    near(entities[0].segments[0].start, [0, 0]);
    assert.equal(g.hitEntityEdge({ x: 24, y: 30 }), undefined);
    assert.equal(g.hitEntityEdge({ x: 29, y: 30 }).entity.handle, 'A');
});

test('local polyline fillet uses turn angle and preserves the requested radius', () => {
    const g = editor();
    const result = g.roundOneCorner(
        [
            [0, 0, 0],
            [20, 0, 0],
            [30, 10 * Math.sqrt(3), 0],
        ],
        false,
        1,
        'fillet',
        10,
    );
    assert.equal(result.error, undefined);
    const start = result.vertices[1];
    const end = result.vertices[2];
    near(start.slice(0, 2), [20 - 10 / Math.sqrt(3), 0]);
    const arc = g.bulgeSegment(start.slice(0, 2), end.slice(0, 2), start[2]);
    near([arc.radius], [10]);
});

test('snap and hit-testing use final geometry and never export synthetic handles', () => {
    const g = editor(
        [line('A', [1, 0], [2, 0]), line('B', [10, 0], [20, 0])],
        [
            { op: 'circle', center: [23, 24], radius: 7 },
            { op: 'delete', select: { handles: ['A'] } },
            { op: 'move', select: { handles: ['B'] }, delta: [0, 15], copy: true },
        ],
    );
    assert.equal(g.resultGeometry().incomplete, undefined);
    const snapped = g.snap({ x: 23.2, y: 24.2 });
    near([snapped.x, snapped.y], [23, 24]);
    assert.equal(g.hitEntityEdge({ x: 1.5, y: 0 }), undefined);
    assert.equal(g.hitAction({ x: 15, y: 15 }), 2);
    assert.equal(g.hitEntityEdge({ x: 15, y: 15 }, true), undefined);
    assert.equal(g.isNativeHandle('@copy2_2'), false);
    assert.equal(g.isNativeHandle('@action0'), false);
    assert.equal(g.isNativeHandle('A2'), true);
});

test('unsupported topology operations do not expose stale geometry to selection', () => {
    const g = editor(
        [line('A', [0, 0], [10, 0])],
        [
            { op: 'offset', select: { handles: ['A'] }, distance: 2 },
            { op: 'move', select: { handles: ['A'] }, delta: [0, 10] },
        ],
    );
    assert.equal(g.resultGeometry().incomplete, 0);
    assert.equal(g.hitEntityEdge({ x: 5, y: 0 }), undefined);
    const raw = g.snap({ x: 5.2, y: 0.2 });
    near([raw.x, raw.y], [5.2, 0.2]);
    g.state.selected = 0;
    g.state.tool = 'select';
    assert.equal(g.hitEntityEdge({ x: 5, y: 0 }).entity.handle, 'A');
    g.state.selected = 1;
    assert.equal(g.hitEntityEdge({ x: 5, y: 0 }), undefined);
});

test('trim segment mode requires one pick and cutters; synthetic handles rejected even with a layer', () => {
    const trim = {
        op: 'trim',
        mode: 'segment',
        picks: [{ handle: 'AB', point: [1, 1], segment: 0 }],
        cutters: { handles: ['AC'] },
    };
    assert.equal(validateCad({ version: 1, actions: [trim] }, 'edit').length, 0);
    assert.notEqual(validateCad({ version: 1, actions: [{ ...trim, cutters: undefined }] }, 'edit').length, 0);
    assert.notEqual(
        validateCad(
            { version: 1, actions: [{ op: 'delete', select: { handles: ['@copy0_1'], layers: ['0'] } }] },
            'edit',
        ).length,
        0,
    );
});

test('native preview passes a temporary recipe and output to MiniCAD and cleans up', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'cadcam-preview-test-'));
    let output;
    try {
        const input = path.join(directory, 'original.dxf');
        await writeFile(input, simpleDrawing);
        const document = { version: 1, actions: [{ op: 'move', select: { handles: ['AA'] }, delta: [0, 10] }] };
        const drawing = await nativeCadPreview(
            async (args) => {
                assert.deepEqual(args.slice(0, 3), ['cad', 'apply', '--recipe']);
                assert.deepEqual(args.slice(-2), ['--', input]);
                assert.deepEqual(JSON.parse(await readFile(args[3], 'utf8')), document);
                output = args[args.indexOf('-o') + 1];
                assert.notEqual(output, input);
                await writeFile(output, simpleDrawing);
            },
            document,
            'edit',
            input,
        );
        assert.equal(drawing.toString('utf8'), simpleDrawing);
        assert.equal(await readFile(input, 'utf8'), simpleDrawing);
        await assert.rejects(stat(path.dirname(output)), { code: 'ENOENT' });
        await assert.rejects(
            nativeCadPreview(
                async (args) => {
                    output = args[args.indexOf('-o') + 1];
                    throw new Error('test failure');
                },
                document,
                'edit',
                input,
            ),
            /test failure/,
        );
        await assert.rejects(stat(path.dirname(output)), { code: 'ENOENT' });
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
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

test('unsupported recipe operations stop dependent local geometry', () => {
    for (const op of ['fastener', 'requirements', 'table', 'layer', 'unknown']) {
        const g = editor([], [{ op }, { op: 'line', start: [0, 0], end: [10, 0] }]);
        const result = g.resultGeometry();
        assert.equal(result.incomplete, 0);
        assert.equal(result.entities.length, 0);
    }
});

test('corner consuming a whole neighboring edge is not locally baked', () => {
    const g = editor();
    g.L = (message) => message;
    const vertices = [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
    ];
    assert.ok(g.roundOneCorner(vertices, true, 1, 'chamfer', 10).error);
    assert.ok(g.roundOneCorner(vertices, true, 1, 'chamfer', 5).vertices);
});

test('nearest ellipse point includes stationary minima and partial arc endpoints', () => {
    const g = editor();
    const ellipse = { center: [0, 0], u: [10000, 0], v: [0, 1], startAngle: 0, endAngle: 360, counterClockwise: true };
    const p = g.nearestEllipsePoint({ x: 0, y: 0 }, ellipse);
    assert.ok(Math.abs(Math.hypot(...p) - 1) < 1e-8);
    near(g.nearestEllipsePoint({ x: 0, y: 0 }, { ...ellipse, endAngle: 45 }), g.ellipsePoint(ellipse, 45));
});

test('nonplanar DXF line remains native rather than becoming an editable projection', async () => {
    const { adaptEntity } = await import('../resources/recipe-editor/recipe-drawing.mjs');
    const line = { dxfTypeName: 'LINE', startPoint: { x: 0, y: 0, z: 0 }, endPoint: { x: 1, y: 1, z: 1 } };
    assert.equal(adaptEntity(line).localEditable, false);
    assert.equal(adaptEntity({ ...line, endPoint: { x: 1, y: 1, z: 0 } }).localEditable, true);
});

test('local geometry stops before creating or moving entities onto a locked or missing layer', () => {
    const locked = { name: 'LOCKED', locked: true };
    const original = line('A', [0, 0], [10, 0]);
    for (const action of [
        { op: 'line', start: [0, 0], end: [1, 0], layer: 'locked' },
        { op: 'line', start: [0, 0], end: [1, 0], layer: 'MISSING' },
        { op: 'move', select: { handles: ['A'] }, delta: [1, 0], layer: 'LOCKED' },
        { op: 'move', select: { handles: ['A'] }, delta: [1, 0], layer: 'LOCKED', copy: true },
        { op: 'move', select: { handles: ['A'] }, delta: [1, 0], layer: 'MISSING' },
    ]) {
        const g = editor([original], [action]);
        g.state.base.layers = [locked];
        const result = g.resultGeometry();
        assert.equal(result.incomplete, 0);
        assert.equal(result.entities.length, 1);
        near(result.entities[0].segments[0].start, [0, 0]);
    }
    const g = editor([{ ...original, layer: 'LOCKED' }], [{ op: 'delete', select: { handles: ['A'] } }]);
    g.state.base.layers = [locked];
    assert.equal(g.resultGeometry().incomplete, 0);
});

test('coincident mirror axis is rejected by both recipe validation and local geometry', () => {
    const action = {
        op: 'mirror',
        select: { handles: ['A'] },
        axis: [
            [1, 1],
            [1, 1],
        ],
    };
    assert.match(validateCad({ version: 1, actions: [action] }, 'edit').join(' '), /two distinct points/);
    const g = editor([line('A', [0, 0], [10, 0])], [action]);
    assert.equal(g.resultGeometry().incomplete, 0);
    assert.equal(g.resultGeometry().baked.size, 0);
});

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
    const g = editor();
    g.isProfileMode = () => false;
    g.isSceneMode = () => true;
    g.edit = (mutate) => mutate();
    g.state.selected = 0;
    g.setDocument(structuredClone(scene));
    assert.deepEqual(JSON.parse(JSON.stringify(g.documentValue())), scene);
    g.setActionField('size', 2);
    g.state.selected = 1;
    g.setObjectField('name', 'original assembly');
    assert.deepEqual(JSON.parse(JSON.stringify(g.documentValue())), {
        ...scene,
        actions: [{ ...scene.actions[0], size: 2 }, ...scene.actions.slice(1)],
        objects: [scene.objects[0], { ...scene.objects[1], name: 'original assembly' }],
    });
    const future = { ...scene, metadata: { kept: false }, actions: [{ op: 'future', data: [1, null] }] };
    g.setDocument(structuredClone(future));
    assert.deepEqual(JSON.parse(JSON.stringify(g.documentValue())), future);
    assert.match(validateScene(future).join(' '), /Unsupported fields: metadata.*Unknown operation future/);
    const absent = { version: scene.version, objects: scene.objects };
    for (const value of [absent, { ...absent, actions: [] }]) {
        g.setDocument(structuredClone(value));
        assert.deepEqual(JSON.parse(JSON.stringify(g.documentValue())), value);
    }
    const cad = {
        version: 1,
        actions: [
            {
                op: 'hatch',
                select: {
                    layers: ['MATERIAL'],
                    area: { min: 10 },
                    bounds: { xmin: 0, xmax: 100, ymin: 0, ymax: 50 },
                    center: { x: 50, y: 25 },
                    outer: false,
                },
                pattern: 'gost_metal',
                solid: false,
            },
            { op: 'requirements', items: [{ catalog: 'deburr' }, 'Check\nall edges'] },
            {
                op: 'table',
                cells: [
                    ['A | B', ''],
                    ['line 1\nline 2', 'D'],
                ],
                rotation: 30,
                row_heights: [10, null],
                merges: [[0, 0, 1, 2]],
                alignments: [[0, 0, 1]],
            },
            {
                op: 'lwpolyline',
                vertices: [
                    [0, 0, 0.3],
                    [3, 5, 0],
                ],
                closed: false,
            },
        ],
    };
    assert.deepEqual(validateCad(cad), []);
    assert.deepEqual(normalizeCad(cad), cad);
    g.isSceneMode = () => false;
    g.setDocument(structuredClone(cad));
    g.state.selected = 0;
    g.setActionField('angle', 15);
    assert.deepEqual(JSON.parse(JSON.stringify(g.documentValue())), {
        ...cad,
        actions: [{ ...cad.actions[0], angle: 15 }, ...cad.actions.slice(1)],
    });
    const legacy = {
        ...cad,
        extra: { values: [] },
        actions: [
            {
                op: 'lwpolyline',
                vertices: [
                    [0, 0],
                    [1, 1, 0.3],
                ],
                closed: false,
                extra: 7,
            },
        ],
    };
    assert.deepEqual(normalizeCad(legacy), {
        ...legacy,
        actions: [
            {
                ...legacy.actions[0],
                vertices: [
                    [0, 0, 0],
                    [1, 1, 0.3],
                ],
            },
        ],
    });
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

test('structural CAD validation covers table layout, selector modes, lineweights and corners', () => {
    const valid = (action) => validateCad({ version: 1, actions: [action] });
    assert.deepEqual(valid({ op: 'layer', name: 'Geometry', lineweight: -3, visible: false, locked: false }), []);
    assert.match(valid({ op: 'layer', name: 'Geometry', lineweight: 0.55 }).join(' '), /integer required/);
    assert.match(valid({ op: 'layer', name: 'Geometry', lineweight: 12 }).join(' '), /invalid choice/);
    assert.match(valid({ op: 'hatch', select: { handles: ['AB'], area: { min: 10 } } }).join(' '), /Invalid selection/);
    assert.match(
        valid({ op: 'hatch', select: { bounds: { xmin: 2, xmax: 1, ymin: 0, ymax: 2 } } }).join(' '),
        /Invalid selection/,
    );
    assert.match(
        valid({ op: 'hatch', select: { center: { x: 5, y: 1, tolerance: -1 } } }).join(' '),
        /Invalid selection/,
    );
    assert.deepEqual(valid({ op: 'hatch_edit', select: { handles: ['AB'] }, solid: false }), []);
    assert.deepEqual(valid({ op: 'requirements_edit', select: { handles: ['AB'] }, scale: 2 }), []);
    assert.deepEqual(valid({ op: 'table_edit', select: { handles: ['AB'] }, merges: [], alignments: [] }), []);
    assert.match(valid({ op: 'table', cells: Array(101).fill(['']) }).join(' '), /100 rows/);
    assert.match(valid({ op: 'table', cells: [Array(51).fill('')] }).join(' '), /50 columns/);
    assert.match(
        valid({ op: 'table', cells: [['one', 'two']], merges: [[0, 0, 1, 2]] }).join(' '),
        /Clear the other cells/,
    );
    const picks = [
        { handle: 'AC', point: [0, 0] },
        { handle: 'AB', point: [1, 0] },
    ];
    const corners = [{ handle: 'BA', point: [3, 1] }, { picks }];
    assert.deepEqual(valid({ op: 'fillet', radius: 3, corners, layer: 'OUT' }), []);
    assert.deepEqual(valid({ op: 'chamfer', distance: 3, picks }), []);
    assert.match(valid({ op: 'fillet', radius: 3, picks, corners }).join(' '), /Choose edge picks/);
    assert.equal(publicCatalog().sceneActions.length, 27);
});
