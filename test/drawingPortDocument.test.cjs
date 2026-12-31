const { test } = require('node:test');
const {
    assert,
    path,
    port,
    layer,
    line,
    polygon,
    browserPort,
    promisify,
    execFile,
} = require('./drawingPort.helpers.cjs');

test('a failed drawing transaction restores the document, selection and next entity ID', async () => {
    const { createDrawingStore } = await import(port + 'document/document-store.js');
    const store = createDrawingStore();
    store.change(() => store.put(line([0, 0], [1, 0]), '0'));
    store.setSelection([1]);
    assert.throws(
        () =>
            store.change(() => {
                store.put(line([0, 0], [0, 1]), '0');
                store.clearSelection();
                throw new Error('Rejected edit');
            }),
        /Rejected edit/,
    );
    assert.deepEqual(
        store.entities().map(({ id }) => id),
        [1],
    );
    assert.deepEqual([...store.selection], [1]);
    assert.equal(store.canUndo(), true);
    store.change(() => store.put(line([0, 0], [0, 1]), '0'));
    assert.deepEqual(
        store.entities().map(({ id }) => id),
        [1, 2],
    );
    store.travel(true);
    assert.deepEqual(
        store.entities().map(({ id }) => id),
        [1],
    );
    store.travel(true);
    assert.equal(store.entities().length, 0);
});

test('drawing dirty tracks the saved history state and rejects nonfinite mutations', async () => {
    const { createDrawingStore } = await import(port + 'document/document-store.js');
    const store = createDrawingStore();
    store.change(() => store.put(line([0, 0], [1, 0]), '0'));
    assert.equal(store.dirty, true);
    store.markSaved();
    assert.equal(store.dirty, false);
    store.travel(true);
    assert.equal(store.dirty, true);
    store.travel(false);
    assert.equal(store.dirty, false);
    assert.throws(
        () =>
            store.change(() => {
                store.entities()[0].vertices[0][0] = Infinity;
            }),
        /Invalid document/,
    );
    assert.equal(store.entities()[0].vertices[0][0], 0);
    assert.equal(store.dirty, false);
    assert.throws(() => store.change(() => store.put({ kind: 'point', p: [NaN, 0] }, '0')), /Invalid document/);
});

test('changing a line bulge changes the exported DXF entity type', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0])]);
    ui.click('all');
    let input = ui
        .element('properties')
        .children.find((row) => row.className === 'propRow')
        .children.find((input) => input.title === 'Bulge');
    input.value = '0.5';
    input.onchange();
    assert.equal(ui.document().entities[0].kind, 'arc');
    const arc = ui.exportDXF();
    ui.openDXF(arc);
    assert.equal(ui.document().entities[0].kind, 'arc');
    assert.ok(Math.abs(ui.document().entities[0].vertices[0][2] - 0.5) < 1e-8);
    ui.click('all');
    input = ui
        .element('properties')
        .children.find((row) => row.className === 'propRow')
        .children.find((input) => input.title === 'Bulge');
    input.value = '0';
    input.onchange();
    assert.equal(ui.document().entities[0].kind, 'line');
    assert.doesNotThrow(ui.exportDXF);
});

test('non-planar DXF entities are preserved instead of flattened', async () => {
    const ui = await browserPort();
    const source = [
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
        '30',
        '10',
        '11',
        '10',
        '21',
        '0',
        '31',
        '20',
        '0',
        'ENDSEC',
        '0',
        'EOF',
        '',
    ].join('\n');
    ui.openDXF(source);
    assert.equal(ui.document().entities.length, 0);
    assert.equal(ui.exportDXF(), source);
});

