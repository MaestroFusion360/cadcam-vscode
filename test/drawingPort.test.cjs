const assert = require('node:assert/strict');
const path = require('node:path');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { test } = require('node:test');

const port = '../resources/recipe-editor/drawing-editor/';
const layer = () => ({ color: '#e4e6eb', visible: true, locked: false });
const line = (start, end, layer = '0') => ({
    kind: 'line',
    vertices: [
        [...start, 0],
        [...end, 0],
    ],
    closed: false,
    layer,
});
const polygon = (points) => ({
    kind: 'polyline',
    vertices: points.map((point) => [...point, 0]),
    closed: true,
    layer: '0',
});
const square = (a, b) =>
    polygon([
        [a, a],
        [b, a],
        [b, b],
        [a, b],
    ]);
const linePoints = (entity) => entity.vertices.map((vertex) => vertex.slice(0, 2).map((value) => +value.toFixed(7)));

class Element {
    children = [];
    dataset = {};
    events = {};
    attributes = {};
    value = '';
    classList = {
        toggle() {},
        remove() {},
    };
    addEventListener(name, callback) {
        this.events[name] = callback;
    }
    setAttribute(name, value) {
        this.attributes[name] = value;
    }
    focus() {
        globalThis.document.activeElement = this;
    }
    select() {}
    showModal() {
        this.open = true;
    }
    close() {
        this.open = false;
    }
    setCustomValidity() {}
    append(...children) {
        this.children.push(...children);
    }
    prepend(...children) {
        this.children.unshift(...children);
    }
    add(child) {
        this.append(child);
    }
    replaceChildren(...children) {
        this.children = children;
    }
    getContext() {
        return { save() {}, restore() {}, measureText: (value) => ({ width: value.length }) };
    }
}

let browserPortInstance;
async function browserPort() {
    if (browserPortInstance) return browserPortInstance;
    const elements = new Map();
    const find = (node, id) => {
        if (node.id === id) return node;
        for (const child of node.children ?? []) {
            const found = find(child, id);
            if (found) return found;
        }
        return null;
    };
    const element = (id) => {
        if (elements.has(id)) return elements.get(id);
        for (const root of elements.values()) {
            const found = find(root, id);
            if (found) {
                elements.set(id, found);
                return found;
            }
        }
        const node = new Element();
        elements.set(id, node);
        return node;
    };
    globalThis.document = {
        getElementById: element,
        createElement: () => new Element(),
        querySelectorAll: () => [],
    };
    globalThis.Option = Element;
    globalThis.ResizeObserver = class {
        observe() {}
    };
    globalThis.window = { addEventListener() {} };
    const { initializeDrawing } = await import(port + 'app.js');
    const MiniCAD = initializeDrawing();
    const tools = element('drawing-tool-groups').children.flatMap((section) => section.children[1].children);
    browserPortInstance = {
        tools,
        document: MiniCAD.getDocument,
        selection: MiniCAD.getSelection,
        exportDXF: MiniCAD.exportDXF,
        openDXF: MiniCAD.openDXF,
        element,
        load(entities = [], layers = { 0: layer() }) {
            for (const [id, value] of Object.entries({
                value: 5,
                value2: 0,
                sweep: 90,
                count: 6,
                rows: 3,
                'arc-side': 1,
                'spacing-x': 10,
                'spacing-y': 10,
                'center-x': 0,
                'center-y': 0,
                text: '',
                gridStep: 10,
                'measure-kind': 'distance',
                'offset-corner': 'round',
            }))
                element(id).value = String(value);
            for (const id of ['copy', 'solid', 'trim-both']) element(id).checked = false;
            element('rotate-items').checked = true;
            MiniCAD.load({ entities: entities.map((entity, i) => ({ id: i + 1, ...entity })), layers });
        },
        tool(name) {
            const button = tools.find((item) => item.dataset.mode === name);
            assert.ok(button, name);
            button.onclick();
        },
        points(points) {
            const field = element('coordinate');
            for (const point of points) {
                field.value = point.join(',');
                field.events.keydown({ key: 'Enter', target: field, preventDefault() {} });
            }
        },
        click(id) {
            element(id).onclick();
        },
    };
    return browserPortInstance;
}

