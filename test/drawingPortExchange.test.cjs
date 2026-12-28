const { test } = require('node:test');
const {
    assert,
    path,
    line,
    square,
    linePoints,
    dxfStyle,
    openPolyline,
    styleDxf,
    openTwoSheetFixture,
    attachCanvasPicker,
    variableWidthDxf,
    dxfTag,
    findElement,
    savedEntities,
    parsedEntities,
    openStyled,
    setDisplayUnit,
    precisionCases,
    assertEntityStyle,
    assertEntityUnstyled,
    assertUniqueHandles,
    dxfStartsWith,
    assertNumbersClose,
    browserPort,
    promisify,
    execFile,
} = require('./drawingPort.helpers.cjs');

test('sheet edits preserve active geometry, titles, numbering and JSON/DXF exchange', async () => {
    const ui = await browserPort();
    ui.load([line([10, 20], [80, 20])]);
    const { sheets, openJSON, getEditableFile, isDirty } = ui.editor;
    sheets.apply({ type: 'change', id: 'legacy', format: 'a4-vertical', form: 'first', enabled: true });
    assert.equal(isDirty(), true);
    const first = sheets.inspect().active;
    const values = {
        DRAWING_NAME: '\u0412\u0430\u043b\nA',
        DRAWING_NUMBER: '123',
        SCALE: '1:2',
        MATERIAL: 'Steel',
        MASS: '0',
        DEVELOPED_DATE: '27.12.2026',
        DEVELOPED_BY: 'Smith',
    };
    ui.tool('Line');
    ui.points([
        [20, 30],
        [30, 40],
    ]);
    const beforeTitle = ui.editor.getViewState();
    sheets.apply({ type: 'title', values });
    assert.deepEqual(ui.editor.getViewState(), beforeTitle);
    ui.click('undo');
    assert.equal(ui.document().entities.length, 1);
    assert.equal(sheets.inspect().sheets[0].title.DRAWING_NUMBER, '123');
    sheets.apply({ type: 'add', format: 'a3-horizontal' });
    const second = sheets.inspect().active;
    assert.equal(ui.document().entities.length, 0);
    ui.tool('Line');
    ui.points([
        [20, 30],
        [30, 40],
    ]);
    sheets.apply({ type: 'activate', id: first });
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [10, 20],
        [80, 20],
    ]);
    const file = getEditableFile();
    ui.load();
    openJSON(file);
    assert.equal(sheets.inspect().sheets[1].title.DRAWING_NUMBER, '123');
    sheets.apply({ type: 'change', id: first, format: 'a1-horizontal', form: 'next', enabled: true });
    const state = sheets.inspect();
    assert.equal(state.sheets[0].form, 'first');
    for (const [k, v] of Object.entries(values)) assert.equal(state.sheets[0].title[k], v);
    sheets.apply({ type: 'activate', id: second });
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [20, 30],
        [30, 40],
    ]);
    assert.equal(sheets.inspect().sheets[1].form, 'next');
    const before = ui.exportDXF();
    const clean = sheets.exportGeometry();
    assert.doesNotMatch(clean, /MINICAD_SHEETS|MC_SHEET_|OSN_NADPIS|MINICAD_FRAME\n1000/);
    assert.match(clean, /LINE/);
    assert.equal(ui.exportDXF(), before);
    assert.throws(() => sheets.apply({ type: 'title', values: { SCALE: '1:0' } }));
    assert.throws(() => sheets.apply({ type: 'title', values: { CHECKED_DATE: '31.02.2026' } }));
    assert.equal(ui.exportDXF(), before);
    sheets.apply({ type: 'remove', id: second });
    assert.equal(sheets.inspect().active, first);
    assert.throws(() => sheets.apply({ type: 'remove', id: first }));
    sheets.apply({ type: 'change', id: first, format: 'a1-horizontal', form: 'first', enabled: false });
    assert.equal(sheets.inspect().sheets[0].enabled, false);
    assert.equal(ui.document().entities.length, 1);
});
test(
    'surface, datum and GDT symbols parse and rebuild in native MiniCAD',
    { skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON },
    async (t) => {
        const fs = require('node:fs/promises');
        const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'cad-symbols-'));
        t.after(() => fs.rm(dir, { recursive: true, force: true }));
        const ui = await browserPort();
        ui.load();
        ui.tool('Surface Finish');
        ui.points([[10, 20]]);
        ui.tool('Datum');
        ui.points([[30, 40]]);
        ui.tool('Geometric Tolerance');
        ui.points([[50, 60]]);
        const file = path.join(dir, 'symbols.dxf');
        await fs.writeFile(file, ui.exportDXF());
        const { stdout } = await promisify(execFile)(
            process.env.CADCAM_MINICAD_PYTHON,
            [
                '-B',
                '-c',
                [
                    'import json,sys,ezdxf',
                    'from app.dxf.annotations.symbols import symbol_parameters, write_symbol',
                    'doc=ezdxf.readfile(sys.argv[1])',
                    'audit=doc.audit()',
                    'assert not audit.errors, audit.errors',
                    'found=[]',
                    'for e in doc.modelspace().query("INSERT"):',
                    ' if not e.has_xdata("MINICAD_ANNOTATION"): continue',
                    ' try: kind,p=symbol_parameters(e)',
                    ' except ValueError: continue',
                    ' found.append([kind,p])',
                    'surface=next(p for kind,p in found if kind=="surface")',
                    'surface["value"]="6.3"',
                    'for kind,p in found:',
                    ' e=next(e for e in doc.modelspace().query("INSERT") if e.has_xdata("MINICAD_ANNOTATION") and symbol_parameters(e)[0]==kind)',
                    ' write_symbol(doc, kind, p, entity=e, attrs={"layer": e.dxf.layer, "color": 256})',
                    'doc.saveas(sys.argv[1])',
                    'print(json.dumps(found, ensure_ascii=False))',
                ].join('\n'),
                file,
            ],
            { cwd: process.env.CADCAM_MINICAD_SOURCE },
        );
        const found = JSON.parse(stdout.trim().split('\n').at(-1));
        assert.deepEqual(found.map(([kind]) => kind).sort(), ['datum', 'gdt', 'surface']);
        assert.equal(found.find(([kind]) => kind === 'surface')[1].parameter, 'Ra');
        ui.openDXF(await fs.readFile(file, 'utf8'));
        const symbols = ui.document().entities.filter((entity) => entity.kind === 'symbol');
        assert.equal(symbols.length, 3);
        assert.equal(symbols.find((entity) => entity.family === 'surface').value, '6.3');
        assert.equal(symbols.find((entity) => entity.family === 'datum').datum, 'A');
        assert.equal(symbols.find((entity) => entity.family === 'gdt').gdt_type, 'Perpendicularity');
    },
);