test('shallow bulge preserves analytical area and midpoint', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const chord = 1e6;
    const bulge = 1e-8;
    const arc = new G.Segment([0, 0], [chord, 0], bulge);
    const midpoint = G.segment_point(arc, 0.5);
    assert.ok(Math.abs(midpoint[0] - chord / 2) < 1e-8);
    assert.ok(Math.abs(midpoint[1] + (chord * bulge) / 2) < 1e-10);
    const contour = new G.Contour(
        [
            [0, 0, bulge],
            [chord, 0, 0],
        ],
        true,
    );
    const expected = (chord * chord * bulge) / 3;
    assert.ok(Math.abs(contour.signed_area() - expected) < expected * 1e-9);
    assert.deepEqual(G.segment_point(arc, 0), [0, 0]);
    assert.deepEqual(G.segment_point(arc, 1), [chord, 0]);
});

test('drawing rejects duplicate entity IDs and invalid points before replacing the document', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [1, 0])]);
    const before = ui.document();
    assert.throws(() => ui.load([line([0, 0], [1, 0]), { ...line([0, 0], [0, 1]), id: 1 }]), /Invalid document/);
    assert.deepEqual(ui.document(), before);
    assert.throws(() => ui.load([{ kind: 'point', p: [null, 0], layer: '0' }]), /Invalid document/);
    assert.deepEqual(ui.document(), before);
});

test('oversized INSERT retains a bounded partial reference and original DXF', async () => {
    const { createEntityGeometry } = await import(port + 'document/entities.js');
    const { createDxfReader } = await import(port + 'io/dxf-reader.js');
    const { readDxfDocument } = await import(port + 'document/dxf-document.js');
    const dxf = [
        '0',
        'SECTION',
        '2',
        'BLOCKS',
        '0',
        'BLOCK',
        '2',
        'B',
        '10',
        '0',
        '20',
        '0',
        '30',
        '0',
        '0',
        'LINE',
        '8',
        '0',
        '10',
        '0',
        '20',
        '0',
        '11',
        '1',
        '21',
        '0',
        '0',
        'ENDBLK',
        '0',
        'ENDSEC',
        '0',
        'SECTION',
        '2',
        'ENTITIES',
        '0',
        'INSERT',
        '2',
        'B',
        '8',
        '0',
        '10',
        '0',
        '20',
        '0',
        '70',
        '100001',
        '71',
        '1',
        '44',
        '2',
        '0',
        'ENDSEC',
        '0',
        'EOF',
        '',
    ].join('\n');
    const source = readDxfDocument(dxf);
    const reader = createDxfReader({ entities: createEntityGeometry({ measureLine: () => 1 }) });
    const record = source.entities.find((item) => item.type === 'INSERT');
    const reference = reader.referenceDrawing(source, record);
    assert.equal(reference.incomplete, true);
    assert.ok(reference.paths.length > 0 && reference.paths.length < 100001);
    assert.deepEqual(reference.snapShapes, []);
    const ui = await browserPort();
    ui.openDXF(dxf);
    assert.equal(ui.exportDXF(), dxf);
});

test('focused button does not delete drawing geometry or complete the drawing command', async () => {
    const { bindKeyboard } = await import(port + 'input/keyboard.js');
    const oldWindow = globalThis.window;
    const oldDocument = globalThis.document;
    let listener;
    const calls = [];
    globalThis.window = {
        addEventListener: (_, callback) => {
            listener = callback;
        },
    };
    globalThis.document = { activeElement: { tagName: 'BUTTON' }, getElementById: () => ({ open: false }) };
    try {
        bindKeyboard({
            session: {},
            store: {},
            commands: { activate: (mode) => calls.push(mode), complete: () => calls.push('complete') },
        });
        listener({ key: 'Delete' });
        listener({ key: 'Enter' });
        assert.deepEqual(calls, []);
        globalThis.document.activeElement.tagName = 'CANVAS';
        listener({ key: 'Delete' });
        listener({ key: 'Enter' });
        assert.deepEqual(calls, ['Delete', 'complete']);
    } finally {
        globalThis.window = oldWindow;
        globalThis.document = oldDocument;
    }
});