const construction = [
    [
        'Line',
        [
            [1, 2],
            [4, 6],
        ],
        'line',
    ],
    [
        'Horizontal',
        [
            [1, 2],
            [4, 6],
        ],
        'line',
    ],
    [
        'Vertical',
        [
            [1, 2],
            [4, 6],
        ],
        'line',
    ],
    [
        'Polyline',
        [
            [0, 0],
            [20, 0],
            [20, 10],
        ],
        'polyline',
    ],
    [
        'Rectangle',
        [
            [0, 0],
            [20, 10],
        ],
        'polyline',
    ],
    [
        'Rectangle from center',
        [
            [0, 0],
            [20, 10],
        ],
        'polyline',
    ],
    [
        'Regular polygon',
        [
            [0, 0],
            [20, 0],
        ],
        'polyline',
    ],
    [
        'Circle',
        [
            [0, 0],
            [20, 0],
        ],
        'circle',
    ],
    [
        'Circle 2 points',
        [
            [-20, 0],
            [20, 0],
        ],
        'circle',
    ],
    [
        'Circle 3 points',
        [
            [-20, 0],
            [0, 20],
            [20, 0],
        ],
        'circle',
    ],
    [
        'Arc 3 points',
        [
            [-20, 0],
            [0, 20],
            [20, 0],
        ],
        'arc',
    ],
    [
        'Arc 2 points + R',
        [
            [-2, 0],
            [2, 0],
        ],
        'arc',
    ],
    ['Arc angles', [[0, 0]], 'arc'],
    [
        'Ellipse',
        [
            [0, 0],
            [20, 0],
            [3, 10],
        ],
        'ellipse',
    ],
    [
        'Spline',
        [
            [0, 0],
            [10, 5],
            [20, 5],
            [30, 0],
        ],
        'spline',
    ],
    ['Point', [[1, 2]], 'point'],
];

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
    ui.points([
        [90, 0],
        [100, 0],
    ]);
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