test(
    'all seven frame templates round-trip through native MiniCAD',
    { skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON },
    async (t) => {
        const fs = require('node:fs/promises');
        const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'cad-sheets-'));
        t.after(() => fs.rm(dir, { recursive: true, force: true }));
        const ui = await browserPort();
        ui.load([line([1, 2], [3, 4])]);
        const { sheets } = ui.editor;
        sheets.apply({ type: 'change', id: 'legacy', format: 'a4-vertical', form: 'first', enabled: true });
        sheets.apply({ type: 'title', values: { DRAWING_NAME: '\u0412\u0430\u043b\nA', DRAWING_NUMBER: '123' } });
        for (const format of [
            'a4-vertical',
            'a3-horizontal',
            'a3-vertical',
            'a2-horizontal',
            'a1-horizontal',
            'a3-horizontal',
        ])
            sheets.apply({ type: 'add', format });
        sheets.apply({
            type: 'change',
            id: sheets.inspect().active,
            format: 'a3-horizontal',
            form: 'first',
            enabled: true,
        });
        const file = path.join(dir, 'sheets.dxf');
        await fs.writeFile(file, ui.exportDXF());
        await promisify(execFile)(
            process.env.CADCAM_MINICAD_PYTHON,
            [
                '-B',
                '-c',
                [
                    'import sys,ezdxf',
                    'from app.dxf.document.sheets import *',
                    'doc=ezdxf.readfile(sys.argv[1])',
                    'audit=doc.audit()',
                    'assert not audit.errors, audit.errors',
                    'entries=sheet_entries(doc)',
                    'assert len(entries)==7',
                    'for i,e in enumerate(entries):',
                    ' t,=find_title_blocks(doc,sheet_layout(doc,e))',
                    ' assert t.values()["SHEET_COUNT"]=="7" and t.values()["SHEET_NUMBER"]==str(i+1)',
                    ' assert t.values()["DRAWING_NUMBER"]=="123"',
                    'activate_sheet(doc,entries[0]["id"])',
                    't,=find_title_blocks(doc)',
                    'assert t.values()["DRAWING_NAME"]=="\\u0412\\u0430\\u043b\\nA"',
                    't.set_values({"MATERIAL":"Steel"})',
                    'doc.saveas(sys.argv[1])',
                ].join('\n'),
                file,
            ],
            { cwd: process.env.CADCAM_MINICAD_SOURCE },
        );
        ui.openDXF(await fs.readFile(file, 'utf8'));
        assert.equal(sheets.inspect().sheets[0].title.MATERIAL, 'Steel');
        assert.deepEqual(linePoints(ui.document().entities[0]), [
            [1, 2],
            [3, 4],
        ]);
    },
);

