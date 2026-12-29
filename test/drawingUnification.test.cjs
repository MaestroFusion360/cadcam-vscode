const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserPort, line, square } = require('./drawingPort.helpers.cjs');
const port = '../resources/recipe-editor/drawing-editor/';

async function model() {
    const { createDrawingStore } = await import(port + 'document/document-store.js');
    const { createEntityGeometry } = await import(port + 'document/entities.js');
    const { createPropertyTransfer } = await import(port + 'document/property-transfer.js');
    const { createMacroCommands } = await import(port + 'document/macro.js');
    const { createDxfWriter } = await import(port + 'io/dxf-writer.js');
    const store = createDrawingStore();
    const entities = createEntityGeometry({ measureLine: () => 1 });
    const propertyTransfer = createPropertyTransfer({ store });
    const macro = createMacroCommands({ store, entities, propertyTransfer });
    const writer = createDxfWriter({ store, entities });
    return { store, entities, macro, writer, propertyTransfer };
}

test('all object snaps are enabled on a fresh drawing editor', async () => {
    const ui = await browserPort();
    const { Snapping } = await import(port + 'snapping/snapping.js');
    assert.deepEqual(ui.editor.getViewState().snap, Snapping.SNAP_KINDS);
    const previousDefaults = Snapping.SNAP_KINDS.slice(0, 7);
    ui.editor.restoreViewState({ snap: previousDefaults });
    assert.deepEqual(ui.editor.getViewState().snap, Snapping.SNAP_KINDS);
    ui.editor.restoreViewState({ snap: previousDefaults, snapVersion: 2 });
    assert.deepEqual(ui.editor.getViewState().snap, previousDefaults);
    ui.editor.restoreViewState({ snap: ['Points'] });
    assert.deepEqual(ui.editor.getViewState().snap, ['Points']);
    ui.editor.restoreViewState({ snap: Snapping.SNAP_KINDS });
});

test('generic macros use MiniCAD XDATA, retain geometry through edit and dissolve, and support undo', async () => {
    const { store, macro, writer } = await model();
    const ui = await browserPort();
    store.change(() => {
        const a = store.put(line([0, 0], [10, 0]), '0');
        const b = store.put(line([0, 0], [0, 20]), '0');
        store.setSelection([a.id, b.id]);
    });
    macro.create();
    const block = store.entities()[0];
    assert.equal(block.kind, 'block');
    assert.equal(block.macro, true);
    assert.match(block.name, /^MC_MACRO_/);
    assert.equal(block.members.length, 2);
    ui.openDXF(writer());
    assert.equal(ui.document().entities[0].macro, true);
    store.travel(true);
    assert.equal(store.entities().length, 2);
    store.travel(false);
    store.setSelection([block.id]);
    macro.edit();
    assert.ok(store.document.macroEdit);
    assert.equal(store.entities().length, 2);
    store.change(() => {
        store.put(line([1, 1], [2, 2]), '0');
    });
    macro.finish();
    assert.equal(store.entities()[0].members.length, 3);
    assert.equal(store.document.macroEdit, undefined);
    store.setSelection([store.entities()[0].id]);
    macro.destroy();
    assert.equal(store.entities().length, 3);
    store.travel(true);
    assert.equal(store.entities()[0].macro, true);
});

test('macro edit session is undoable and persists in a draft with the original DXF', async () => {
    const { store, macro, writer } = await model();
    store.change(() => {
        const a = store.put(line([0, 0], [10, 0]), '0');
        store.setSelection([a.id]);
    });
    macro.create();
    const ui = await browserPort();
    ui.openDXF(writer());
    const id = ui.document().entities[0].id;
    ui.editor.restoreViewState({ selection: [id] });
    // Use the model to create an expanded session and restore the editing envelope.
    store.setSelection([store.entities()[0].id]);
    macro.edit();
    const expanded = store.document;
    ui.editor.openJSON({ format: 'MiniCAD-JS', version: 1, dxf: writer(), editing: expanded });
    assert.ok(ui.document().macroEdit);
    const draft = ui.editor.getEditableFile(true);
    ui.editor.openJSON(draft);
    assert.ok(ui.document().macroEdit);
    ui.key('Escape');
    assert.equal(ui.document().entities[0].macro, true);
    ui.key('z', { ctrlKey: true });
    assert.ok(ui.document().macroEdit);
});