test('all 44 drawing toolbar tools execute through their normal controls', async (t) => {
    const ui = await browserPort();
    const passed = new Set();
    const scenario = async (command, run) => {
        await t.test(command, () => {
            run();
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
                          [29, 0],
                      ]
                    : command === 'Perpendicular line'
                      ? [
                            [24, 0],
                            [24, 5],
                        ]
                      : [
                            [20, 0],
                            [20, 5],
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
        ui.points([
            [10, 0],
            [10, 10],
        ]);
        assert.equal(entities().length, 2, status());
        assert.deepEqual(linePoints(entities()[1]), [
            [0, 5],
            [30, 5],
        ]);
        ui.load([square(0, 20)]);
        ui.tool('Offset');
        ui.points([
            [9, 0],
            [9, -10],
        ]);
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
                [25, 0],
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
        const hatch = entities().at(-1);
        assert.equal(hatch.kind, 'hatch', status());
        assert.equal(hatch.loops.length, 2);
        assert.ok(hatch.loops[0].vertices.every(([x]) => x <= 10));
    });
    for (const [command, kind] of [
        ['Dimension', 'aligned'],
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
    const commands = ui.tools.map((item) => item.dataset.mode).sort();
    assert.equal(commands.length, 44);
    assert.deepEqual([...passed].sort(), commands);
});

test('drawing snap buttons and point priorities match MiniCAD', async () => {
    const ui = await browserPort();
    const { createSnapIndex, snapAt, snapButtons } = await import(port + 'snapping/snap-index.js');
    const buttons = ui.element('snap-tools').children;
    assert.deepEqual(
        buttons.map(({ dataset }) => dataset.snap),
        snapButtons.map(([name]) => name),
    );
    const states = () => buttons.slice(0, 7).map(({ attributes }) => attributes['aria-pressed']);
    assert.ok(states().every((state) => state === 'true'));
    buttons.at(-1).onclick();
    assert.ok(states().every((state) => state === 'false'));
    buttons.at(-2).onclick();
    assert.ok(states().every((state) => state === 'true'));
    assert.equal(ui.element('grid').checked, true);

    const geometry = [line([0, 0], [10, 0]), line([3, -5], [3, 5]), { kind: 'point', p: [5, 0] }];
    const index = createSnapIndex(geometry);
    const snap = (point, kinds, gridStep = 0) => snapAt(index, point, 0.75, new Set(kinds), [], gridStep);
    assert.deepEqual(snap([5, 0.2], ['Points', 'Midpoints']), { kind: 'Points', point: [5, 0] });
    assert.deepEqual(snap([5, 0.2], ['Midpoints']), { kind: 'Midpoints', point: [5, 0] });
    assert.equal(snap([5, 0.2], ['Ends']), null);
    assert.deepEqual(snap([3.2, 0.2], ['Intersections']), { kind: 'Intersections', point: [3, 0] });
    assert.deepEqual(snap([7, 0.2], ['Nearest']), { kind: 'Nearest', point: [7, 0] });
    assert.deepEqual(snap([15, -5], ['Grid'], 10), { kind: 'Grid', point: [20, 0] });
    assert.equal(snap([15, -5], ['Grid']), null);
    const ellipseIndex = createSnapIndex([
        { kind: 'ellipse', center: [0, 0], major: [10, 0], ratio: 0.5 },
        line([5, 2], [5, 7]),
    ]);
    const intersection = snapAt(ellipseIndex, [5, 4], 0.75, new Set(['Intersections']), [], 0);
    assert.equal(intersection.kind, 'Intersections');
    assert.ok(Math.abs(intersection.point[1] - (5 * Math.sqrt(3)) / 2) < 1e-10);
    const nearest = snapAt(ellipseIndex, [0, 5.3], 0.75, new Set(['Nearest']), [], 0);
    assert.equal(nearest.kind, 'Nearest');
    assert.ok(Math.hypot(nearest.point[0], nearest.point[1] - 5) < 1e-6);
});

test('drawing units convert input and dimensions without changing the saved DXF units', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const units = ui.element('drawing-units');
    const choose = (value) => units.onchange({ target: { value } });
    ui.load();
    choose('in');
    assert.ok(Math.abs(Number(ui.element('gridStep').value) * 25.4 - 10) < 1e-10);
    ui.tool('Line');
    ui.points([
        [0, 0],
        [1, 0],
    ]);
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [25.4, 0],
    ]);
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [1, 0],
        [0.5, 0.5],
    ]);
    const drawing = readDxfDocument(ui.exportDXF());
    assert.equal(drawing.units, 4);
    assert.match(tagValue(drawing.entities[1].tags, 1), /1 in/);
    choose('mm');
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [25.4, 0],
    ]);

    ui.load([line([0, 0], [1, 0])]);
    ui.openDXF(ui.exportDXF().replace(/(\$INSUNITS\n70\n)4\n/, (_, header) => header + '1\n'));
    assert.equal(readDxfDocument(ui.exportDXF()).units, 1);
    ui.tool('Line');
    ui.points([
        [0, 25.4],
        [50.8, 25.4],
    ]);
    assert.deepEqual(linePoints(ui.document().entities[1]), [
        [0, 1],
        [2, 1],
    ]);
    assert.equal(readDxfDocument(ui.exportDXF()).units, 1);
});

