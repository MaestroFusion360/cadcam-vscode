const { test } = require('node:test');
const {
    assert,
    port,
    layer,
    line,
    square,
    linePoints,
    browserPort,
    construction,
    verifyMacro,
    promisify,
    execFile,
} = require('./drawingPort.helpers.cjs');

test('automatic circular dimensions and angular sector survive DXF exchange', async () => {
    const ui = await browserPort();
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    ui.load([
        {
            ...line([0, 0], [20, 0]),
            kind: 'arc',
            vertices: [
                [0, 0, 1],
                [20, 0, 0],
            ],
        },
        line([0, 0], [50, 0]),
        line([0, 0], [50, 50]),
    ]);
    ui.tool('Circle');
    ui.points([
        [80, 0],
        [90, 0],
    ]);
    ui.tool('Dimension');
    ui.points([[100, 0]]);
    ui.tool('Dimension');
    ui.points([
        [10, -10],
        [10, -20],
    ]);
    ui.tool('Angular dimension');
    ui.points([
        [30, 0],
        [30, 30],
        [-10, 10],
    ]);
    const data = ui.exportDXF();
    ui.openDXF(data);
    const dimensions = ui.document().entities.filter((e) => e.kind === 'dimension');
    assert.deepEqual(
        dimensions.map((e) => e.dim),
        ['diameter', 'radius', 'angular'],
    );
    const parts = dimensions.map(dimensionParts);
    assert.deepEqual(
        parts.map((p) => Math.round(p.measured)),
        [20, 10, 135],
    );
    assert.deepEqual(
        parts.map((p) => p.text.text),
        ['\u230020', 'R10', '135\u00b0'],
    );
    if (process.env.CADCAM_MINICAD_PYTHON) {
        const { stdout } = await promisify(execFile)(process.env.CADCAM_MINICAD_PYTHON, [
            '-B',
            '-c',
            [
                'import base64, ezdxf, io, json, sys',
                'doc=ezdxf.read(io.StringIO(base64.b64decode(sys.argv[1]).decode()))',
                'assert not doc.audit().errors',
                'print(json.dumps([round(d.get_measurement()) for d in doc.modelspace().query("DIMENSION")]))',
            ].join('\n'),
            Buffer.from(data).toString('base64'),
        ]);
        assert.deepEqual(JSON.parse(stdout), [20, 10, 135]);
    }
});

test('command controls follow activation, Enter, Apply and cancellation', async () => {
    const ui = await browserPort();
    ui.load();
    const visible = (id) => !ui.element(id).hidden;
    ui.tool('Parallel line');
    assert.ok(visible('infinite-field') && visible('parallel-offset-field') && visible('value-field'));
    assert.equal(Number(ui.element('value').value), 10);
    ui.tool('Offset');
    assert.ok(visible('offset-side-field') && visible('copy-field'));
    assert.ok(!visible('parallel-offset-field') && !visible('offset-right-field'));
    assert.equal(ui.element('copy').checked, true);
    assert.equal(Number(ui.element('value').value), 3);
    ui.element('offset-side').value = 'both';
    ui.element('offset-side').events.change();
    assert.ok(visible('offset-right-field'));
    ui.tool('Circular Array');
    assert.ok(visible('center-x-field') && visible('apply') && !visible('offset-right-field'));
    assert.equal(Number(ui.element('sweep').value), 360);
    ui.tool('Horizontal dimension');
    assert.ok(visible('dimension-kind-field') && !visible('dimension-style-fields') && visible('tolerance-setup'));
    ui.tool('Polyline');
    assert.ok(!visible('dimension-style-fields') && visible('closePoly'));
    ui.points([
        [0, 0],
        [5, 0],
    ]);
    ui.click('apply');
    assert.equal(ui.document().entities.length, 1);
    ui.points([
        [0, 1],
        [5, 1],
    ]);
    ui.key('Enter');
    assert.equal(ui.document().entities.length, 2);
    ui.points([[1, 1]]);
    ui.key('Escape');
    assert.equal(ui.document().entities.length, 2);
    assert.ok(!visible('closePoly') && !visible('apply'));
    ui.tool('Line');
    ui.points([[0, 0]]);
    ui.click('select');
    assert.equal(ui.document().entities.length, 2);
    assert.ok(!visible('infinite-field'));
});