test('raise and lower retain relative order, undo and survive DXF export', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [1, 0]), line([0, 0], [2, 0]), line([0, 0], [3, 0])]);
    ui.openDXF(ui.exportDXF());
    const ids = ui.document().entities.map((e) => e.id);
    ui.editor.restoreViewState({ selection: [ids[0], ids[1]] });
    ui.key('PageUp');
    assert.deepEqual(
        ui.document().entities.map((e) => e.id),
        [ids[2], ids[0], ids[1]],
    );
    ui.key('z', { ctrlKey: true });
    assert.deepEqual(
        ui.document().entities.map((e) => e.id),
        ids,
    );
    ui.key('y', { ctrlKey: true });
    assert.deepEqual(
        ui.document().entities.map((e) => e.id),
        [ids[2], ids[0], ids[1]],
    );
    ui.openDXF(ui.exportDXF());
    assert.deepEqual(
        ui.document().entities.map((e) => e.vertices[1][0]),
        [3, 1, 2],
    );
    ui.editor.restoreViewState({ selection: [ui.document().entities[2].id] });
    ui.key('PageDown');
    assert.deepEqual(
        ui.document().entities.map((e) => e.vertices[1][0]),
        [2, 3, 1],
    );
});

test('solid fill dialog and MiniCAD hatch choices retain DXF pattern metadata', async () => {
    const ui = await browserPort();
    ui.load([square(0, 20)]);
    ui.tool('Hatch');
    ui.points([[5, 5]]);
    assert.equal(ui.element('hatch-dialog').open, true);
    ui.element('hatch-solid').checked = true;
    ui.click('hatch-apply');
    assert.equal(ui.document().entities.at(-1).solid, true);
    ui.openDXF(ui.exportDXF());
    assert.equal(ui.document().entities.at(-1).solid, true);
    ui.load([square(0, 20)]);
    ui.tool('Hatch');
    ui.points([[5, 5]]);
    ui.element('hatch-pattern').value = 'gost_non-metal';
    ui.element('hatch-scale').value = '2';
    ui.click('hatch-apply');
    const hatch = ui.document().entities.at(-1);
    assert.equal(hatch.pattern, 'gost_non-metal');
    assert.ok(hatch.patternLines.length > 1);
    ui.openDXF(ui.exportDXF());
    assert.equal(ui.document().entities.at(-1).pattern, 'gost_non-metal');
    assert.equal(ui.document().entities.at(-1).patternLines.length, hatch.patternLines.length);
});

test('hatch preview clips the selected circular contour and its hole', async () => {
    const ui = await browserPort();
    const canvas = ui.element('hatch-preview');
    const original = canvas.getContext;
    const calls = [];
    canvas.width = 274;
    canvas.height = 220;
    canvas.getContext = () =>
        Object.fromEntries(
            [
                'setTransform',
                'fillRect',
                'save',
                'restore',
                'beginPath',
                'moveTo',
                'lineTo',
                'arc',
                'closePath',
                'clip',
                'fill',
                'stroke',
                'setLineDash',
            ].map((name) => [name, (...args) => calls.push([name, ...args])]),
        );
    try {
        ui.load();
        ui.tool('Circle');
        ui.points([
            [0, 0],
            [20, 0],
        ]);
        ui.key('Escape');
        ui.tool('Circle');
        ui.points([
            [0, 0],
            [5, 0],
        ]);
        ui.key('Escape');
        ui.tool('Hatch');
        ui.points([[10, 0]]);
        assert.equal(ui.element('hatch-dialog').open, true);
        assert.equal(ui.element('hatch-error').textContent, '');
        assert.ok(calls.filter(([name]) => name === 'arc').length >= 4);
        assert.ok(calls.some(([name, rule]) => name === 'clip' && rule === 'evenodd'));
        ui.click('hatch-close');
        assert.equal(ui.element('hatch-dialog').open, false);
    } finally {
        canvas.getContext = original;
        delete canvas.width;
        delete canvas.height;
    }
});