test(
    'direct MiniCAD R12 frame templates retain editable ATTRIBs without replacing user geometry',
    { skip: !process.env.CADCAM_MINICAD_SOURCE },
    async () => {
        const fs = require('node:fs/promises');
        const bytes = await fs.readFile(
            path.join(process.env.CADCAM_MINICAD_SOURCE, 'app/resources/frames/a4-vertical.dxf'),
        );
        const ui = await browserPort();
        ui.openDXF(new TextDecoder('windows-1251').decode(bytes));
        const { sheets } = ui.editor;
        assert.ok(sheets.inspect().sheets[0].custom);
        const count = ui.document().entities.length;
        sheets.apply({ type: 'title', values: { DRAWING_NAME: 'Shaft\nDetail', DRAWING_NUMBER: 'MC-123' } });
        assert.equal(sheets.inspect().sheets[0].title.DRAWING_NAME, 'Shaft\nDetail');
        assert.equal(ui.document().entities.length, count);
        assert.doesNotMatch(ui.exportDXF(), /MINICAD_FRAME/);
    },
);

test('transform copies keep source DXF attributes and fresh handles', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const cases = [
        {
            mode: 'Move',
            points: [
                [0, 0],
                [4, 5],
            ],
        },
        {
            mode: 'Rotate',
            points: [
                [0, 0],
                [1, 0],
                [0, 1],
            ],
        },
        {
            mode: 'Scale',
            points: [
                [0, 0],
                [1, 0],
                [3, 0],
            ],
        },
        {
            mode: 'Mirror',
            points: [
                [0, 0],
                [0, 5],
            ],
        },
    ];
    for (const item of cases) {
        openStyled(ui, [square(0, 10)]);
        ui.click('select');
        ui.click('all');
        ui.tool(item.mode);
        ui.element('copy').checked = true;
        ui.points(item.points);
        assert.equal(ui.document().entities.length, 2, item.mode);
        const records = await savedEntities(ui);
        assert.equal(records.length, 2, item.mode);
        for (const [index, record] of records.entries())
            assertEntityStyle(record, dxfStyle(), `${item.mode} copy ${index}`);
        assertUniqueHandles(records);
    }
});