test('command schema covers the catalog and keeps numeric defaults in model units', async () => {
    const { TOOL_GROUPS } = await import(port + 'commands/catalog.js');
    const { CLIPBOARD_MODES } = await import(port + 'commands/clipboard.js');
    const { commandFields } = await import(port + 'ui/tool-panel.js');
    assert.deepEqual(
        Object.keys(commandFields).sort(),
        [
            'Select',
            ...Object.values(CLIPBOARD_MODES),
            'Reposition dimension',
            ...TOOL_GROUPS.flatMap(([, tools]) => tools.map(([mode]) => mode)),
        ].sort(),
    );
    const ui = await browserPort();
    ui.load();
    const unit = (value) => ui.element('drawing-units').onchange({ target: { value } });
    const value = (id) => Number(ui.element(id).value);
    unit('in');
    try {
        ui.tool('Offset');
        assert.ok(Math.abs(value('value') * 25.4 - 3) < 1e-5);
        assert.ok(Math.abs(value('offset-right-distance') * 25.4 - 3) < 1e-5);
        ui.tool('Rectangular Array');
        assert.equal(value('rows'), 2);
        assert.equal(value('count'), 2);
        assert.ok(Math.abs(value('spacing-x') * 25.4 - 10) < 1e-5);
        ui.tool('Arc angles');
        assert.equal(value('value2'), 0);
        assert.equal(value('sweep'), 90);
        ui.tool('Rotate');
        assert.equal(value('value'), 90);
    } finally {
        unit('mm');
    }
    assert.equal(value('value'), 90);
    ui.tool('Point');
    ui.element('coordinate').value = '8,9';
    ui.click('apply');
    assert.equal(ui.document().entities.length, 1);
    assert.equal(ui.element('coordinate').value, '');
    ui.click('command-cancel');
});

test('split X and Y accept absolute and relative points and follow display units', async () => {
    const ui = await browserPort();
    ui.load();
    ui.tool('Line');
    const x = ui.element('coordinate'),
        y = ui.element('coordinate-y');
    assert.equal(ui.element('coordinate-x-label').textContent, 'Start X');
    x.value = '25.4';
    y.value = '50.8';
    const unit = (value) => ui.element('drawing-units').onchange({ target: { value } });
    unit('in');
    try {
        assert.equal(x.value, '1');
        assert.equal(y.value, '2');
        y.events.keydown({ key: 'Enter', preventDefault() {} });
        assert.equal(ui.element('coordinate-y-label').textContent, 'End Y');
        x.value = '@1';
        y.value = '0';
        ui.click('apply');
        assert.deepEqual(linePoints(ui.document().entities[0]), [
            [25.4, 50.8],
            [50.8, 50.8],
        ]);
        assert.equal(ui.element('coordinate-x-label').textContent, 'Start X');
        assert.deepEqual([x.value, y.value], ['1', '2']);
    } finally {
        unit('mm');
        ui.click('command-cancel');
    }
});

