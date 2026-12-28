const { test } = require('node:test');
const {
    assert,
    port,
    line,
    square,
    attachCanvasPicker,
    setDisplayUnit,
    browserPort,
    promisify,
    execFile,
    verifyMacro,
} = require('./drawingPort.helpers.cjs');

test('center lines match MiniCAD and survive DXF', async () => {
    const ui = await browserPort();
    for (const r of [2, 10]) {
        ui.load();
        ui.tool('Circle');
        ui.element('centerlines').checked = true;
        ui.points([
            [0, 0],
            [r, 0],
        ]);
        assert.equal(ui.document().entities.length, 3);
        ui.click('undo');
        assert.equal(ui.document().entities.length, 0);
        ui.click('redo');
        ui.openDXF(ui.exportDXF());
        ui.click('all');
        ui.tool('Center lines');
        assert.equal(ui.document().entities.length, 3);
        if (process.env.CADCAM_MINICAD_PYTHON && process.env.CADCAM_MINICAD_SOURCE)
            await promisify(execFile)(
                process.env.CADCAM_MINICAD_PYTHON,
                [
                    '-B',
                    '-c',
                    [
                        'from app.dxf.annotations.centerlines import *',
                        'import ezdxf,io,sys,base64',
                        'd=ezdxf.read(io.StringIO(base64.b64decode(sys.argv[1]).decode()))',
                        'assert not d.audit().errors',
                        'm=d.modelspace()',
                        'c,=m.query("CIRCLE")',
                        'for l,(a,b) in zip(m.query("LINE"),centerline_segments(c),strict=True):',
                        ' assert is_centerline(l) and l.dxf.start.isclose(a) and l.dxf.end.isclose(b)',
                        ' assert l.dxf.true_color==0xff8000 and l.dxf.linetype==centerline_linetype(a,b)',
                        'add_centerlines(d,c);assert len(m.query("LINE"))==2',
                    ].join('\n'),
                    Buffer.from(ui.exportDXF()).toString('base64'),
                ],
                { cwd: process.env.CADCAM_MINICAD_SOURCE },
            );
    }
});

test('drafting macros retain placement, editable metadata and geometry through transforms and clipboard', async () => {
    const ui = await browserPort();
    const picker = attachCanvasPicker(ui);
    try {
        for (const [mode, points] of [
            [
                'Position',
                [
                    [0, 0],
                    [10, 10],
                    [20, 10],
                ],
            ],
            [
                'View',
                [
                    [0, 0],
                    [0, 10],
                ],
            ],
            [
                'Section',
                [
                    [0, 0],
                    [0, 20],
                    [10, 10],
                ],
            ],
            [
                'Detail',
                [
                    [0, 0],
                    [10, 0],
                    [20, 15],
                ],
            ],
            ['Thread', [[0, 0]]],
        ]) {
            ui.load();
            ui.tool(mode);
            ui.points(points);
            ui.click('all');
            ui.tool('Move');
            ui.points([
                [0, 0],
                [2, 3],
            ]);
            ui.tool('Rotate');
            ui.points([
                [2, 3],
                [3, 3],
                [2, 4],
            ]);
            ui.tool('Scale');
            ui.points([
                [2, 3],
                [3, 3],
                [4, 3],
            ]);
            ui.tool('Mirror');
            ui.element('copy').checked = false;
            ui.points([
                [0, 0],
                [0, 5],
            ]);
            const [shape] = ui.document().entities;
            assert.deepEqual(shape.p, [-2, 3], mode);
            assert.equal(shape.scale, 2);
            ui.click('all');
            ui.click('copySel');
            picker.pick([0, 0]);
            ui.click('pasteSel');
            picker.pick([40, 40]);
            ui.openDXF(ui.exportDXF());
            const items = ui.document().entities;
            assert.equal(items.length, 2, mode);
            for (const item of items) {
                assert.equal(item.parameters.tool, mode.toLowerCase());
                assert.equal(item.scale, 2);
            }
        }
    } finally {
        picker.cleanup();
    }
});
test('thread sizes and catalogue drill validation', async () => {
    const ui = await browserPort();
    for (const view of ['both', 'end', 'longitudinal']) {
        ui.load();
        ui.tool('Thread');
        ui.element('macro-showSizes').checked = true;
        ui.element('macro-representation').value = view;
        ui.element('macro-threadKind').value = 'blind';
        ui.element('macro-depth').value = '10';
        ui.points([[0, 0]]);
        assert.equal(ui.document().entities.length, 0);
        ui.element('macro-depth').value = '25';
        ui.points([[0, 0]]);
        assert.equal(ui.document().entities.length, 1, ui.element('status').textContent);
        const text = ui.exportDXF();
        assert.match(text, /M10x1.5/);
        ui.openDXF(text);
        assert.equal(ui.document().entities[0].parameters.dimensions, true);
    }
});