test('in-place move keeps thickness and XDATA', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const styled = openStyled(ui, [line([0, 0], [10, 0])]);
    const source = (await parsedEntities(styled))[0];
    ui.click('select');
    ui.click('all');
    ui.tool('Move');
    ui.element('copy').checked = false;
    ui.points([
        [0, 0],
        [5, 5],
    ]);
    const [record] = await savedEntities(ui);
    assertEntityStyle(record, dxfStyle(), 'moved line');
    assert.equal(dxfTag(record.tags, 5), dxfTag(source.tags, 5));
});

test('copy/paste and cut/paste keep source DXF attributes', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const canvas = ui.element('canvas');
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
    canvas.setPointerCapture = () => {};
    const pick = (point) => {
        const [clientX, clientY] = ui.editor.worldToScreen(point);
        canvas.events.pointerdown({ button: 0, clientX, clientY, preventDefault() {} });
    };
    try {
        for (const cut of [false, true]) {
            openStyled(ui, [square(0, 10)]);
            ui.click('select');
            ui.click('all');
            if (cut) ui.click('cutSel');
            else ui.click('copySel');
            pick([0, 0]);
            ui.key('v', { ctrlKey: true, code: 'KeyV' });
            pick([20, 20]);
            const records = await savedEntities(ui);
            assert.equal(records.length, cut ? 1 : 2, cut ? 'cut/paste' : 'copy/paste');
            for (const [index, record] of records.entries())
                assertEntityStyle(record, dxfStyle(), `${cut ? 'cut/paste' : 'copy/paste'} ${index}`);
            assertUniqueHandles(records);
        }
    } finally {
        delete canvas.getBoundingClientRect;
        delete canvas.setPointerCapture;
    }
});

test('fillet and chamfer keep each line and take connector attributes from the first pick', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const first = dxfStyle({ color: 1, lineweight: 35, xdataValue: 'first' });
    const second = dxfStyle({ color: 5, lineweight: 50, xdataValue: 'second' });
    for (const command of ['Fillet', 'Chamfer']) {
        openStyled(ui, [line([0, 0], [30, 0]), line([30, 0], [30, 30])], (index) => (index === 0 ? first : second));
        ui.tool(command);
        ui.element('value').value = '3';
        ui.points([
            [5, 0],
            [30, 25],
        ]);
        const records = await savedEntities(ui);
        assert.equal(records.length, 3, command);
        assert.equal(records[0].type, 'LINE', command);
        assert.equal(records[1].type, 'LINE', command);
        assert.equal(records[2].type, command === 'Fillet' ? 'ARC' : 'LINE', command);
        assertEntityStyle(records[0], first, `${command} first line`);
        assertEntityStyle(records[1], second, `${command} second line`);
        assertEntityStyle(records[2], first, `${command} connector`);
        assertUniqueHandles(records);

        openStyled(ui, [openPolyline([0, 0], [30, 0]), openPolyline([30, 0], [30, 30])], (index) =>
            index === 0 ? first : second,
        );
        ui.tool(command);
        ui.element('value').value = '3';
        ui.points([
            [5, 0],
            [30, 25],
        ]);
        const polylineRecords = await savedEntities(ui);
        assert.equal(polylineRecords.length, 3, `${command} polyline`);
        assert.equal(polylineRecords[0].type, 'LWPOLYLINE', `${command} first polyline`);
        assert.equal(polylineRecords[1].type, 'LWPOLYLINE', `${command} second polyline`);
        assertEntityStyle(polylineRecords[0], first, `${command} first polyline`);
        assertEntityStyle(polylineRecords[1], second, `${command} second polyline`);
        assertEntityStyle(polylineRecords[2], first, `${command} polyline connector`);
    }
});