test('drawing editor retains GOST TEXT style, width, slant and diameter on export', async () => {
    const ui = await browserPort();
    const dxf = [
        '0',
        'SECTION',
        '2',
        'TABLES',
        '0',
        'TABLE',
        '2',
        'STYLE',
        '0',
        'STYLE',
        '2',
        'Draft',
        '3',
        'gost_au.shx',
        '51',
        '15',
        '0',
        'ENDTAB',
        '0',
        'ENDSEC',
        '0',
        'SECTION',
        '2',
        'ENTITIES',
        '0',
        'TEXT',
        '7',
        'Draft',
        '10',
        '1',
        '20',
        '2',
        '40',
        '5',
        '41',
        '0.8',
        '1',
        '\u230030',
        '0',
        'ENDSEC',
        '0',
        'EOF',
        '',
    ].join('\n');
    ui.openDXF(dxf);
    const [label] = ui.document().entities;
    assert.equal(label.gostFont, 'GOST_AU');
    assert.equal(label.widthFactor, 0.8);
    assert.ok(Math.abs(label.oblique - Math.PI / 12) < 1e-8);
    ui.load([{ ...label, text: '\u220535' }]);
    ui.openDXF(ui.exportDXF());
    const [edited] = ui.document().entities;
    assert.equal(edited.text, '\u220535');
    assert.equal(edited.gostFont, 'GOST_AU');
    assert.equal(edited.widthFactor, 0.8);
    assert.ok(Math.abs(edited.oblique - label.oblique) < 1e-8);
});

test('LibreCAD fonts render DXF TEXT and MTEXT and preserve the original font reference', async () => {
    const { readFile } = require('node:fs/promises');
    const { libreCadFont } = await import(port + 'geometry/lff.js');
    const { registerDrawingFont, gostText } = await import(port + 'geometry/gost.js');
    const { fontAliases } = await import(port + 'geometry/font-programs.js');
    const ui = await browserPort();
    for (const style of ['lc_opengost-ar', 'lc_opengost-br']) {
        const name = style + '.lff';
        const bytes = await readFile(path.join(__dirname, '../resources/fonts', name));
        registerDrawingFont(libreCadFont(bytes), name, fontAliases(name, new Set()));
        for (const font of [style, name]) {
            const header =
                '0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nSTYLE\n0\nSTYLE\n2\nDraft\n3\n' +
                font +
                '\n0\nENDTAB\n0\nENDSEC\n';
            const tags = '\n7\nDraft\n10\n0\n20\n0\n40\n5\n1\n';
            ui.openDXF(
                header +
                    '0\nSECTION\n2\nENTITIES\n0\nTEXT' +
                    tags +
                    '\u230030\u00b10,2\n0\nMTEXT' +
                    tags +
                    'R1\\P4\n0\nENDSEC\n0\nEOF\n',
            );
            const [label, note] = ui.document().entities;
            const glyphs = gostText(label).glyphs;
            assert.equal(glyphs[0].polylines.length, 2);
            assert.ok(glyphs[0].polylines.some((line) => line.length > 16));
            assert.equal(note.text, 'R1\n4');
            assert.equal(note.gostFont, font);
            ui.load([label, note]);
            ui.openDXF(ui.exportDXF());
            assert.deepEqual(
                ui.document().entities.map((e) => e.gostFont),
                [font, font],
            );
        }
    }
});