test('double click edits native macro parameters, cancelled edits and invalid values leave no history', async () => {
    const ui = await browserPort();
    const picker = attachCanvasPicker(ui);
    try {
        for (const [mode, points, hit] of [
            [
                'Position',
                [
                    [0, 0],
                    [10, 10],
                    [25, 10],
                ],
                [5, 5],
            ],
            [
                'Detail',
                [
                    [0, 0],
                    [10, 0],
                    [20, 10],
                ],
                [-10, 0],
            ],
            [
                'View',
                [
                    [0, 0],
                    [-10, 0],
                ],
                [5, 0],
            ],
            [
                'Section',
                [
                    [0, 0],
                    [0, 20],
                    [-5, 10],
                ],
                [0, -5],
            ],
            ['Thread', [[0, 0]], [5, 5]],
        ]) {
            ui.load();
            ui.tool(mode);
            ui.points(points);
            ui.openDXF(ui.exportDXF());
            const edit = () => {
                const [clientX, clientY] = ui.editor.worldToScreen(hit);
                ui.element('canvas').events.dblclick({ clientX, clientY });
                assert.equal(ui.editor.getViewState().tool, mode);
            };
            edit();
            ui.click('command-cancel');
            edit();
            if (mode === 'Section') {
                ui.element('macro-verticesInput').value = '0 0; 0 0';
                ui.click('apply');
                assert.equal(ui.editor.getViewState().tool, mode);
                ui.element('macro-verticesInput').value = '0 0; 0 10; 10 10';
            }
            if (mode === 'Thread') ui.element('macro-threadLength').value = '16';
            else {
                ui.element('macro-mark').value = 'C';
                ui.element('macro-draftColor').value = '#123456';
            }
            ui.click('apply');
            const first = () => ui.document().entities[0].parameters;
            const key = mode === 'Thread' ? 'length' : 'label',
                expected = mode === 'Thread' ? 16 : 'C';
            assert.equal(first()[key], expected, ui.element('status').textContent);
            ui.click('undo');
            assert.notEqual(first()[key], expected);
            ui.click('redo');
            ui.openDXF(ui.exportDXF());
            assert.equal(first()[key], expected);
            if (mode === 'Section') assert.equal(first().section_points.length, 3);
            if (mode !== 'Thread') assert.equal(first().true_color, 0x123456);
            await verifyMacro(ui, mode.toLowerCase());
        }
    } finally {
        picker.cleanup();
    }
});
test('position lengths follow display units', async () => {
    const ui = await browserPort();
    ui.load();
    ui.tool('Position');
    ui.element('macro-shelfSize').value = '25.4';
    setDisplayUnit(ui, 'in');
    assert.equal(Number(ui.element('macro-shelfSize').value), 1);
    setDisplayUnit(ui, 'mm');
    assert.equal(Number(ui.element('macro-shelfSize').value), 25.4);
});