test('technical symbols use the same stroke font in the canvas geometry and DXF block', async () => {
    const ui = await browserPort();
    const { symbolDrawing } = await import(port + 'geometry/symbols.js');
    const { readDxfDocument } = await import(port + 'document/dxf-document.js');
    const { registerDrawingFont, gostText } = await import(port + 'geometry/gost.js');
    const { libreCadFont } = await import(port + 'geometry/lff.js');
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const font = 'lc_opengost-ar.lff';
    const bytes = readFileSync(join(__dirname, '../resources/fonts', font));
    registerDrawingFont(libreCadFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)), font, [
        font,
    ]);
    const oldBody = globalThis.document.body;
    globalThis.document.body = { dataset: { drawingFonts: encodeURIComponent(JSON.stringify([[font, '']])) } };
    try {
        const base = { kind: 'symbol', layer: '0', p: [0, 0], angle: 0, scale: 1, height: 3.5 };
        const symbols = [
            { ...base, family: 'surface', surface_type: 'Basic', parameter: 'Ra', value: '1.6', extra: 'A' },
            { ...base, family: 'datum', datum: 'A' },
            {
                ...base,
                family: 'gdt',
                gdt_type: 'Perpendicularity',
                tolerance: '0.02',
                datums: [{ label: 'A', modifier: '' }],
            },
            {
                ...base,
                family: 'macro',
                parameters: {
                    tool: 'section',
                    label: 'A',
                    length: 20,
                    head: 'filled',
                    arrow_length: 3,
                    arrow_width: 1,
                    arrow_scale: 1,
                },
            },
        ];
        for (const symbol of symbols) {
            const labels = symbolDrawing(symbol).filter((p) => p.type === 'text');
            assert.ok(labels.length);
            for (const label of labels) {
                assert.equal(label.gostFont, font);
                assert.ok(gostText(label), label.text);
            }
        }
        ui.load(symbols);
        const source = readDxfDocument(ui.exportDXF());
        const labels = [...source.blocks.values()]
            .flatMap((b) => b.entities)
            .filter((e) => e.type === 'TEXT' || e.type === 'MTEXT');
        assert.ok(labels.length >= 8);
        assert.ok(labels.every((e) => e.tags.some(([code, value]) => code === 7 && value === font)));
    } finally {
        globalThis.document.body = oldBody;
    }
});

test('graphic properties transfer between independent documents without copying geometry or IDs', async () => {
    const a = await model(),
        b = await model();
    a.store.change(() => {
        const entity = a.store.put(
            {
                ...line([0, 0], [1, 0]),
                attributeSnapshot: {
                    type: 'LINE',
                    tags: [
                        [62, '1'],
                        [370, '25'],
                    ],
                },
            },
            '0',
        );
        a.store.setSelection([entity.id]);
    });
    b.store.change(() => {
        b.store.put(line([0, 0], [2, 0]), '0');
        const entity = b.store.put(line([1, 1], [4, 4]), '0');
        b.store.setSelection([entity.id]);
    });
    const properties = a.propertyTransfer.copyProperties(a.store.selectedEntities()[0]);
    b.propertyTransfer.pasteProperties(b.store.selectedEntities(), properties);
    const entity = b.store.entities()[1];
    assert.equal(entity.id, 2);
    assert.deepEqual(
        entity.vertices.map((v) => v.slice(0, 2)),
        [
            [1, 1],
            [4, 4],
        ],
    );
    assert.deepEqual(entity.attributeSnapshot.tags, [
        [62, '1'],
        [370, '25'],
    ]);
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    assert.equal(tagValue(readDxfDocument(b.writer()).entities[1].tags, 62), '1');
    b.store.travel(true);
    assert.equal(b.store.entities()[1].attributeSnapshot, undefined);
});