test('Text remembers a drawing font and adds its STYLE to an imported DXF', async () => {
    const ui = await browserPort();
    ui.load();
    ui.openDXF(ui.exportDXF());
    const file = 'lc_opengost-ar.lff';
    const other = 'lc_opengost-br.lff';
    const files = [file, other].map((name) => [
        name,
        'data:application/octet-stream;base64,' +
            require('node:fs')
                .readFileSync(path.join(__dirname, '../resources/fonts', name))
                .toString('base64'),
    ]);
    globalThis.document.body = { dataset: { drawingFonts: encodeURIComponent(JSON.stringify(files)) } };
    try {
        ui.tool('Text');
        ui.points([
            [1, 2],
            [65, 20],
        ]);
        ui.element('text-content').value = 'R30';
        assert.equal(ui.element('text-font').value, file);
        for (const style of ['bold', 'italic', 'underline']) ui.click('text-' + style);
        ui.element('text-form').onsubmit({ preventDefault() {} });
        const saved = ui.exportDXF();
        assert.ok(saved.includes(file));
        ui.openDXF(saved);
        assert.equal(ui.document().entities[0].gostFont, file);
        assert.equal(ui.document().entities[0].text, 'R30');
        for (const style of ['bold', 'italic', 'underline']) assert.ok(ui.document().entities[0][style]);
        ui.click('all');
        ui.element('properties')
            .children.find((e) => e.textContent === 'Edit text')
            .onclick();
        assert.equal(ui.element('text-font').value, file);
        ui.element('text-font').value = other;
        ui.element('text-form').onsubmit({ preventDefault() {} });
        ui.openDXF(ui.exportDXF());
        assert.equal(ui.document().entities[0].gostFont, other);
        ui.tool('Text');
        ui.points([
            [20, 30],
            [65, 45],
        ]);
        assert.equal(ui.element('text-font').value, file);
        ui.element('text-cancel').onclick();
    } finally {
        delete globalThis.document.body;
    }
});

test(
    'dimension inscriptions match MiniCAD for limits, units, notes and numeric replacements',
    {
        skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON,
    },
    async () => {
        const { dimensionLabel } = await import(port + 'geometry/dimension.js');
        const cases = [
            { format: 'limits', upper: 0.025, lower: -0.016, unit: 'mm', suffix: 'mm REF', suffix_text: 'REF' },
            { format: 'deviations', upper: 0.02, lower: 0, prefix: '2x ', parentheses: true, below: 'REF' },
            { format: 'symmetric', upper: 0.1, lower: -0.1, override: '32.123', numeric_override: true },
        ].map((row) => ({ decimals: 2, ...row }));
        const script = [
            'import json,sys',
            'from app.dxf.annotations.dimensions import dimension_inscription',
            'print(json.dumps([dimension_inscription(row, 30).mtext() for row in json.loads(sys.argv[1])]))',
        ].join('\n');
        const { stdout } = await promisify(execFile)(
            process.env.CADCAM_MINICAD_PYTHON,
            ['-B', '-c', script, JSON.stringify(cases)],
            {
                cwd: path.resolve(process.env.CADCAM_MINICAD_SOURCE),
            },
        );
        const actual = cases.map((row) => dimensionLabel({ ...row, annotation: row, tolerance: row }, 30).rawText);
        assert.deepEqual(actual, JSON.parse(stdout));
    },
);

test('dimension editor saves inscription and style together and cancels without mutating geometry', async () => {
    const ui = await browserPort();
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    ui.load();
    ui.tool('Horizontal dimension');
    ui.click('tolerance-setup');
    ui.element('dim-before').value = '2x ';
    ui.element('dim-after').value = 'REF';
    ui.element('dim-below').value = 'A';
    ui.element('dim-value').value = '32,5';
    ui.element('tolerance-form').onsubmit({ preventDefault() {} });
    ui.points([
        [0, 0],
        [30, 0],
        [15, 10],
    ]);
    ui.openDXF(ui.exportDXF());
    const parts = () => dimensionParts(ui.document().entities[0]);
    assert.equal(parts().measured, 30);
    assert.equal(parts().text.text, '2x 32.5 REF\nA');
    ui.click('all');
    const edit = () =>
        ui
            .element('properties')
            .children.find((child) => child.textContent === 'Edit dimension')
            .onclick();
    edit();
    const height = () => ui.element('dim-style').children[1].children.find((child) => child.title === 'Text height');
    height().value = '8';
    height().onchange();
    ui.click('tolerance-cancel');
    assert.equal(parts().text.height, 5);
    edit();
    height().value = '7';
    height().onchange();
    ui.element('dim-value').value = '';
    ui.element('tolerance-form').onsubmit({ preventDefault() {} });
    ui.openDXF(ui.exportDXF());
    assert.equal(parts().text.height, 7);
    assert.equal(parts().text.text, '2x 30 REF\nA');
    assert.equal(parts().measured, 30);
});