test('the six line tools create editable XLINEs with a DXF round trip', async () => {
    const ui = await browserPort();
    const modes = ['Line', 'Horizontal', 'Vertical', 'Parallel line', 'Perpendicular line', 'Tangent line'];
    assert.deepEqual(
        ui.tools.slice(0, 7).map((button) => button.dataset.mode),
        [...modes, 'Polyline'],
    );
    for (const [index, mode] of modes.entries()) {
        ui.load();
        if (index >= 3) {
            ui.tool(index === 5 ? 'Circle' : 'Line');
            ui.points([
                [0, 0],
                [20, 0],
            ]);
        }
        ui.tool(mode);
        assert.equal(ui.element('infinite-field').hidden, false);
        const checkbox = ui.element('infinite');
        checkbox.checked = true;
        checkbox.events.change();
        assert.equal(ui.element('value-field').hidden, true);
        ui.points(
            index < 3
                ? [
                      [1, 2],
                      [4, 6],
                  ]
                : [
                      [index === 5 ? 20 : 10, 0],
                      [24, 0],
                  ],
        );
        const result = ui.document().entities.at(-1);
        assert.equal(result.kind, 'xline', mode + ': ' + ui.element('status').textContent);
        const [dx, dy] = [
            [0.6, 0.8],
            [1, 0],
            [0, 1],
            [1, 0],
            [0, 1],
            [0, 1],
        ][index];
        assert.ok(Math.hypot(result.direction[0] - dx, result.direction[1] - dy) < 1e-8);
        assert.deepEqual(result.p, index < 3 ? [1, 2] : index === 5 ? [20, 0] : [24, 0]);
        ui.click('undo');
        assert.ok(!ui.document().entities.some((e) => e.kind === 'xline'));
        ui.click('redo');
        const dxf = ui.exportDXF();
        assert.match(dxf, /AcDbXline/);
        if (index === 0 && process.env.CADCAM_MINICAD_PYTHON) {
            await promisify(execFile)(process.env.CADCAM_MINICAD_PYTHON, [
                '-B',
                '-c',
                [
                    'import base64, ezdxf, io, sys',
                    'doc=ezdxf.read(io.StringIO(base64.b64decode(sys.argv[1]).decode()))',
                    'assert not doc.audit().errors',
                    'x, = doc.modelspace().query("XLINE")',
                    'assert x.dxf.start.isclose((1,2,0)) and x.dxf.unit_vector.isclose((0.6,0.8,0))',
                    'assert x.dxf.true_color == 0xff80c0 and x.dxf.lineweight == 13',
                ].join('\n'),
                Buffer.from(dxf).toString('base64'),
            ]);
        }
        ui.tool(mode);
        assert.equal(checkbox.checked, true);
        checkbox.checked = false;
        checkbox.events.change();
        ui.openDXF(dxf);
        const restored = ui.document().entities.at(-1);
        assert.equal(restored.kind, 'xline');
        assert.deepEqual(restored.p, result.p);
        assert.ok(Math.hypot(restored.direction[0] - dx, restored.direction[1] - dy) < 1e-8);
    }
    ui.tool('Polyline');
    assert.equal(ui.element('infinite-field').hidden, true);
    assert.equal(ui.element('infinite').checked, false);
});

test('XLINE picking and snapping extend beyond the defining points', async () => {
    const { createSnapIndex, snapAt } = await import(port + 'snapping/snap-index.js');
    const { createEntityGeometry } = await import(port + 'document/entities.js');
    const geometry = createEntityGeometry({ measureLine: () => 1 });
    const entities = [
        { id: 1, layer: '0', kind: 'xline', p: [0, 0], direction: [1, 0] },
        { id: 2, layer: '0', kind: 'xline', p: [100, 200], direction: [0, 1] },
    ];
    const index = createSnapIndex(entities);
    const snap = (p, kind) => snapAt(index, p, 0.5, new Set([kind]), [], 0);
    assert.deepEqual(snap([100.1, 0.1], 'Intersections').point, [100, 0]);
    assert.deepEqual(snap([-300, 0.2], 'Nearest').point, [-300, 0]);
    assert.equal(snap([1, 0], 'Ends'), null);
    assert.equal(geometry.hit([-300, 0], { entities, visible: () => true, zoom: 10 }).entity.id, 1);
    assert.equal(geometry.rectIntersects(entities[0], [-300, -1, -200, 1]), true);
    assert.equal(geometry.rectIntersects(entities[0], [-300, 1, -200, 2]), false);
});

test('parallel distance and length are independent for segments and XLINEs', async () => {
    const ui = await browserPort();
    const source = line([0, 0], [30, 40]);
    ui.load([source]);
    ui.tool('Parallel line');
    assert.equal(ui.element('parallel-offset-field').hidden, false);
    ui.element('value').value = '10';
    ui.element('parallel-offset').value = '5';
    ui.element('parallel-both').checked = true;
    ui.points([
        [15, 20],
        [11, -2],
    ]);
    // (11,-2) projects to (3,4) along the (3,4,5) reference.
    assert.deepEqual(ui.document().entities.slice(1).map(linePoints), [
        [
            [-1, 7],
            [5, 15],
        ],
        [
            [7, 1],
            [13, 9],
        ],
    ]);
    ui.click('undo');
    assert.equal(ui.document().entities.length, 1);
    ui.click('redo');
    assert.equal(ui.document().entities.length, 3);
    ui.load([{ kind: 'xline', p: [0, 2], direction: [1, 0], layer: '0' }]);
    ui.tool('Parallel line');
    ui.element('infinite').checked = true;
    ui.element('infinite').events.change();
    assert.equal(ui.element('value-field').hidden, true);
    assert.equal(ui.element('parallel-offset-field').hidden, false);
    ui.element('value').value = '';
    ui.element('parallel-offset').value = '6';
    ui.element('parallel-both').checked = true;
    ui.points([
        [100, 2],
        [12, 50],
    ]);
    const pair = ui.document().entities.slice(1);
    assert.deepEqual(
        pair.map((e) => e.kind),
        ['xline', 'xline'],
    );
    assert.deepEqual(
        pair.map((e) => e.p),
        [
            [12, 8],
            [12, -4],
        ],
    );
    ui.click('undo');
    assert.equal(ui.document().entities.length, 1);
    ui.click('redo');
    ui.openDXF(ui.exportDXF());
    assert.deepEqual(
        ui
            .document()
            .entities.slice(1)
            .map((e) => e.p),
        [
            [12, 8],
            [12, -4],
        ],
    );
    ui.tool('Parallel line');
    ui.element('infinite').checked = false;
    ui.element('infinite').events.change();
    ui.tool('Perpendicular line');
    assert.equal(ui.element('parallel-offset-field').hidden, true);
    assert.equal(ui.element('parallel-both-field').hidden, true);
});