test('linear dimensions retain their native DXF entities, style and distinct graphics blocks when extended', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    ui.load();
    ui.tool('Horizontal dimension');
    ui.points([
        [0, 0],
        [30, 0],
        [15, 12],
    ]);
    const first = ui.exportDXF();
    ui.openDXF(first);
    const entity = ui.document().entities[0];
    assert.equal(entity.kind, 'dimension');
    assert.equal(entity.height, 5);
    assert.equal(entity.arrowSize, 2.5);
    ui.tool('Vertical dimension');
    ui.points([
        [35, 0],
        [35, 30],
        [45, 15],
    ]);
    const drawing = readDxfDocument(ui.exportDXF());
    assert.deepEqual(
        drawing.entities.map(({ type }) => type),
        ['DIMENSION', 'DIMENSION'],
    );
    assert.deepEqual(
        drawing.entities.map(({ tags }) => tagValue(tags, 2)),
        ['*D1', '*D2'],
    );
    assert.deepEqual([...drawing.blocks.keys()], ['*D1', '*D2']);
    assert.deepEqual(
        drawing.blocks.get('*D2').entities.map(({ type }) => type),
        ['LINE', 'LINE', 'LINE', 'SOLID', 'SOLID', 'MTEXT'],
    );
    assert.equal(drawing.blockTable.entries.length, 2);
});

test('dimension tolerances can be set, edited after reopening and saved as a native DXF inscription', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const { annotationData } = await import(port + 'document/annotation-data.js');
    const setTolerance = (format, upper, lower) => {
        ui.element('tolerance-format').value = format;
        ui.element('tolerance-upper').value = String(upper);
        ui.element('tolerance-lower').value = String(lower);
        ui.element('tolerance-form').onsubmit({ preventDefault() {} });
        assert.equal(ui.element('tolerance-dialog').open, false, ui.element('tolerance-error').textContent);
    };
    ui.load();
    ui.tool('Horizontal dimension');
    ui.click('tolerance-setup');
    setTolerance('deviations', 0.02, -0.01);
    ui.points([
        [0, 0],
        [30, 0],
        [15, 10],
    ]);
    const first = ui.exportDXF();
    ui.openDXF(first);
    assert.deepEqual(ui.document().entities[0].tolerance, { format: 'deviations', upper: 0.02, lower: -0.01 });
    ui.click('all');
    ui.element('properties')
        .children.find((element) => element.textContent === 'Edit dimension')
        .onclick();
    setTolerance('symmetric', 0.15, 0);
    const changed = readDxfDocument(ui.exportDXF());
    const entity = changed.entities[0];
    assert.equal(entity.type, 'DIMENSION');
    assert.equal(annotationData(entity.tags).parameters.lower, -0.15);
    assert.match(tagValue(entity.tags, 1), /30 ±0\.15/u);
    const block = changed.blocks.get(tagValue(entity.tags, 2));
    assert.equal(block.entities.filter(({ type }) => type === 'LINE').length, 3);
    assert.match(tagValue(block.entities.at(-1).tags, 1), /30 ±0\.15/u);
});