test('join keeps compatible attributes and rejects conflicting DXF graphics', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    openStyled(ui, [line([0, 0], [10, 0]), line([10, 0], [10, 20])]);
    ui.click('select');
    ui.click('all');
    ui.tool('Join');
    let records = await savedEntities(ui);
    assert.equal(records.length, 1);
    assertEntityStyle(records[0], dxfStyle({ width: 0 }), 'joined line result');

    openStyled(ui, [openPolyline([0, 0], [10, 0]), openPolyline([10, 0], [10, 20])]);
    ui.click('select');
    ui.click('all');
    ui.tool('Join');
    records = await savedEntities(ui);
    assert.equal(records.length, 1);
    assertEntityStyle(records[0], dxfStyle(), 'joined polyline result');

    for (const conflict of [
        {
            entities: [line([0, 0], [10, 0]), line([10, 0], [10, 20])],
            styleFor: (index) => dxfStyle({ color: index === 0 ? 1 : 5 }),
            differs: (source) =>
                assert.deepEqual(
                    source.map((item) => dxfTag(item.tags, 62)),
                    ['1', '5'],
                ),
        },
        {
            entities: [openPolyline([0, 0], [10, 0]), openPolyline([10, 0], [10, 20])],
            styleFor: (index) => dxfStyle({ width: index === 0 ? 2.5 : 4 }),
            differs: (source) =>
                assert.deepEqual(
                    source.map((item) => dxfTag(item.tags, 43)),
                    ['2.5', '4'],
                ),
        },
    ]) {
        openStyled(ui, conflict.entities, conflict.styleFor);
        conflict.differs(await parsedEntities(ui.exportDXF()));
        ui.click('select');
        ui.click('all');
        const before = ui.document();
        const beforeDxf = ui.exportDXF();
        const history = ui.editor.getViewState().history;
        ui.tool('Join');
        assert.match(ui.element('status').textContent, /different graphic properties/);
        assert.deepEqual(ui.document(), before);
        assert.equal(ui.exportDXF(), beforeDxf);
        assert.deepEqual(ui.editor.getViewState().history, history);
    }
});

test('trim and trim segment keep attributes on every resulting part', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const first = dxfStyle({ color: 1, lineweight: 35, xdataValue: 'first' });
    const second = dxfStyle({ color: 5, lineweight: 50, xdataValue: 'second' });
    openStyled(ui, [line([0, 0], [20, 0]), line([10, -10], [10, 10])], (index) => (index === 0 ? first : second));
    ui.tool('Trim');
    ui.element('trim-both').checked = true;
    ui.points([
        [2, 0],
        [10, 7],
    ]);
    let records = await savedEntities(ui);
    assert.equal(records.length, 2);
    assertEntityStyle(records[0], first, 'trim first part');
    assertEntityStyle(records[1], second, 'trim second part');

    openStyled(ui, [openPolyline([0, 0], [30, 0]), line([10, -10], [10, 10]), line([20, -10], [20, 10])]);
    ui.tool('Trim segment');
    ui.points([[15, 0]]);
    records = await savedEntities(ui);
    assert.equal(records.length, 4);
    for (const [index, record] of records.entries())
        assertEntityStyle(record, dxfStyle(), `trim segment result ${index}`);
    assert.equal(records[2].type, 'LWPOLYLINE');
    assert.equal(records[3].type, 'LWPOLYLINE');
});

test('break element keeps attributes and width on all three parts', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    openStyled(ui, [openPolyline([0, 0], [30, 0])]);
    ui.tool('Break element');
    ui.points([[10, 0]]);
    ui.points([[20, 0]]);
    const records = await savedEntities(ui);
    assert.equal(records.length, 3);
    for (const [index, record] of records.entries()) {
        assert.equal(record.type, 'LWPOLYLINE');
        assertEntityStyle(record, dxfStyle(), `broken part ${index}`);
    }
    assertUniqueHandles(records);
});