test('dimension fits follow each measured size and preserve the GOST face in DXF', async () => {
    const ui = await browserPort();
    ui.load();
    const file = 'lc_opengost-ar.lff';
    globalThis.document.body = { dataset: { drawingFonts: encodeURIComponent(JSON.stringify([[file, '']])) } };
    try {
        ui.tool('Horizontal dimension');
        ui.click('tolerance-setup');
        ui.element('dim-default').checked = true;
        ui.element('dim-it').value = '8';
        ui.element('dim-it').onchange();
        assert.equal(ui.element('dim-fit').value, 'H8');
        assert.equal(ui.element('dim-grade').checked, true);
        ui.element('dim-element').value = 'Shaft';
        ui.element('dim-element').onchange();
        assert.equal(ui.element('dim-fit').value, 'h8');
        ui.element('dim-fit').value = 'h7';
        ui.element('dim-fit').onchange();
        assert.equal(ui.element('dim-it').value, '7');
        ui.element('dim-element').value = 'Hole';
        ui.element('dim-element').onchange();
        ui.element('tolerance-form').onsubmit({ preventDefault() {} });
        for (const size of [30, 50.038])
            ui.points([
                [0, 0],
                [size, 0],
                [10, 10],
            ]);
        ui.openDXF(ui.exportDXF());
        assert.deepEqual(
            ui.document().entities.map((entity) => entity.tolerance.upper),
            [0.021, 0.03],
        );
        for (const entity of ui.document().entities) {
            assert.equal(entity.annotation.gostFont, file);
            assert.equal(entity.annotation.fit, 'H7');
        }
        ui.tool('Horizontal dimension');
        ui.click('tolerance-setup');
        ui.element('dim-fit').value = '';
        ui.element('dim-show').checked = false;
        ui.element('dim-fit').onchange();
        ui.element('dim-default').checked = true;
        ui.element('tolerance-form').onsubmit({ preventDefault() {} });
    } finally {
        delete globalThis.document.body;
    }
});

test('failed angular import preserves geometry and failed view preparation preserves history', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [1, 1])]);
    const before = ui.document();
    assert.throws(() => ui.load([{ kind: 'dimension', dim: 'angular', layer: '0' }]), /Invalid document/);
    assert.deepEqual(ui.document(), before);
    const { createDrawingStore } = await import(port + 'document/document-store.js');
    const store = createDrawingStore();
    store.load(before);
    store.change(() => {
        store.document.layers[0].visible = false;
    });
    store.travel(true);
    assert.equal(store.dirty, false);
    store.setSelection([1]);
    assert.throws(
        () =>
            store.load({ entities: [], layers: { 0: layer() } }, undefined, () => {
                throw Error('fit failed');
            }),
        /fit failed/,
    );
    assert.deepEqual(store.document, before);
    assert.deepEqual([...store.selection], [1]);
    store.travel(false);
    assert.equal(store.document.layers[0].visible, false);
    assert.equal(store.dirty, true);
});

test('radius defaults do not relabel linear or diameter dimensions after DXF exchange', async () => {
    const ui = await browserPort();
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    ui.load();
    ui.tool('Radius dimension');
    ui.click('tolerance-setup');
    ui.element('dim-default').checked = true;
    ui.element('tolerance-form').onsubmit({ preventDefault() {} });
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [10, 0],
        [5, 4],
    ]);
    ui.tool('Circle');
    ui.points([
        [0, 0],
        [10, 0],
    ]);
    ui.tool('Diameter dimension');
    ui.points([
        [0, 10],
        [0, 20],
    ]);
    ui.openDXF(ui.exportDXF());
    const labels = ui
        .document()
        .entities.filter((e) => e.kind === 'dimension')
        .map((e) => dimensionParts(e).text.text);
    assert.equal(labels[0], '10');
    assert.match(labels[1], /^[\u2300\u00d8]20$/);
});