test('dimension style settings round-trip and edit without rounding the measured geometry', async () => {
    const ui = await browserPort();
    const { readDxfDocument, tagValue } = await import(port + 'document/dxf-document.js');
    const { annotationData } = await import(port + 'document/annotation-data.js');
    const { dimensionParts } = await import(port + 'geometry/dimension.js');
    const styleTag = (tags, code) => {
        const start = tags.findIndex(([tag, value]) => tag === 1000 && value.trim() === 'DSTYLE');
        const options = new Map();
        for (let i = start + 2; i < tags.length && tags[i][0] === 1070; i += 2)
            options.set(Number(tags[i][1]), Number(tags[i + 1][1]));
        return options.get(code);
    };
    const setStyle = (values) => {
        for (const [id, value] of Object.entries(values)) {
            const field = ui.element(id);
            if (typeof value === 'boolean') field.checked = value;
            else field.value = String(value);
        }
    };
    const defaults = {
        value: 5,
        'dimension-arrow-size': 2.5,
        'dimension-arrow-width': 2.5 / 3,
        'dimension-extension-offset': 1.25,
        'dimension-extension-overshoot': 2.5,
        'dimension-text-gap': 1.25,
        'dimension-decimals': 2,
        'dimension-trim-zeros': true,
    };
    ui.load();
    ui.tool('Horizontal dimension');
    setStyle({
        value: 6,
        'dimension-arrow-size': 3,
        'dimension-arrow-width': 1,
        'dimension-extension-offset': 2,
        'dimension-extension-overshoot': 3.5,
        'dimension-text-gap': 1.5,
        'dimension-decimals': 3,
        'dimension-trim-zeros': false,
    });
    ui.points([
        [0, 0],
        [30, 0],
        [15, 12],
    ]);
    const entity = ui.document().entities[0];
    assert.equal(entity.height, 6);
    assert.equal(entity.arrowSize, 3);
    assert.equal(entity.arrowWidth, 1);
    assert.equal(entity.extensionOffset, 2);
    assert.equal(entity.extensionOvershoot, 3.5);
    assert.equal(entity.textGap, 1.5);
    assert.equal(entity.decimals, 3);
    assert.equal(entity.trimZeros, false);
    assert.equal(dimensionParts(entity).text.text, '30.000');

    const first = ui.exportDXF();
    const drawing = readDxfDocument(first);
    const tags = drawing.entities[0].tags;
    assert.equal(styleTag(tags, 140), 6);
    assert.equal(styleTag(tags, 41), 3);
    assert.equal(styleTag(tags, 42), 2);
    assert.equal(styleTag(tags, 44), 3.5);
    assert.equal(styleTag(tags, 147), 1.5);
    assert.equal(styleTag(tags, 271), 3);
    assert.equal(styleTag(tags, 78), 0);
    assert.equal(Number(tagValue(tags, 42)), 30, 'measured geometry stays exact');
    const label = drawing.blocks.get(tagValue(tags, 2)).entities.at(-1);
    assert.match(tagValue(label.tags, 1), /30\.000/);
    const parameters = annotationData(tags).parameters;
    assert.equal(parameters.extension_offset, 2);
    assert.equal(parameters.extension_overshoot, 3.5);
    assert.equal(parameters.text_gap, 1.5);
    assert.equal(parameters.trim_zeros, false);

    ui.openDXF(first);
    const reopened = ui.document().entities[0];
    assert.equal(reopened.height, 6);
    assert.equal(reopened.arrowSize, 3);
    assert.equal(reopened.arrowWidth, 1);
    assert.equal(reopened.extensionOffset, 2);
    assert.equal(reopened.extensionOvershoot, 3.5);
    assert.equal(reopened.textGap, 1.5);
    assert.equal(reopened.decimals, 3);
    assert.equal(reopened.trimZeros, false);
    assert.equal(dimensionParts(reopened).text.text, '30.000');

    ui.click('all');
    const findInput = (root, title) => {
        if (root.title === title) return root;
        for (const child of root.children ?? []) {
            const found = findInput(child, title);
            if (found) return found;
        }
        return null;
    };
    const arrowInput = findInput(ui.element('properties'), 'Arrow size');
    assert.ok(arrowInput);
    arrowInput.value = '4';
    arrowInput.onchange();
    assert.equal(ui.document().entities[0].arrowSize, 4);
    const edited = readDxfDocument(ui.exportDXF());
    assert.equal(styleTag(edited.entities[0].tags, 41), 4);
    assert.equal(annotationData(edited.entities[0].tags).parameters.arrow_size, 4);
    assert.equal(Number(tagValue(edited.entities[0].tags, 42)), 30);

    ui.tool('Horizontal dimension');
    setStyle(defaults);
    ui.click('select');
});