test('rectangular and circular arrays keep source attributes', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    for (const mode of ['Rectangular Array', 'Circular Array']) {
        openStyled(ui, [openPolyline([10, 0], [20, 0])]);
        ui.click('select');
        ui.click('all');
        ui.tool(mode);
        if (mode === 'Rectangular Array') {
            ui.element('count').value = '1';
            ui.element('rows').value = '2';
            ui.click('apply');
        } else {
            ui.element('count').value = '3';
            ui.element('sweep').value = '180';
            ui.points([[0, 0]]);
            ui.click('apply');
        }
        const records = await savedEntities(ui);
        assert.equal(records.length, mode === 'Rectangular Array' ? 2 : 3, mode);
        for (const [index, record] of records.entries()) assertEntityStyle(record, dxfStyle(), `${mode} ${index}`);
        assertUniqueHandles(records);
    }
});

test('new geometry does not inherit source DXF attributes', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    openStyled(ui, [line([0, 0], [10, 0])]);
    ui.tool('Line');
    ui.points([
        [0, 20],
        [10, 20],
    ]);
    const records = await savedEntities(ui);
    assert.equal(records.length, 2);
    assertEntityStyle(records[0], dxfStyle(), 'imported line');
    assertEntityUnstyled(records[1], 'new line');
});

test('variable polyline widths are rejected before geometry changes', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const cases = [
        {
            setup: () => {
                ui.load([openPolyline([0, 0], [30, 0])]);
                const styled = styleDxf(ui.exportDXF());
                ui.openDXF(variableWidthDxf(styled));
                ui.click('select');
                ui.click('all');
                ui.tool('Move');
                ui.element('copy').checked = true;
                return () =>
                    ui.points([
                        [0, 0],
                        [5, 0],
                    ]);
            },
        },
        {
            setup: () => {
                ui.load([openPolyline([0, 0], [30, 0]), line([10, -10], [10, 10]), line([20, -10], [20, 10])]);
                const styled = styleDxf(ui.exportDXF());
                ui.openDXF(variableWidthDxf(styled));
                ui.tool('Trim segment');
                return () => ui.points([[15, 0]]);
            },
        },
    ];
    for (const item of cases) {
        const run = item.setup();
        const before = ui.document();
        const beforeDxf = ui.exportDXF();
        const history = ui.editor.getViewState().history;
        run();
        assert.match(ui.element('status').textContent, /Variable polyline widths/);
        assert.deepEqual(ui.document(), before);
        assert.equal(ui.exportDXF(), beforeDxf);
        assert.deepEqual(ui.editor.getViewState().history, history);
    }
});

test('geometry property Apply without changes neither rounds geometry nor dirties the drawing', async () => {
    const ui = await browserPort();
    const cases = await precisionCases();
    try {
        for (const unit of ['mm', 'in']) {
            setDisplayUnit(ui, unit);
            for (const item of cases) {
                ui.load(item.create());
                ui.editor.markSaved();
                ui.click('select');
                ui.click('all');
                assert.equal(ui.element('mode').textContent, item.title, `${item.name} in ${unit}`);
                const before = ui.document();
                const beforeDxf = ui.exportDXF();
                const beforeHistory = ui.editor.getViewState().history;
                findElement(ui.element('selection-properties'), 'selection-apply')?.click();
                assert.deepEqual(ui.document(), before, `${item.name} in ${unit}: geometry changed`);
                assert.equal(ui.exportDXF(), beforeDxf, `${item.name} in ${unit}: DXF changed`);
                assert.deepEqual(
                    ui.editor.getViewState().history,
                    beforeHistory,
                    `${item.name} in ${unit}: history changed`,
                );
                assert.equal(ui.editor.isDirty(), false, `${item.name} in ${unit}: dirty`);
            }
        }
    } finally {
        setDisplayUnit(ui, 'mm');
    }
});