test('two-point arc accepts a semicircle despite binary rounding', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    for (const ccw of [true, false]) {
        const [center, radius, start, end] = G.circular_arc_two_points([0, 0], [0.1 + 0.2, 0], 0.15, ccw);
        assert.ok(G.dist(center, [0.15, 0]) < 1e-14);
        assert.equal(radius, 0.15);
        assert.equal(G.mod(end - start, 360), 180);
    }
    assert.throws(() => G.circular_arc_two_points([0, 0], [0.300001, 0], 0.15), /Radius is too small/);
});

test('legacy DXF survives a second save with XLINE and lightweight polylines', async () => {
    const ui = await browserPort();
    ui.load();
    const python = process.env.CADCAM_MINICAD_PYTHON;
    const source = python
        ? (
              await promisify(execFile)(python, [
                  '-B',
                  '-c',
                  "import ezdxf,sys; d=ezdxf.new('R12'); d.modelspace().add_line((0,0),(10,0)); d.write(sys.stdout)",
              ])
          ).stdout
        : '0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n8\n0\n10\n0\n20\n0\n11\n10\n21\n0\n0\nENDSEC\n0\nEOF\n';
    ui.openDXF(source);
    ui.tool('Horizontal');
    ui.element('infinite').checked = true;
    ui.points([
        [0, 3],
        [10, 3],
    ]);
    ui.tool('Rectangle');
    ui.points([
        [1, 2],
        [4, 5],
    ]);
    const saved = ui.exportDXF();
    assert.match(saved, /AC1018/);
    if (python)
        await promisify(execFile)(python, [
            '-B',
            '-c',
            [
                'import ezdxf,sys,io,base64',
                'd=ezdxf.read(io.StringIO(base64.b64decode(sys.argv[1]).decode()))',
                's=io.StringIO(); d.write(s); d=ezdxf.read(io.StringIO(s.getvalue()))',
                "assert sorted(e.dxftype() for e in d.modelspace())==['LINE','LWPOLYLINE','XLINE']",
                'assert not d.audit().errors',
            ].join('\n'),
            Buffer.from(saved).toString('base64'),
        ]);
    ui.openDXF(saved);
    assert.deepEqual(
        ui.document().entities.map((e) => e.kind),
        ['line', 'xline', 'polyline'],
    );
});

test('offset keeps DXF attributes, rejects variable widths and preserves single segment types', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    ui.load([
        polygon([
            [0, 0],
            [30, 0],
            [30, 30],
            [0, 30],
        ]),
    ]);
    const base = ui
        .exportDXF()
        .replace('AcDbPolyline\n', 'AcDbPolyline\n43\n2.5\n')
        .replace('AcDbEntity\n', 'AcDbEntity\n62\n1\n370\n35\n');
    for (const copy of [true, false]) {
        ui.openDXF(base);
        ui.tool('Offset');
        ui.element('offset-side').value = 'inside';
        ui.element('copy').checked = copy;
        ui.points([[10, 0]]);
        const records = readDxfDocument(ui.exportDXF()).entities;
        assert.equal(records.length, copy ? 2 : 1);
        assert.deepEqual(
            [43, 62, 370].map((code) => Number(tagValue(records.at(-1).tags, code))),
            [2.5, 1, 35],
        );
    }
    ui.openDXF(base.replace('43\n2.5\n', '').replace('10\n0\n20\n0\n42\n0\n', '10\n0\n20\n0\n40\n1\n41\n2\n42\n0\n'));
    ui.tool('Offset');
    ui.element('copy').checked = false;
    const before = ui.document();
    ui.points([[10, 0]]);
    assert.match(ui.element('status').textContent, /Variable polyline/);
    assert.deepEqual(ui.document(), before);
    for (const kind of ['line', 'arc']) {
        ui.load([
            {
                ...line([0, 0], [30, 0]),
                kind,
                vertices: [
                    [0, 0, kind === 'line' ? 0 : 1],
                    [30, 0, 0],
                ],
            },
        ]);
        ui.tool('Offset');
        ui.element('offset-side').value = 'left';
        ui.points([[15, kind === 'line' ? 0 : -15]]);
        assert.equal(ui.document().entities.length, 2);
        assert.equal(ui.document().entities[1].kind, kind);
    }
});