test('imported standard dimension overrides are read without losing their style', async () => {
    const { linearDimensionFromDxf, dimensionParts } = await import(port + 'geometry/dimension.js');
    const tags = [
        [0, 'DIMENSION'],
        [70, 32],
        [50, 0],
        [13, 0],
        [23, 0],
        [14, 30],
        [24, 0],
        [10, 15],
        [20, 12],
        [3, 'Standard'],
        [1000, 'DSTYLE'],
        [1002, '{'],
        [1070, 140],
        [1070, 5],
        [1070, 41],
        [1070, 3],
        [1070, 42],
        [1070, 2],
        [1070, 44],
        [1070, 3],
        [1070, 147],
        [1070, 1.5],
        [1070, 271],
        [1070, 3],
        [1070, 78],
        [1070, 0],
        [1002, '}'],
        [1, '<>'],
    ];
    const value = (code) => tags.find(([tag]) => tag === code)?.[1];
    const entity = linearDimensionFromDxf(tags, value);
    assert.ok(entity);
    assert.equal(entity.height, 5);
    assert.equal(entity.arrowSize, 3);
    assert.equal(entity.decimals, 3);
    assert.equal(entity.trimZeros, false);
    assert.equal(entity.extensionOffset, 2);
    assert.equal(entity.extensionOvershoot, 3);
    assert.equal(entity.textGap, 1.5);
    assert.deepEqual(entity.a, [0, 0]);
    assert.deepEqual(entity.b, [30, 0]);
    assert.equal(dimensionParts(entity).measured, 30);
    assert.equal(dimensionParts(entity).text.text, '30.000');
});

test(
    'construction results match the checked-out MiniCAD core',
    {
        skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON,
    },
    async () => {
        const { Construction } = await import(port + 'geometry/construction.js');
        const cases = construction
            .filter(([command]) => command !== 'Point')
            .map(([command, points]) => [
                command,
                points,
                {
                    value: 5,
                    start_angle: 220,
                    sweep: -95,
                    count: 6,
                    side: -1,
                },
            ]);
        const script = [
            'import json, sys',
            'from app.core.operations.construction import ConstructionParameters, geometry_spec',
            'cases = json.loads(sys.argv[1])',
            'print(json.dumps([geometry_spec(mode, points, ConstructionParameters(**params)) for mode, points, params in cases]))',
        ].join('\n');
        const { stdout } = await promisify(execFile)(
            process.env.CADCAM_MINICAD_PYTHON,
            ['-B', '-c', script, JSON.stringify(cases)],
            {
                cwd: path.resolve(process.env.CADCAM_MINICAD_SOURCE),
            },
        );
        const normalize = (value) =>
            Array.isArray(value) ? value.map(normalize) : typeof value === 'number' ? +value.toFixed(7) : value;
        const expected = JSON.parse(stdout);
        cases.forEach(([mode, points, parameters], index) => {
            assert.deepEqual(
                normalize(
                    Construction.geometry_spec(mode, points, new Construction.ConstructionParameters(parameters)),
                ),
                normalize(expected[index]),
                mode,
            );
        });
    },
);