test('geometry property Apply writes only changed fields with full precision', async () => {
    const ui = await browserPort();
    const cases = await precisionCases();
    try {
        for (const unit of ['mm', 'in']) {
            setDisplayUnit(ui, unit);
            for (const item of cases) {
                ui.load(item.create());
                ui.editor.markSaved();
                ui.click('select');
                ui.click('all');
                assert.equal(ui.element('mode').textContent, item.title, `${item.name} in ${unit}`);
                const host = ui.element('selection-properties');
                const input = findElement(host, 'selection-property-' + item.field);
                assert.ok(input, `${item.name}: ${item.field} field`);
                const beforeEntity = ui.document().entities[0];
                const before = item.preserved(beforeEntity);
                const beforeHistory = ui.editor.getViewState().history;
                input.value = String(Number(input.value) + 1);
                findElement(host, 'selection-apply')?.click();
                assert.match(ui.element('status').textContent, /Geometry updated/, `${item.name} in ${unit}`);
                assert.equal(
                    ui.editor.getViewState().history.undo.length,
                    beforeHistory.undo.length + 1,
                    `${item.name} in ${unit}: undo step`,
                );
                assert.equal(ui.editor.isDirty(), true, `${item.name} in ${unit}: dirty`);
                assertNumbersClose(
                    item.preserved(ui.document().entities[0]),
                    before,
                    `${item.name} in ${unit}: preserved fields`,
                );
            }
        }
    } finally {
        setDisplayUnit(ui, 'mm');
    }
});

test('cross-sheet clipboard keeps captured DXF attributes', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const picker = attachCanvasPicker(ui);
    const green = dxfStyle({ color: 3, lineweight: 35, thickness: 2.5, xdataValue: 'sheet 1 green' });
    const red = dxfStyle({ color: 1, lineweight: 50, thickness: 1.25, xdataValue: 'sheet 2 red' });
    try {
        for (const cut of [false, true]) {
            const { second } = openTwoSheetFixture(
                ui,
                [line([0, 0], [10, 0])],
                [
                    [
                        [0, 20],
                        [10, 20],
                    ],
                ],
                green,
                red,
            );
            ui.click('select');
            ui.click('all');
            ui.click(cut ? 'cutSel' : 'copySel');
            picker.pick([0, 0]);
            assert.equal(
                ui.document().entities.length,
                cut ? 0 : 1,
                cut ? 'cut source remains' : 'copy source disappeared',
            );
            ui.editor.sheets.apply({ type: 'activate', id: second });
            ui.click('pasteSel');
            picker.pick([20, 30]);
            const records = await savedEntities(ui);
            const lines = records.filter((record) => record.type === 'LINE');
            assert.equal(lines.length, 2, cut ? 'cut/paste line count' : 'copy/paste line count');
            const selected = ui.selection();
            const pasted = ui.document().entities.find((entity) => selected.includes(entity.id));
            assert.ok(pasted, 'pasted line is selected');
            const pastedRecord = lines.find((record) => dxfStartsWith(record, pasted));
            assert.ok(pastedRecord, 'pasted line DXF record');
            assertEntityStyle(pastedRecord, green, cut ? 'cut/paste pasted line' : 'copy/paste pasted line');
            const redRecord = lines.find((record) => record !== pastedRecord);
            assert.ok(redRecord, 'target sheet line');
            assertEntityStyle(redRecord, red, 'target sheet red line');
            assertUniqueHandles(records);
        }
    } finally {
        picker.cleanup();
    }
});

test('cross-sheet paste keeps the source polyline width', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const picker = attachCanvasPicker(ui);
    const green = dxfStyle({ color: 3, lineweight: 35, thickness: 2.5, xdataValue: 'sheet 1 polyline' });
    const red = dxfStyle({ color: 1, lineweight: 50, thickness: 1.25, xdataValue: 'sheet 2 red' });
    try {
        const { second } = openTwoSheetFixture(
            ui,
            [openPolyline([0, 0], [10, 0])],
            [
                [
                    [0, 20],
                    [10, 20],
                ],
            ],
            green,
            red,
        );
        ui.click('select');
        ui.click('all');
        ui.click('copySel');
        picker.pick([0, 0]);
        ui.editor.sheets.apply({ type: 'activate', id: second });
        ui.click('pasteSel');
        picker.pick([20, 30]);
        const records = await savedEntities(ui);
        const polylines = records.filter((record) => record.type === 'LWPOLYLINE');
        assert.equal(polylines.length, 1);
        assertEntityStyle(polylines[0], green, 'pasted polyline');
    } finally {
        picker.cleanup();
    }
});