test('drafting preview never commits temporary points and shows the axes under the cursor', async () => {
    const ui = await browserPort();
    ui.load();
    ui.tool('Position');
    const { createPreviewPainter } = await import(port + 'commands/preview.js');
    const session = {
        mode: 'Position',
        points: [
            [0, 0],
            [10, 10],
        ],
    };
    const drawn = [];
    const preview = createPreviewPainter({
        session,
        pointer: { rawMouse: [1, 0] },
        renderer: {
            draw: (shape, selected, ghost) => {
                assert.ok(ghost);
                drawn.push(shape);
            },
        },
        measurements: { mmToModel: (n) => n, factor: () => 1 },
        store: { editable: () => true },
        hit: () => ({
            entity: {
                kind: 'circle',
                vertices: [
                    [-1, 0, 1],
                    [1, 0, 1],
                ],
                closed: true,
            },
        }),
    });
    preview();
    assert.equal(drawn[0].parameters.tool, 'position');
    assert.equal(session.points.length, 2);
    session.mode = 'Center lines';
    preview();
    assert.equal(drawn.filter((e) => e.centerline).length, 2);
    ui.click('command-cancel');
});

test(
    'MiniCAD opens and edits exported dimensions through the Qt document loader',
    { skip: !process.env.CADCAM_MINICAD_PYTHON || !process.env.CADCAM_MINICAD_SOURCE },
    async () => {
        const ui = await browserPort();
        const payload = [];
        for (const [mode, points] of [
            [
                'Horizontal dimension',
                [
                    [0, 0],
                    [80, 0],
                    [40, 10],
                ],
            ],
            [
                'Three-point dimension',
                [
                    [0, 0],
                    [20, 0],
                    [0, 20],
                    [10, 10],
                ],
            ],
            [
                'Radius dimension',
                [
                    [10, 0],
                    [25, 0],
                ],
            ],
            [
                'Diameter dimension',
                [
                    [10, 0],
                    [25, 0],
                ],
            ],
        ]) {
            ui.load();
            if (points.length === 2) {
                ui.tool('Circle');
                ui.points([
                    [0, 0],
                    [10, 0],
                ]);
                ui.load(ui.document().entities);
            }
            ui.tool(mode);
            ui.points(points);
            assert.ok(ui.document().entities.some((e) => e.kind === 'dimension'));
            payload.push(ui.exportDXF());
        }
        const result = require('node:child_process').spawnSync(
            process.env.CADCAM_MINICAD_PYTHON,
            [
                '-B',
                '-c',
                `
from pathlib import Path
from tempfile import TemporaryDirectory
from PyQt6.QtCore import QSettings
from PyQt6.QtWidgets import QApplication
from PyQt6.QtGui import QFontDatabase
from app import settings
tmp=TemporaryDirectory()
path=Path(tmp.name)
QSettings.setDefaultFormat(QSettings.Format.IniFormat)
QSettings.setPath(QSettings.Format.IniFormat,QSettings.Scope.UserScope,str(path))
settings.user_data_dir=lambda:path
settings.open_settings().setValue('decoration/enabled',False)
app=QApplication([])
QFontDatabase.addApplicationFont('C:/Windows/Fonts/segoeui.ttf')
from app.ui.window import CADWindow
from app.ui.dialogs.dimension_text import DimensionTextDialog
from app.ui.operations.dimension_input import DimensionInput
from app.dxf.operations.annotations import add_dimension
w=CADWindow()

import sys,io,json,ezdxf
from app.dxf.annotations.dimensions import update_dimension
w.error=lambda message:print(message,file=sys.stderr)
w.choose_import_units=lambda *args:4
w.confirm_import_repairs=lambda *args:True
for index,text in enumerate(json.load(sys.stdin)):
 f=path/(str(index)+'.dxf')
 f.write_bytes(text.encode())
 assert w.load_file(f)
 dim,=w.doc.modelspace().query('DIMENSION')
 dialog=DimensionTextDialog(w,dim.dxf.handle)
 dialog.before.setText('TEST')
 update_dimension(dim,dialog._collect_options())
 s=io.StringIO();w.doc.write(s);s.seek(0)
 assert not ezdxf.read(s).audit().errors
`,
            ],
            {
                cwd: process.env.CADCAM_MINICAD_SOURCE,
                encoding: 'utf8',
                env: { ...process.env, QT_QPA_PLATFORM: 'offscreen', PYTHONIOENCODING: 'utf-8' },
                input: JSON.stringify(payload),
                timeout: 60000,
            },
        );
        assert.equal(result.status, 0, result.stderr);
    },
);