test(
    'editing, hatch regions, leader and both arrays agree with MiniCAD on reference cases',
    {
        skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON,
    },
    async () => {
        const [{ Geometry: G }, { hatchRegion }, { leaderParts }, { circularArrayAngles, rectangularArrayOffsets }] =
            await Promise.all(
                ['geometry/geometry.js', 'geometry/hatch-region.js', 'geometry/leader.js', 'geometry/array.js'].map(
                    (file) => import(port + file),
                ),
            );
        const script = [
            'import json',
            'from types import SimpleNamespace as NS',
            'from app.core.geometry.contour_model import Contour, Segment',
            'from app.core.geometry.contours import offset_contour',
            'from app.core.geometry.editing import break_contour, corner_between_lines, corner_connector, join_open_corner, remove_segment_interval, trim_segment_to_segment',
            'from app.core.geometry.regions import region_at_point',
            'from app.core.leaders import leader_geometry',
            'from app.ui.operations.workflow import CommandController',
            'S = Segment',
            'first, cutter = S((0,0),(30,0)), S((10,-10),(10,10))',
            'trimmed = trim_segment_to_segment(first,cutter,(5,0))',
            'cut = remove_segment_interval(first,[cutter,S((20,-10),(20,10))],(15,0))',
            'open_line = Contour(((0,0,0),(30,0,0)),False)',
            'connected = join_open_corner(open_line, Contour(((30,0,0),(30,30,0)),False))',
            'corner = lambda fillet: corner_connector(corner_between_lines(first,S((30,0),(30,30)),(5,0),(30,25),5,fillet=fillet))',
            'square = lambda a,b: Contour(((a,a,0),(b,a,0),(b,b,0),(a,b,0)),True)',
            'hatch = region_at_point([*square(0,20).segments(),*square(5,8).segments(),S((10,0),(10,20))],(2,10))',
            'spin = lambda n: NS(value=lambda:n)',
            'fields = NS(rows=spin(2), columns=spin(1), spacing_x=spin(0), spacing_y=spin(10), count=spin(3), sweep=spin(180), x=spin(0), y=spin(0), rotate_items=NS(isChecked=lambda:True))',
            'stub = NS(services=NS(document=lambda:NS(selected={1}),command_parameters=lambda:fields))',
            'point = lambda v:list(v)[:2]',
            'matrix_results = lambda name, p:[point(matrix.transform(p)) for matrix in CommandController.array_matrices(stub,name,[object()])]',
            'segment = lambda part:[part.start,part.end,part.bulge]',
            'print(json.dumps(dict(trim=segment(trimmed),cut=list(map(segment,cut)),broken=[c.vertices for c in break_contour(open_line,0,(10,0))],joined=connected.vertices,fillet=segment(corner(True)),chamfer=segment(corner(False)),offset=[c.vertices for c in offset_contour(open_line,5)],hatch=sorted(c.signed_area() for c in hatch),leader=leader_geometry((0,0),(15,20),(30,20)),rect=matrix_results("Rectangular Array",(0,0,0)),circle=matrix_results("Circular Array",(10,0,0)))))',
        ].join('\n');
        const { stdout } = await promisify(execFile)(process.env.CADCAM_MINICAD_PYTHON, ['-B', '-c', script], {
            cwd: path.resolve(process.env.CADCAM_MINICAD_SOURCE),
        });
        const { Segment: S, Contour } = G;
        const first = new S([0, 0], [30, 0]);
        const cutter = new S([10, -10], [10, 10]);
        const vertical = new S([30, 0], [30, 30]);
        const openLine = new Contour(
            [
                [0, 0, 0],
                [30, 0, 0],
            ],
            false,
        );
        const segment = ({ start, end, bulge }) => [start, end, bulge];
        const corner = (fillet) =>
            segment(G.corner_connector(G.corner_between_lines(first, vertical, [5, 0], [30, 25], 5, { fillet })));
        const outer = new Contour(square(0, 20).vertices, true);
        const inner = new Contour(square(5, 8).vertices, true);
        const leader = leaderParts([
            [0, 0],
            [15, 20],
            [30, 20],
        ]);
        const observed = {
            trim: segment(G.trim_segment_to_segment(first, cutter, [5, 0])),
            cut: G.remove_segment_interval(first, [cutter, new S([20, -10], [20, 10])], [15, 0]).map(segment),
            broken: G.break_contour(openLine, 0, [10, 0]).map((part) => part.vertices),
            joined: G.join_open_corner(
                openLine,
                new Contour(
                    [
                        [30, 0, 0],
                        [30, 30, 0],
                    ],
                    false,
                ),
            ).vertices,
            fillet: corner(true),
            chamfer: corner(false),
            offset: [G.raw_cut_offset(openLine, 5).vertices],
            hatch: hatchRegion([...outer.segments(), ...inner.segments(), new S([10, 0], [10, 20])], [2, 10])
                .map((part) => part.signed_area())
                .sort((a, b) => a - b),
            leader: [...leader.lines.map((value) => ['line', value]), ['solid', leader.head]],
            rect: rectangularArrayOffsets(2, 1, 0, 10, 1),
            circle: circularArrayAngles(3, 180, 1).map((angle) => [
                10 * Math.cos(G.radians(angle)),
                10 * Math.sin(G.radians(angle)),
            ]),
        };
        const normalize = (value) =>
            Array.isArray(value) ? value.map(normalize) : typeof value === 'number' ? +value.toFixed(7) || 0 : value;
        for (const [command, result] of Object.entries(JSON.parse(stdout))) {
            assert.deepEqual(normalize(observed[command]), normalize(result), command);
        }
    },
);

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