test('clipboard keeps attributes after deleting the source on another sheet', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const picker = attachCanvasPicker(ui);
    const green = dxfStyle({ color: 3, lineweight: 35, thickness: 2.5, xdataValue: 'deleted source' });
    const red = dxfStyle({ color: 1, lineweight: 50, thickness: 1.25, xdataValue: 'sheet 2 red' });
    try {
        const { second } = openTwoSheetFixture(
            ui,
            [line([0, 0], [10, 0])],
            [
                [
                    [0, 20],
                    [10, 20],
                ],
            ],
            green,
            red,
        );
        ui.click('select');
        ui.click('all');
        ui.click('copySel');
        picker.pick([0, 0]);
        ui.tool('Delete');
        assert.equal(ui.document().entities.length, 0, 'source deleted');
        ui.editor.sheets.apply({ type: 'activate', id: second });
        ui.click('pasteSel');
        picker.pick([20, 30]);
        const records = await savedEntities(ui);
        const lines = records.filter((record) => record.type === 'LINE');
        assert.equal(lines.length, 2);
        const selected = ui.selection();
        const pasted = ui.document().entities.find((entity) => selected.includes(entity.id));
        assert.ok(pasted, 'pasted line is selected');
        const pastedRecord = lines.find((record) => dxfStartsWith(record, pasted));
        assert.ok(pastedRecord, 'pasted line DXF record');
        assertEntityStyle(pastedRecord, green, 'pasted after source deletion');
    } finally {
        picker.cleanup();
    }
});

test('a fresh object without a DXF source does not inherit another sheet attributes', async () => {
    const ui = await browserPort();
    setDisplayUnit(ui, 'mm');
    const picker = attachCanvasPicker(ui);
    const green = dxfStyle({ color: 3, xdataValue: 'sheet 1 green' });
    const red = dxfStyle({ color: 1, lineweight: 50, thickness: 1.25, xdataValue: 'sheet 2 red' });
    try {
        const { second } = openTwoSheetFixture(
            ui,
            [line([0, 0], [10, 0])],
            [
                [
                    [0, 20],
                    [10, 20],
                ],
                [
                    [0, 30],
                    [10, 30],
                ],
            ],
            green,
            red,
        );
        ui.tool('Line');
        ui.points([
            [0, 40],
            [10, 40],
        ]);
        const selectedFresh = ui.selection();
        assert.equal(selectedFresh.length, 1, 'new line is selected');
        const freshId = selectedFresh[0];
        const fresh = ui.document().entities.find((entity) => entity.id === freshId);
        assert.ok(fresh, 'new line exists');
        assert.equal(fresh.attributeSourceId, undefined);
        assert.equal(fresh.attributeSnapshot, undefined);
        ui.click('copySel');
        picker.pick([0, 40]);
        ui.editor.sheets.apply({ type: 'activate', id: second });
        assert.equal(ui.document().entities.length, 2);
        assert.ok(
            ui.document().entities.some((entity) => entity.id === freshId),
            'target sheet has the same entity id as the source-free object',
        );
        ui.click('pasteSel');
        picker.pick([20, 50]);
        const records = await savedEntities(ui);
        const lines = records.filter((record) => record.type === 'LINE');
        assert.equal(lines.length, 3);
        const selected = ui.selection();
        const pasted = ui.document().entities.find((entity) => selected.includes(entity.id));
        assert.ok(pasted, 'pasted fresh line is selected');
        const pastedRecord = lines.find((record) => dxfStartsWith(record, pasted));
        assert.ok(pastedRecord, 'pasted fresh line DXF record');
        assertEntityUnstyled(pastedRecord, 'pasted source-free line');
    } finally {
        picker.cleanup();
    }
});