test('parallel offset follows display units, selected side and free placement', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [100, 0])]);
    ui.tool('Parallel line');
    ui.element('parallel-offset').value = '25.4';
    const unit = (value) => ui.element('drawing-units').onchange({ target: { value } });
    unit('in');
    try {
        assert.equal(Number(ui.element('parallel-offset').value), 1);
        ui.element('value').value = '2';
        ui.points([
            [1, 0],
            [1, -3],
        ]);
        assert.deepEqual(linePoints(ui.document().entities.at(-1)), [
            [25.4, -25.4],
            [76.2, -25.4],
        ]);
    } finally {
        unit('mm');
    }
    ui.element('parallel-offset').value = '';
    ui.element('parallel-both').checked = true;
    ui.points([
        [10, 0],
        [10, -8],
    ]);
    assert.deepEqual(
        ui
            .document()
            .entities.slice(-2)
            .map((e) => e.vertices[0][1]),
        [8, -8],
    );
    ui.element('parallel-offset').value = '-4';
    const before = ui.document();
    ui.points([
        [10, 0],
        [10, 8],
    ]);
    assert.deepEqual(ui.document(), before);
    ui.tool('Line');
});

test('line properties convert LINE and XLINE in place and preserve selection, layer and undo', async () => {
    const ui = await browserPort();
    const field = (id) =>
        ui
            .element('properties')
            .children.flatMap((row) => row.children)
            .find((child) => child.id === id);
    function toggle(checked) {
        const checkbox = field('property-infinite');
        assert.ok(checkbox);
        assert.equal(checkbox.checked, !checked);
        checkbox.checked = checked;
        checkbox.onchange();
    }
    ui.load([line([2, 3], [8, 11], 'Guide')], { 0: layer(), Guide: layer() });
    ui.click('select');
    ui.click('all');
    const before = ui.document();
    toggle(true);
    const converted = ui.document().entities[0];
    assert.equal(converted.kind, 'xline');
    assert.equal(converted.layer, 'Guide');
    assert.equal(converted.id, before.entities[0].id);
    assert.deepEqual(ui.selection(), [converted.id]);
    assert.deepEqual(converted.p, [2, 3]);
    assert.ok(Math.hypot(converted.direction[0] - 0.6, converted.direction[1] - 0.8) < 1e-8);
    toggle(false);
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [2, 3],
        [8, 11],
    ]);
    ui.click('undo');
    assert.deepEqual(ui.document().entities[0], converted);
    ui.click('undo');
    assert.deepEqual(ui.document(), before);
    ui.click('redo');
    ui.openDXF(ui.exportDXF());
    ui.click('all');
    toggle(false);
    const length = field('property-segment-length');
    length.value = '20';
    length.onchange();
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [2, 3],
        [14, 19],
    ]);
    ui.openDXF(ui.exportDXF());
    assert.equal(ui.document().entities[0].kind, 'line');
    ui.load([square(0, 20)]);
    ui.click('all');
    assert.equal(field('property-infinite'), undefined);
});