test('dimension picks edges, uses preselection, and projects a slope on the placement side', async () => {
    const ui = await browserPort();
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const pick = attachCanvasPicker(ui);
    try {
        for (const [point, expected] of [
            [[15, 60], 30],
            [[-15, 20], 40],
        ]) {
            ui.load([line([0, 0], [30, 40])]);
            ui.tool('Dimension');
            pick.pick([15, 20]);
            pick.pick(point);
            assert.equal(dimensionParts(ui.document().entities[1]).measured, expected);
        }
        ui.load([square(0, 80)]);
        ui.tool('Dimension');
        pick.pick([40, 0]);
        pick.pick([40, -12]);
        assert.equal(dimensionParts(ui.document().entities[1]).measured, 80);
        ui.load([line([0, 0], [30, 40])]);
        ui.click('all');
        ui.tool('Dimension');
        ui.element('dimension-projection').value = 'aligned';
        pick.pick([10, 20]);
        assert.equal(dimensionParts(ui.document().entities[1]).measured, 50);
    } finally {
        ui.element('dimension-projection').value = 'auto';
        pick.cleanup();
    }
});
test('dimension dialog commits one chamfer, converts units and rejects invalid annotations', async () => {
    const ui = await browserPort(),
        el = ui.element;
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const submit = () => el('tolerance-form').onsubmit({ preventDefault() {} });
    ui.load([line([0, 0], [2, 2])]);
    ui.tool('Dimension');
    ui.points([[1, 1]]);
    ui.click('tolerance-setup');
    el('dim-x').value = '1';
    el('dim-y').value = '8';
    ui.click('dim-chamfer');
    submit();
    ui.points([
        [10, 0],
        [90, 0],
        [40, 15],
    ]);
    const texts = () =>
        ui
            .document()
            .entities.filter((e) => e.kind === 'dimension')
            .map((e) => dimensionParts(e).text.text);
    assert.deepEqual(texts(), ['2 \u00d745\u00b0', '80']);
    ui.load();
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [25.4, 0],
    ]);
    ui.click('tolerance-setup');
    el('dim-unit').value = 'in';
    el('dim-unit').onchange();
    assert.equal(el('dim-nominal').value, '1');
    submit();
    ui.openDXF(ui.exportDXF());
    assert.deepEqual(texts(), ['1 in']);
    ui.load();
    ui.tool('Three-point dimension');
    ui.points([
        [0, 0],
        [20, 0],
        [0, 20],
    ]);
    ui.click('tolerance-setup');
    el('dim-value').value = '400';
    submit();
    assert.match(el('tolerance-error').textContent, /360/);
    assert.equal(texts().length, 0);
    ui.click('tolerance-cancel');
    ui.load();
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [2, 0],
    ]);
    ui.click('tolerance-setup');
    el('tolerance-format').value = 'limits';
    el('tolerance-lower').value = '-3';
    el('tolerance-upper').value = '0';
    submit();
    assert.match(el('tolerance-error').textContent, /negative/);
    assert.equal(texts().length, 0);
    ui.click('tolerance-cancel');
    ui.load();
    ui.tool('Circle');
    ui.points([
        [0, 0],
        [10, 0],
    ]);
    ui.tool('Diameter dimension');
    ui.click('tolerance-setup');
    el('dim-symbol').value = 'R';
    submit();
    assert.match(el('tolerance-error').textContent, /incompatible/);
    assert.equal(texts().length, 0);
    ui.click('tolerance-cancel');
});
test('linked dimensions follow source geometry across DXF, scale, undo and copy', async () => {
    const ui = await browserPort();
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    ui.load([line([0, 0], [80, 0])]);
    ui.tool('Dimension');
    ui.points([
        [40, 0],
        [40, 20],
    ]);
    const size = () => dimensionParts(ui.document().entities[1]).measured;
    ui.openDXF(ui.exportDXF());
    ui.tool('Scale');
    ui.points([
        [40, 0],
        [0, 0],
        [10, 0],
        [20, 0],
    ]);
    assert.equal(size(), 160);
    ui.click('undo');
    assert.equal(size(), 80);
    ui.click('redo');
    assert.equal(size(), 160);
    ui.openDXF(ui.exportDXF());
    ui.click('all');
    const picker = attachCanvasPicker(ui);
    try {
        ui.click('copySel');
        picker.pick([0, 0]);
        ui.click('pasteSel');
        picker.pick([0, 100]);
    } finally {
        picker.cleanup();
    }
    ui.openDXF(ui.exportDXF());
    const rows = ui.document().entities;
    assert.equal(rows.length, 4);
    assert.equal(rows[3].sources[0].id, rows[2].id);
    assert.equal(rows[1].sources[0].id, rows[0].id);
});
test('dimension shelves, outside arrows, and reposition survive editing', async () => {
    const ui = await browserPort();
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    ui.load();
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [80, 0],
        [40, 10],
    ]);
    const edit = () => {
        ui.click('all');
        ui.element('properties')
            .children.find((e) => e.textContent === 'Edit dimension')
            .onclick();
    };
    for (const side of ['left', 'right', 'up', 'down']) {
        edit();
        ui.element('dim-placement').value = 'outside';
        ui.element('dim-shelf').value = side;
        ui.element('tolerance-form').onsubmit({ preventDefault() {} });
        ui.openDXF(ui.exportDXF());
        const entity = ui.document().entities[0],
            parts = dimensionParts(entity);
        assert.equal(entity.annotation.shelf_direction, side);
        assert.ok(parts.arrows[0][1][0] < 0);
        assert.equal(parts.text.angle, ['left', 'right'].includes(side) ? 0 : Math.PI / 2);
    }
    edit();
    ui.click('dim-reposition');
    ui.points([[40, 50]]);
    assert.equal(ui.document().entities[0].p[1], 50);
    ui.click('undo');
    assert.equal(ui.document().entities[0].p[1], 10);
});

