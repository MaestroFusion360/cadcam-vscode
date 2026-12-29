const assert = require('node:assert/strict');
const { test } = require('node:test');
const { browserPort } = require('./drawingPort.helpers.cjs');
const port = '../resources/recipe-editor/drawing-editor/';
function dxf(rows, tables = []) {
    return (
        [
            [0, 'SECTION'],
            [2, 'HEADER'],
            [9, '$ACADVER'],
            [1, 'AC1018'],
            [0, 'ENDSEC'],
            [0, 'SECTION'],
            [2, 'TABLES'],
            ...tables,
            [0, 'ENDSEC'],
            [0, 'SECTION'],
            [2, 'ENTITIES'],
            ...rows.flat(),
            [0, 'ENDSEC'],
            [0, 'EOF'],
        ]
            .flat()
            .join('\n') + '\n'
    );
}
function textRow(attachment) {
    return [
        [0, 'MTEXT'],
        [5, String(100 + attachment)],
        [8, '0'],
        [10, 120],
        [20, 70],
        [30, 0],
        [40, 5],
        [41, 100],
        [71, attachment],
        [11, 0],
        [21, 1],
        [31, 0],
        [1, 'ABC %%d %%p'],
    ];
}

test('moving DXF MTEXT retains direction vector, width and all nine attachment points', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const records = Array.from({ length: 9 }, (_, i) => textRow(i + 1));
    ui.openDXF(dxf(records));
    const entities = ui.document().entities;
    assert.equal(entities.length, 9);
    for (const [i, e] of entities.entries()) {
        assert.equal(e.attachment, i + 1);
        assert.equal(e.width, 100);
        assert.ok(Math.abs(e.angle - Math.PI / 2) < 1e-10);
    }
    ui.click('all');
    ui.tool('Move');
    ui.points([
        [0, 0],
        [10, 20],
    ]);
    const output = readDxfDocument(ui.exportDXF()).entities;
    for (const [i, record] of output.entries()) {
        assert.equal(record.type, 'MTEXT');
        assert.equal(Number(tagValue(record.tags, 10)), 130);
        assert.equal(Number(tagValue(record.tags, 20)), 90);
        assert.equal(Number(tagValue(record.tags, 41)), 100);
        assert.equal(Number(tagValue(record.tags, 71)), i + 1);
        assert.equal(tagValue(record.tags, 11), '0');
        assert.equal(tagValue(record.tags, 21), '1');
        assert.equal(tagValue(record.tags, 1), 'ABC %%d %%p');
    }
    ui.openDXF(ui.exportDXF());
    assert.ok(ui.document().entities.every((e) => Math.abs(e.angle - Math.PI / 2) < 1e-10 && e.width === 100));
});

test('moving centered native TEXT retains TEXT type and both alignment points even through standalone export', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const row = [
        [0, 'TEXT'],
        [5, 'AA'],
        [8, '0'],
        [10, 20],
        [20, 30],
        [30, 0],
        [40, 5],
        [1, 'Centered'],
        [72, 1],
        [11, 100],
        [21, 80],
        [31, 0],
        [73, 2],
        [50, 15],
        [41, 0.8],
    ];
    ui.openDXF(dxf([row]));
    const before = ui.document().entities[0];
    assert.deepEqual(before.p, [100, 80]);
    assert.equal(before.align, 'center');
    assert.equal(before.nativeText.vertical, 2);
    ui.click('all');
    ui.tool('Move');
    ui.points([
        [0, 0],
        [5, 7],
    ]);
    function check() {
        const record = readDxfDocument(ui.exportDXF()).entities[0];
        assert.equal(record.type, 'TEXT');
        assert.equal(Number(tagValue(record.tags, 72)), 1);
        assert.equal(Number(tagValue(record.tags, 73)), 2);
        assert.ok(Math.abs(Number(tagValue(record.tags, 11)) - 105) < 1e-8);
        assert.ok(Math.abs(Number(tagValue(record.tags, 21)) - 87) < 1e-8);
        assert.ok(Math.abs(Number(tagValue(record.tags, 10)) - 25) < 1e-8);
        assert.ok(Math.abs(Number(tagValue(record.tags, 20)) - 37) < 1e-8);
        assert.equal(Number(tagValue(record.tags, 41)), 0.8);
    }
    check();
    ui.load(ui.document().entities);
    check();
    ui.openDXF(ui.exportDXF());
    assert.equal(ui.document().entities[0].align, 'center');
});

test('DXF symbol escapes are displayed as glyphs and full ACI layer colors are decoded', async () => {
    const { createEntityGeometry } = await import(port + 'document/entities.js');
    const { aciColor } = await import(port + 'geometry/aci-colors.js');
    const geometry = createEntityGeometry({ measureLine: (text, height) => text.length * height });
    assert.deepEqual(geometry.textLines({ text: '%%c30 %%D %%p0.2', height: 5 }), ['Ø30 ° ±0.2']);
    const ui = await browserPort();
    const layers = [
        [0, 'TABLE'],
        [2, 'LAYER'],
        [70, 4],
        ...[
            [8, 'Gray'],
            [9, 'Light gray'],
            [42, 'Orange'],
            [255, 'White'],
        ].flatMap(([color, name]) => [
            [0, 'LAYER'],
            [2, name],
            [70, 0],
            [62, color],
            [6, 'CONTINUOUS'],
        ]),
        [0, 'ENDTAB'],
    ];
    ui.openDXF(dxf([], layers));
    for (const [index, name] of [
        [8, 'Gray'],
        [9, 'Light gray'],
        [42, 'Orange'],
        [255, 'White'],
    ])
        assert.equal(ui.document().layers[name].color, aciColor(index));
    assert.equal(aciColor(8), '#808080');
    assert.equal(aciColor(9), '#c0c0c0');
});