test('all drawing commands execute through their normal controls', async (t) => {
    const ui = await browserPort();
    const passed = new Set();
    const scenario = async (command, run) => {
        await t.test(command, async () => {
            await run();
            passed.add(command);
        });
    };
    const entities = () => ui.document().entities;
    const status = () => ui.element('status').textContent;
    for (const [command, points, kind] of construction) {
        await scenario(command, () => {
            ui.load();
            ui.tool(command);
            ui.points(points);
            if (['Polyline', 'Spline'].includes(command)) ui.click('apply');
            assert.equal(entities().length, 1, status());
            assert.equal(entities()[0].kind, kind);
            if (command === 'Horizontal')
                assert.deepEqual(linePoints(entities()[0]), [
                    [1, 2],
                    [4, 2],
                ]);
            if (command === 'Vertical')
                assert.deepEqual(linePoints(entities()[0]), [
                    [1, 2],
                    [1, 6],
                ]);
        });
    }
    for (const command of ['Parallel line', 'Perpendicular line', 'Tangent line']) {
        await scenario(command, () => {
            ui.load();
            ui.tool(command === 'Tangent line' ? 'Circle' : 'Line');
            ui.points([
                [0, 0],
                [20, 0],
            ]);
            ui.tool(command);
            ui.points([[10, 0].map((n) => (command === 'Tangent line' ? n * 2 : n)), [24, 0]]);
            assert.equal(entities().length, 2, status());
            assert.equal(entities()[1].kind, 'line');
            const expected =
                command === 'Parallel line'
                    ? [
                          [24, 0],
                          [34, 0],
                      ]
                    : command === 'Perpendicular line'
                      ? [
                            [24, 0],
                            [24, 10],
                        ]
                      : [
                            [20, 0],
                            [20, 10],
                        ];
            assert.deepEqual(linePoints(entities()[1]), expected);
        });
    }

    for (const [command, points, expected] of [
        [
            'Move',
            [
                [0, 0],
                [4, 5],
            ],
            [
                [5, 5],
                [9, 5],
            ],
        ],
        [
            'Rotate',
            [
                [0, 0],
                [1, 0],
                [0, 1],
            ],
            [
                [0, 1],
                [0, 5],
            ],
        ],
        [
            'Scale',
            [
                [0, 0],
                [1, 0],
                [3, 0],
            ],
            [
                [3, 0],
                [15, 0],
            ],
        ],
        [
            'Mirror',
            [
                [0, 0],
                [0, 5],
            ],
            [
                [-1, 0],
                [-5, 0],
            ],
        ],
    ]) {
        await scenario(command, () => {
            ui.load([line([1, 0], [5, 0])]);
            ui.click('all');
            ui.tool(command);
            if (command === 'Mirror') assert.equal(ui.element('copy').checked, true);
            ui.points(points);
            assert.equal(entities().length, command === 'Mirror' ? 2 : 1, status());
            assert.deepEqual(linePoints(entities().at(-1)), expected);
            if (command === 'Mirror')
                assert.deepEqual(linePoints(entities()[0]), [
                    [1, 0],
                    [5, 0],
                ]);
        });
    }
    await scenario('Offset', () => {
        ui.load([line([0, 0], [30, 0])]);
        ui.tool('Offset');
        ui.element('offset-side').value = 'left';
        ui.points([[10, 0]]);
        assert.equal(entities().length, 2, status());
        assert.deepEqual(linePoints(entities()[1]), [
            [0, 3],
            [30, 3],
        ]);
        ui.load([square(0, 20)]);
        ui.tool('Offset');
        assert.equal(ui.element('offset-corner').value, 'cut');
        ui.element('offset-corner').value = 'round';
        ui.element('offset-side').value = 'outside';
        ui.points([[9, 0]]);
        assert.equal(entities()[1].vertices.filter((vertex) => vertex[2] !== 0).length, 4);
    });
    await scenario('Trim', () => {
        ui.load([line([0, 0], [20, 0]), line([10, -10], [10, 10])]);
        ui.tool('Trim');
        ui.points([
            [2, 0],
            [10, 7],
        ]);
        assert.deepEqual(linePoints(entities().at(-1)), [
            [0, 0],
            [10, 0],
        ]);
    });
    await scenario('Trim segment', () => {
        ui.load([line([0, 0], [30, 0]), line([10, -10], [10, 10]), line([20, -10], [20, 10])]);
        ui.tool('Trim segment');
        ui.points([[15, 0]]);
        assert.deepEqual(entities().slice(-2).map(linePoints), [
            [
                [0, 0],
                [10, 0],
            ],
            [
                [20, 0],
                [30, 0],
            ],
        ]);
    });
    await scenario('Break element', () => {
        ui.load([line([0, 0], [30, 0])]);
        ui.tool('Break element');
        ui.points([[10, 0]]);
        assert.deepEqual(entities().map(linePoints), [
            [
                [0, 0],
                [10, 0],
            ],
            [
                [10, 0],
                [30, 0],
            ],
        ]);
    });
    await scenario('Join', () => {
        ui.load([line([0, 0], [10, 0]), line([10, 0], [10, 20])]);
        ui.click('all');
        ui.tool('Join');
        assert.equal(entities().length, 1, status());
        assert.deepEqual(linePoints(entities()[0]), [
            [0, 0],
            [10, 0],
            [10, 20],
        ]);
        ui.load([line([0, 0], [10, 0]), line([10, 0], [20, 0], 'other')], { 0: layer(), other: layer() });
        ui.click('all');
        ui.tool('Join');
        assert.equal(entities().length, 2);
        assert.match(status(), /same layer/);
    });
    for (const command of ['Fillet', 'Chamfer']) {
        await scenario(command, () => {
            ui.load([line([0, 0], [30, 0]), line([30, 0], [30, 30])]);
            ui.tool(command);
            ui.points([
                [5, 0],
                [30, 25],
            ]);
            assert.equal(entities().length, 3, status());
            assert.equal(entities()[2].kind, command === 'Fillet' ? 'arc' : 'line');
            assert.deepEqual(linePoints(entities()[0]), [
                [0, 0],
                [27, 0],
            ]);
        });
    }
    await scenario('Rectangular Array', () => {
        ui.load([line([0, 0], [5, 0])]);
        ui.click('all');
        ui.tool('Rectangular Array');
        ui.element('count').value = '1';
        ui.element('rows').value = '2';
        ui.click('apply');
        assert.equal(entities().length, 2, status());
        assert.deepEqual(linePoints(entities()[1]), [
            [0, 10],
            [5, 10],
        ]);
    });
    await scenario('Circular Array', () => {
        ui.load([line([10, 0], [20, 0])]);
        ui.click('all');
        ui.tool('Circular Array');
        ui.element('count').value = '3';
        ui.element('sweep').value = '180';
        ui.points([[0, 0]]);
        assert.equal(entities().length, 1, 'Moving the center should not apply the array');
        ui.click('apply');
        assert.deepEqual(entities().slice(1).map(linePoints), [
            [
                [0, 10],
                [0, 20],
            ],
            [
                [-10, 0],
                [-20, 0],
            ],
        ]);
    });
    await scenario('Delete', () => {
        ui.load([line([0, 0], [20, 20])]);
        ui.click('all');
        ui.tool('Delete');
        assert.equal(entities().length, 0, status());
        ui.click('undo');
        assert.equal(entities().length, 1);
        ui.click('redo');
        assert.equal(entities().length, 0);
    });

    await scenario('Text', () => {
        ui.load();
        ui.tool('Text');
        ui.points([
            [1, 2],
            [65, 20],
        ]);
        assert.equal(ui.element('text-dialog').open, true);
        assert.equal(globalThis.document.activeElement, ui.element('text-content'));
        assert.equal(entities().length, 0);
        ui.element('text-content').value = 'Втулка\n{тип A} \\P';
        ui.element('text-alignment').value = 'center';
        ui.element('text-form').onsubmit({ preventDefault() {} });
        assert.equal(ui.element('text-dialog').open, false);
        assert.equal(entities()[0]?.text, 'Втулка\n{тип A} \\P', status());
        assert.deepEqual(entities()[0].p, [1, 20]);
        assert.equal(entities()[0].width, 64);
        assert.equal(entities()[0].height, 5);
        ui.openDXF(ui.exportDXF());
        assert.equal(entities()[0].text, 'Втулка\n{тип A} \\P');
        assert.equal(entities()[0].align, 'center');
        assert.deepEqual(entities()[0].p, [1, 20]);
        ui.tool('Text');
        ui.points([
            [20, 30],
            [65, 45],
        ]);
        ui.element('text-cancel').onclick();
        assert.equal(entities().length, 1);
    });
    await scenario('Hatch', () => {
        ui.load([square(0, 20), square(5, 8), line([10, 0], [10, 20])]);
        ui.tool('Hatch');
        ui.points([[2, 10]]);
        ui.click('hatch-apply');
        const hatch = entities().at(-1);
        assert.equal(hatch.kind, 'hatch', status());
        assert.equal(hatch.loops.length, 2);
        assert.ok(hatch.loops[0].vertices.every(([x]) => x <= 10));
    });
    for (const [command, kind] of [
        ['Dimension', 'horizontal'],
        ['Linear dimension', 'horizontal'],
        ['Aligned dimension', 'aligned'],
        ['Horizontal dimension', 'horizontal'],
        ['Vertical dimension', 'vertical'],
    ]) {
        await scenario(command, () => {
            ui.load();
            ui.tool(command);
            ui.points([
                [1, 2],
                [12, 14],
                [20, 25],
            ]);
            assert.equal(entities()[0]?.dim, kind, status());
            assert.equal(entities()[0].height, 5);
            assert.equal(entities()[0].arrowSize, 2.5);
            assert.equal(entities()[0].arrowWidth, 2.5 / 3);
        });
    }
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    for (const [command, dim, value, points] of [
        [
            'Diameter dimension',
            'diameter',
            20,
            [
                [10, 0],
                [20, 0],
            ],
        ],
        [
            'Radius dimension',
            'radius',
            10,
            [
                [10, 0],
                [20, 0],
            ],
        ],
        [
            'Angular dimension',
            'angular',
            90,
            [
                [30, 0],
                [0, 30],
                [10, 10],
            ],
        ],
        [
            'Three-point dimension',
            'angular',
            90,
            [
                [0, 0],
                [30, 0],
                [0, 30],
                [10, 10],
            ],
        ],
    ])
        await scenario(command, () => {
            ui.load(command === 'Angular dimension' ? [line([0, 0], [50, 0]), line([0, 0], [0, 50])] : []);
            if (dim !== 'angular') {
                ui.tool('Circle');
                ui.points([
                    [0, 0],
                    [10, 0],
                ]);
            }
            ui.tool(command);
            ui.points(points);
            function check() {
                const entity = entities().at(-1);
                assert.equal(entity?.dim, dim, status());
                assert.ok(Math.abs(dimensionParts(entity).measured - value) < 1e-6);
            }
            check();
            ui.openDXF(ui.exportDXF());
            check();
        });
    await scenario('Leader', () => {
        ui.load();
        ui.tool('Leader');
        ui.points([
            [0, 0],
            [15, 20],
            [30, 25],
        ]);
        assert.equal(ui.element('text-dialog').open, true);
        assert.equal(globalThis.document.activeElement, ui.element('text-content'));
        assert.equal(entities().length, 0);
        ui.element('text-content').value = 'Выноска';
        ui.element('text-form').onsubmit({ preventDefault() {} });
        assert.equal(entities()[0]?.kind, 'leader', status());
        assert.deepEqual(entities()[0].points[2], [30, 20]);
        ui.openDXF(ui.exportDXF());
        assert.equal(entities()[0]?.kind, 'leader');
        assert.equal(entities()[0].text, 'Выноска');
    });
    await scenario('Measure', () => {
        ui.load();
        ui.tool('Measure');
        ui.points([
            [0, 0],
            [3, 4],
        ]);
        assert.match(status(), /Distance 5 mm/);
        assert.equal(entities().length, 0);
        ui.load([square(0, 10)]);
        ui.tool('Measure');
        ui.element('measure-kind').value = 'area';
        ui.points([[5, 0]]);
        assert.match(status(), /Area 100 mm²/);
    });
    for (const family of ['surface', 'datum', 'gdt']) {
        await scenario(
            family === 'surface' ? 'Surface Finish' : family === 'datum' ? 'Datum' : 'Geometric Tolerance',
            () => {
                ui.load();
                ui.tool(family === 'surface' ? 'Surface Finish' : family === 'datum' ? 'Datum' : 'Geometric Tolerance');
                ui.points([[10, 20]]);
                assert.equal(entities().length, 1, status());
                assert.equal(entities()[0].kind, 'symbol');
                assert.equal(entities()[0].family, family);
                ui.openDXF(ui.exportDXF());
                assert.equal(entities()[0].kind, 'symbol');
                assert.equal(entities()[0].family, family);
            },
        );
    }
    await scenario('Center lines', () => {
        ui.load();
        ui.tool('Circle');
        ui.points([
            [0, 0],
            [12, 0],
        ]);
        ui.tool('Center lines');
        ui.tool('Center lines');
        assert.equal(entities().length, 3);
        ui.click('undo');
        assert.equal(entities().length, 1);
    });
    await scenario('Position', async () => {
        ui.load();
        ui.tool('Position');
        ui.points([
            [1, 2],
            [11, 12],
            [26, 12],
        ]);
        assert.equal(entities()[0]?.parameters?.tool, 'position');
        ui.click('undo');
        assert.equal(entities().length, 0);
        ui.click('redo');
        ui.openDXF(ui.exportDXF());
        assert.equal(entities()[0].parameters.tool, 'position');
        await verifyMacro(ui, 'position');
        const prior = entities()[0].parameters.label;
        const canvas = ui.element('canvas');
        canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
        try {
            const [clientX, clientY] = ui.editor.worldToScreen([6, 7]);
            canvas.events.dblclick({ clientX, clientY });
            assert.equal(ui.element('macro-mark').value, prior);
            ui.element('macro-mark').value = '23';
            ui.click('apply');
            assert.equal(entities()[0].parameters.label, '23');
            ui.click('undo');
            assert.equal(entities()[0].parameters.label, prior);
        } finally {
            delete canvas.getBoundingClientRect;
        }
    });
    await scenario('Detail', async () => {
        ui.load();
        ui.tool('Detail');
        ui.points([
            [1, 2],
            [11, 2],
            [21, 12],
        ]);
        assert.equal(entities()[0]?.parameters?.tool, 'detail');
        ui.click('undo');
        assert.equal(entities().length, 0);
        ui.click('redo');
        ui.openDXF(ui.exportDXF());
        assert.equal(entities()[0].parameters.tool, 'detail');
        await verifyMacro(ui, 'detail');
        ui.load();
        ui.tool('Detail');
        ui.element('macro-outline').value = 'oval';
        ui.element('macro-ry').value = '5';
        ui.points([
            [0, 0],
            [10, 0],
            [2, 1],
        ]);
        assert.equal(entities().length, 0);
        ui.points([[20, 10]]);
        await verifyMacro(ui, 'detail');
    });
    await scenario('View', async () => {
        ui.load();
        ui.tool('View');
        ui.points([
            [0, 0],
            [0, 10],
        ]);
        assert.equal(entities()[0]?.parameters?.tool, 'view');
        ui.click('undo');
        assert.equal(entities().length, 0);
        ui.click('redo');
        ui.openDXF(ui.exportDXF());
        assert.equal(entities()[0].parameters.tool, 'view');
        await verifyMacro(ui, 'view');
    });
    await scenario('Section', async () => {
        ui.load();
        ui.tool('Section');
        ui.points([
            [0, 0],
            [0, 20],
            [-5, 10],
        ]);
        await verifyMacro(ui, 'section');
        ui.load();
        ui.tool('Section');
        ui.element('macro-broken').checked = true;
        ui.element('macro-connectors').checked = true;
        ui.points([
            [0, 0],
            [10, 0],
            [10, 10],
            [20, 10],
            [10, -5],
        ]);
        ui.click('apply');
        assert.equal(entities()[0]?.parameters?.tool, 'section');
        ui.click('undo');
        assert.equal(entities().length, 0);
        ui.click('redo');
        ui.openDXF(ui.exportDXF());
        assert.equal(entities()[0].parameters.tool, 'section');
        await verifyMacro(ui, 'section');
    });
    await scenario('Thread', async () => {
        ui.load();
        ui.tool('Thread');
        ui.points([[10, 20]]);
        assert.equal(entities()[0]?.parameters?.tool, 'thread');
        ui.click('undo');
        assert.equal(entities().length, 0);
        ui.click('redo');
        ui.openDXF(ui.exportDXF());
        assert.equal(entities()[0].parameters.tool, 'thread');
        await verifyMacro(ui, 'thread');
        for (const [kind, view] of [
            ['blind', 'longitudinal'],
            ['through', 'end'],
        ]) {
            ui.load();
            ui.tool('Thread');
            ui.element('macro-threadKind').value = kind;
            ui.element('macro-representation').value = view;
            ui.element('macro-chamfer').value = '1';
            ui.points([[0, 0]]);
            await verifyMacro(ui, 'thread');
        }
    });
    await scenario('Extend', () => {
        ui.load([line([0, 0], [5, 0]), line([10, -5], [10, 5])]);
        ui.tool('Extend');
        ui.points([
            [4, 0],
            [10, 0],
        ]);
        assert.deepEqual(linePoints(entities()[0]), [
            [0, 0],
            [10, 0],
        ]);
    });
    const commands = ui.tools.map((item) => item.dataset.mode).sort();
    assert.equal(commands.length, 56);
    assert.deepEqual([...passed].sort(), commands);
});