test('MTEXT formatting is hidden and the raw DXF inscription survives a round trip', async () => {
    const { readStyledText, styledText } = await import(port + 'geometry/text.js');
    const raw = String.raw`{\C1;red} \H2x;big \S1^ 2; \fArial;A\W2;B\Q10;C\T1;D\A1;E\pxt1;F\P\\\{\}`;
    const plain = 'red big 1/2 ABCDEF\n\\{}';
    assert.equal(readStyledText(raw).text, plain);
    const styled = { text: 'a{b}\\c\nd', bold: true, italic: true, underline: true };
    assert.deepEqual(readStyledText(styledText(styled)), styled);
    const ui = await browserPort();
    ui.openDXF('0\nSECTION\n2\nENTITIES\n0\nMTEXT\n10\n0\n20\n0\n40\n5\n1\n' + raw + '\n0\nENDSEC\n0\nEOF\n');
    const [entity] = ui.document().entities;
    assert.equal(entity.text, plain);
    assert.equal(entity.rawText, raw);
    ui.load([entity]);
    ui.openDXF(ui.exportDXF());
    assert.equal(ui.document().entities[0].rawText, raw);
    ui.load([{ ...entity, text: 'edited' }]);
    ui.openDXF(ui.exportDXF());
    assert.equal(ui.document().entities[0].text, 'edited');
});