test('dimension type selection retains the picked circular source and honors fixed coordinate fields', async () => {
    const ui = await browserPort();
    const { attachCanvasPicker } = require('./drawingPort.helpers.cjs');
    ui.load();
    ui.tool('Circle');
    ui.points([
        [0, 0],
        [10, 0],
    ]);
    ui.key('Escape');
    ui.tool('Dimension');
    ui.points([[10, 0]]);
    const chooser = ui.element('dimension-kind');
    chooser.value = 'Radius dimension';
    chooser.events.change();
    ui.element('coordinate').value = '23';
    const canvas = attachCanvasPicker(ui);
    try {
        canvas.pick([15, 12]);
    } finally {
        canvas.cleanup();
    }
    const dim = ui.document().entities.at(-1);
    assert.equal(dim.kind, 'dimension');
    assert.equal(dim.dim, 'radius');
    assert.equal(dim.p[0], 23);
    assert.equal(dim.sources.length, 1);
    assert.equal(ui.element('coordinate').value, '');
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const before = dimensionParts(dim);
    assert.ok(Math.abs(before.text.angle - Math.atan2(dim.b[1] - dim.a[1], dim.b[0] - dim.a[0])) < 1e-8);
    ui.openDXF(ui.exportDXF());
    const reopened = dimensionParts(ui.document().entities.at(-1));
    assert.ok(Math.abs(reopened.text.angle - before.text.angle) < 1e-8);
    assert.ok(Math.hypot(reopened.text.p[0] - before.text.p[0], reopened.text.p[1] - before.text.p[1]) < 1e-8);
});

test('wood hatch uses the MiniCAD circular stroke block and survives DXF round trip', async () => {
    const ui = await browserPort();
    const { readDxfDocument } = await import(port + 'document/dxf-document.js');
    ui.load([square(0, 20)]);
    ui.tool('Hatch');
    ui.points([[5, 5]]);
    ui.element('hatch-pattern').value = 'gost_wood';
    ui.click('hatch-apply');
    assert.equal(ui.document().entities.at(-1).pattern, 'gost_wood');
    const dxf = ui.exportDXF();
    const source = readDxfDocument(dxf);
    const definition = [...source.blocks.entries()].find(([name]) => name.startsWith('MC_HATCH_'))[1];
    assert.equal(definition.entities[0].type, 'HATCH');
    assert.ok(definition.entities.slice(1).every((e) => e.type === 'ARC'));
    ui.openDXF(dxf);
    assert.equal(ui.document().entities.at(-1).pattern, 'gost_wood');
});

test(
    'native MiniCAD macros and SORTENTSTABLE round-trip with a clean DXF audit',
    { skip: !process.env.CADCAM_MINICAD_PYTHON || !process.env.CADCAM_MINICAD_SOURCE },
    async () => {
        const python = process.env.CADCAM_MINICAD_PYTHON,
            cwd = process.env.CADCAM_MINICAD_SOURCE;
        const { execFileSync } = require('node:child_process');
        const fixture = execFileSync(
            python,
            [
                '-c',
                [
                    'import ezdxf,sys',
                    'from app.dxf.annotations.macro import create_macro',
                    'd=ezdxf.new("R2010",units=4); m=d.modelspace()',
                    'a=m.add_line((0,0),(10,0)); b=m.add_solid([(0,0),(0,10),(10,0)])',
                    'r=create_macro(d,[a.dxf.handle,b.dxf.handle]); m.add_circle((15,15),3); d.write(sys.stdout)',
                ].join('\n'),
            ],
            { cwd, encoding: 'utf8' },
        );
        const ui = await browserPort();
        ui.openDXF(fixture);
        const macro = ui.document().entities.find((e) => e.macro);
        assert.ok(macro);
        assert.deepEqual(
            macro.members.map((e) => e.kind),
            ['line', 'hatch'],
        );
        ui.editor.restoreViewState({ selection: [macro.id] });
        ui.key('PageUp');
        execFileSync(
            python,
            [
                '-c',
                [
                    'import ezdxf,sys,io',
                    'from app.dxf.annotations.macro import is_macro',
                    'd=ezdxf.read(io.StringIO(sys.stdin.read())); m=d.modelspace()',
                    'r=list(m.entities_in_redraw_order())',
                    'assert [e.dxftype() for e in r]==["CIRCLE","INSERT"]',
                    'assert is_macro(r[-1]); assert [e.dxftype() for e in r[-1].block()]==["LINE","SOLID"]',
                    'assert not d.audit().errors',
                ].join('\n'),
            ],
            { cwd, input: ui.exportDXF(), encoding: 'utf8' },
        );
    },
);