test('ellipse intersection snap stays within geometric tolerance at high zoom', async () => {
    const { createSnapIndex, snapAt } = await import(port + 'snapping/snap-index.js');
    const index = createSnapIndex(
        [0, 800].map((x) => ({ kind: 'ellipse', layer: '0', center: [x, 0], major: [1000, 0], ratio: 0.5 })),
    );
    const exact = [400, 500 * Math.sqrt(1 - 0.4 ** 2)];
    for (const tolerance of [1, 0.1, 0.01]) {
        const { point } = snapAt(index, exact, tolerance, new Set(['Intersections']), [], 0);
        assert.ok(Math.hypot(point[0] - exact[0], point[1] - exact[1]) < 1e-5);
    }
});

test('circle intersections retain distinct points for small radial gaps', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    for (const delta of [-5e-7, 0, 5e-7]) {
        assert.equal(G.circle_line_intersections([0, 0], 10, [10 + delta, -1], [10 + delta, 1]).length, 1);
        assert.equal(G.circle_circle_intersections([0, 0], 10, [20 + delta, 0], 10).length, delta < 0 ? 2 : 1);
        assert.equal(G.circle_circle_intersections([0, 0], 10, [5 + delta, 0], 5).length, delta > 0 ? 2 : 1);
    }
    const hits = G.circle_circle_intersections([0, 0], 1000, [0.0010005, 0], 999.999);
    assert.equal(hits.length, 2);
    for (const hit of hits) assert.ok(Math.abs(Math.hypot(...hit) - 1000) < 1e-7);
    assert.equal(G.circle_circle_intersections([0, 0], 10, [20 - 2e-6, 0], 10).length, 2);
    assert.equal(G.circle_circle_intersections([0, 0], 10, [20 + 2e-6, 0], 10).length, 0);
    assert.equal(G.circle_circle_intersections([0, 0], 10, [5 - 2e-6, 0], 5).length, 0);
    assert.equal(G.circle_circle_intersections([0, 0], 10, [5 + 2e-6, 0], 5).length, 2);
    assert.deepEqual(G.circle_circle_intersections([0, 0], 10, [0, 0], 10), []);
});

test('connected contours consume a one-shot seed iterator only once', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const contours = [0, 1, 2, 8].map(
        (x) =>
            new G.Contour(
                [
                    [x, 0, 0],
                    [x + 1, 0, 0],
                ],
                false,
            ),
    );
    assert.deepEqual(G.connected_indices(contours, [1].values()), [0, 1, 2]);
    assert.deepEqual(G.connected_indices(contours, new Set([3])), [3]);
});

test('large drawings compute extents without spreading coordinates into function arguments', async () => {
    const { pointBounds, mergeBounds } = await import(port + 'geometry/bounds.js');
    const points = Array.from({ length: 200000 }, (_, i) => [i, -i]);
    assert.deepEqual(pointBounds(points), [0, -199999, 199999, -0]);
    assert.deepEqual(
        mergeBounds(points, ([x, y]) => [x - 1, y - 2, x + 1, y + 2]),
        [-1, -200001, 200000, 2],
    );
    assert.deepEqual(pointBounds([]), [Infinity, Infinity, -Infinity, -Infinity]);
});
