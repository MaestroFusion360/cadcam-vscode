const { test } = require('node:test');
const {
    assert,
    path,
    port,
    line,
    polygon,
    square,
    linePoints,
    browserPort,
    promisify,
    execFile,
} = require('./drawingPort.helpers.cjs');

const offsetCases = [
    {
        name: 'collapsed square',
        points: [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
        ],
        distance: 6,
        inward: true,
        count: 0,
    },
    {
        name: 'split narrow neck',
        points: [
            [0, 0],
            [10, 0],
            [10, 4],
            [20, 4],
            [20, 0],
            [30, 0],
            [30, 10],
            [20, 10],
            [20, 6],
            [10, 6],
            [10, 10],
            [0, 10],
        ],
        distance: 1.5,
        inward: true,
        count: 2,
    },
    {
        name: 'closed U gap',
        points: [
            [0, 0],
            [10, 0],
            [10, 10],
            [6, 10],
            [6, 3],
            [4, 3],
            [4, 10],
            [0, 10],
        ],
        distance: 1.5,
        inward: false,
        count: 1,
    },
];

function assertValidOffset(G, source, result, distance) {
    const originals = [...source.segments()];
    const edges = [...result.segments()];
    for (const [i, edge] of edges.entries()) {
        assert.ok(G.segment_length(edge) > G.TOL);
        for (const original of originals) {
            assert.ok(G.segment_distance(edge, original) >= distance - 1e-5, 'clearance below requested offset');
            // Independent point-to-line check for the original polygon fixtures.
            // This does not rely on the same segment_distance validator as Offset.
            if (original.bulge === 0) {
                const [ax, ay] = original.start,
                    [bx, by] = original.end;
                const dx = bx - ax,
                    dy = by - ay;
                for (let k = 0; k <= 16; k++) {
                    const [x, y] = G.segment_point(edge, k / 16);
                    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
                    assert.ok(Math.hypot(x - ax - t * dx, y - ay - t * dy) >= distance - 1e-5);
                }
            }
        }
        for (let j = i + 1; j < edges.length; j++) {
            const other = edges[j];
            const adjacent = j === i + 1 || (result.closed && i === 0 && j === edges.length - 1);
            const intersections = G.segment_intersections(edge, other);
            for (const p of intersections) {
                assert.ok(
                    adjacent &&
                        [edge.start, edge.end].some((q) => G.near(p, q)) &&
                        [other.start, other.end].some((q) => G.near(p, q)),
                    'self-intersection',
                );
            }
            if (!adjacent) assert.ok(G.segment_distance(edge, other) > G.TOL, 'nonadjacent overlap or touch');
        }
    }
}

test('offset audit: clearance, topology and winding for 72 polygon cases', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const inputs = [
        [
            [0, 0],
            [20, 0],
            [20, 10],
            [12, 10],
            [12, 2],
            [8, 2],
            [8, 10],
            [0, 10],
        ],
        [
            [0, 0],
            [10, 0],
            [10, 2],
            [2, 2],
            [2, 10],
            [0, 10],
        ],
        [
            [0, 0],
            [20, 0],
            [20, 20],
            [10, 10],
            [0, 20],
        ],
        [
            [0, 0],
            [20, 0],
            [4, 2],
            [20, 10],
            [0, 10],
        ],
        [
            [0, 0],
            [20, 0],
            [2, 1],
        ],
        [
            [0, 0],
            [15, 0],
            [15, 8],
            [12, 8],
            [12, 2],
            [3, 2],
            [3, 8],
            [0, 8],
        ],
    ];
    const distances = [1, 1.1, 2, 3, -1, -3];
    // Inward offsets at the exact neck width have two separate boundaries.
    const counts = [
        [2, 2, 2, 2, 1, 1],
        [1, 1, 0, 0, 1, 1],
        [1, 1, 1, 1, 1, 1],
        [1, 1, 1, 1, 1, 1],
        [0, 0, 0, 0, 1, 1],
        [2, 2, 0, 0, 1, 1],
    ];
    const jobs = [];
    for (const [index, points] of inputs.entries()) {
        const source = new G.Contour(polygon(points).vertices, true);
        for (const corner of ['round', 'cut'])
            for (const [step, distance] of distances.entries()) {
                const job = { points, distance, corner, parts: [] };
                jobs.push(job);
                const count = index === 3 && corner === 'cut' && step < 2 ? 2 : counts[index][step];
                if (!count) {
                    assert.throws(() => G.offset_contour(source, distance, corner), /collapses the contour/);
                    continue;
                }
                const parts = G.offset_contour(source, distance, corner);
                job.parts = parts;
                assert.equal(parts.length, count);
                for (const part of parts) {
                    assert.equal(part.orientation, source.orientation);
                    assertValidOffset(G, source, part, Math.abs(distance));
                    if (index === 2 && distance === 1 && corner === 'round') {
                        // 18-wide rectangle minus a triangular notch, rounded at its tip.
                        const expected = 18 * (18 - Math.SQRT2) - 81 + 1 - Math.PI / 4;
                        assert.ok(Math.abs(part.signed_area() - expected) < 1e-6);
                    }
                }
            }
    }
    if (!process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON) return;
    // Straight input has no collapsed arcs to repair. The optional repair in
    // MiniCAD can remove valid straight edges on concave polygons.
    const script = [
        'import json,sys',
        'from app.core.geometry.contour_model import Contour, ContourError',
        'from app.core.geometry.contours import offset_contour',
        'for pts,d,k in json.loads(sys.argv[1]):',
        ' c=Contour(tuple((*p,0) for p in pts),True)',
        ' try: parts=offset_contour(c,abs(d),"inside" if d>0 else "outside",corner=k,repair_collapsed_arcs=False)',
        ' except ContourError as e:',
        '  if "collapsed to zero-length geometry" not in str(e): raise',
        '  parts=[]',
        ' print(json.dumps([p.vertices for p in parts]))',
    ].join('\n');
    const { stdout } = await promisify(execFile)(
        process.env.CADCAM_MINICAD_PYTHON,
        ['-B', '-c', script, JSON.stringify(jobs.map((j) => [j.points, j.distance, j.corner]))],
        { cwd: process.env.CADCAM_MINICAD_SOURCE },
    );
    const native = stdout
        .trim()
        .split(/\r?\n/)
        .map((row) => JSON.parse(row));
    assert.equal(native.length, jobs.length);
    for (const [i, job] of jobs.entries()) {
        const reference = native[i].map((v) => new G.Contour(v, true));
        const area = (parts) => parts.reduce((sum, c) => sum + Math.abs(c.signed_area()), 0);
        // A zero-width neck can be represented by a doubled edge or two loops.
        if (Math.abs(area(reference) - area(job.parts)) < 1e-5) continue;
        assert.equal(job.corner, 'cut');
        const original = [...new G.Contour(polygon(job.points).vertices, true).segments()];
        // Never accept a collapsed miter or one crossing the opposite wall.
        assert.ok(
            area(reference) < 1e-6 ||
                reference.some((c) =>
                    [...c.segments()].some((s) =>
                        original.some((edge) => G.segment_distance(s, edge) < Math.abs(job.distance) - 1e-5),
                    ),
                ),
        );
    }
});

for (const { name, points, distance, inward, count } of offsetCases) {
    for (const corner of ['cut', 'round']) {
        for (const reverse of [false, true]) {
            test(`Offset ${name} (${corner}, ${reverse ? 'CW' : 'CCW'})`, async () => {
                const { Geometry: G } = await import(port + 'geometry/geometry.js');
                const ui = await browserPort();
                const original = polygon(reverse ? [...points].reverse() : points);
                const source = new G.Contour(original.vertices, true);
                ui.load([original]);
                const before = ui.document();
                ui.tool('Offset');
                ui.element('value').value = String(distance);
                ui.element('offset-corner').value = corner;
                ui.element('copy').checked = false;
                ui.element('offset-side').value = inward ? 'inside' : 'outside';
                ui.points([[5, 0]]);
                const after = ui.document();
                if (count === 0) {
                    assert.match(ui.element('status').textContent, /Offset collapses the contour/);
                    assert.deepEqual(after, before);
                    return;
                }
                assert.equal(after.entities.length, count, ui.element('status').textContent);
                for (const entity of after.entities) {
                    const result = new G.Contour(entity.vertices, entity.closed);
                    assert.equal(result.closed, true);
                    assert.equal(result.orientation, source.orientation);
                    assertValidOffset(G, source, result, distance);
                    if (corner === 'cut') {
                        const expectedArea = count === 2 ? 49 : 169;
                        assert.ok(Math.abs(Math.abs(result.signed_area()) - expectedArea) < 1e-8);
                        assert.equal(result.vertices.length, 4);
                    }
                }
                ui.click('undo');
                assert.deepEqual(ui.document(), before);
                ui.click('redo');
                assert.deepEqual(ui.document(), after);
            });
        }
    }
}

test('Join currently bridges distant aligned straight ends (MiniCAD-compatible characterization)', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [10, 0]), line([1000, 0], [1010, 0])]);
    ui.click('all');
    ui.tool('Join');
    assert.equal(ui.document().entities.length, 1);
    assert.deepEqual(linePoints(ui.document().entities[0]), [
        [0, 0],
        [10, 0],
        [1000, 0],
        [1010, 0],
    ]);
});

test('offset retains exact arcs and traversal on open and mixed closed contours', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const arc = new G.Contour([
        [-5, 0, 1],
        [5, 0, 0],
    ]);
    const halfDisk = new G.Contour(
        [
            [0, 0, 0],
            [10, 0, 1],
        ],
        true,
    );
    for (const mode of ['cut', 'round']) {
        for (const reverse of [false, true]) {
            for (const signed of [-1, 1]) {
                const c = reverse ? arc.reversed() : arc;
                const d = reverse ? -signed : signed;
                const [result] = G.offset_contour(c, d, mode);
                assert.equal(result.closed, false);
                const [segment] = result.segments();
                const geometry = G.arc_from_bulge(segment.start, segment.end, segment.bulge);
                assert.ok(G.dist(geometry.center, [0, 0]) < 1e-8);
                assert.ok(Math.abs(geometry.radius - (5 - signed)) < 1e-8);
                assert.ok(Math.abs(geometry.sweep - (reverse ? -Math.PI : Math.PI)) < 1e-8);
                assertValidOffset(G, c, result, 1);
                const mixed = reverse ? halfDisk.reversed() : halfDisk;
                const [part] = G.offset_contour(mixed, d, mode);
                assert.equal(part.closed, true);
                assert.equal(part.orientation, mixed.orientation);
                assert.ok([...part.segments()].some((edge) => Math.abs(edge.bulge) > 0));
                assertValidOffset(G, mixed, part, 1);
            }
        }
    }
});

test('open offset preserves cut and round corner modes and both sides', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const c = new G.Contour([
        [0, 0, 0],
        [10, 0, 0],
        [10, 10, 0],
    ]);
    for (const reverse of [false, true]) {
        const source = reverse ? c.reversed() : c;
        for (const mode of ['cut', 'round']) {
            const [inner] = G.offset_contour(source, reverse ? -1 : 1, mode);
            assert.equal(inner.closed, false);
            assert.equal(inner.length(), 18);
            assertValidOffset(G, source, inner, 1);
            const [outer] = G.offset_contour(source, reverse ? 1 : -1, mode);
            assert.equal(outer.closed, false);
            assert.ok(Math.abs(outer.length() - (mode === 'cut' ? 22 : 20 + Math.PI / 2)) < 1e-8);
            assert.equal([...outer.segments()].filter((edge) => edge.bulge !== 0).length, mode === 'round' ? 1 : 0);
            assertValidOffset(G, source, outer, 1);
        }
    }
});

test('offset removes collapsed corner arcs instead of rejecting a surviving contour', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const b = Math.tan(Math.PI / 8);
    const c = new G.Contour(
        [
            [0, 0, 0],
            [10, 0, b],
            [12, 2, 0],
            [12, 8, b],
            [10, 10, 0],
            [0, 10, b],
            [-2, 8, 0],
            [-2, 2, b],
        ],
        true,
    );
    for (const mode of ['cut', 'round']) {
        const [result] = G.offset_contour(c, 3, mode);
        assert.equal(result.vertices.length, 4);
        assert.ok(Math.abs(result.signed_area() - 32) < 1e-8);
        assertValidOffset(G, c, result, 3);
    }
});

test('split offset copy is one undo operation and bulges round-trip in DXF', async () => {
    const ui = await browserPort();
    ui.load([polygon(offsetCases[1].points)]);
    const before = ui.document();
    ui.tool('Offset');
    ui.element('value').value = '1.5';
    ui.element('offset-corner').value = 'round';
    ui.element('copy').checked = true;
    ui.element('offset-side').value = 'inside';
    ui.points([[5, 0]]);
    const after = ui.document();
    assert.equal(after.entities.length, 3);
    assert.deepEqual(after.entities[0], before.entities[0]);
    assert.ok(after.entities.slice(1).every((e) => e.vertices.some((v) => v[2] !== 0)));
    ui.click('undo');
    assert.deepEqual(ui.document(), before);
    ui.click('redo');
    assert.deepEqual(ui.document(), after);
    const source = ui.exportDXF();
    ui.openDXF(source);
    assert.deepEqual(
        ui.document().entities.map(({ vertices, closed, layer }) => ({ vertices, closed, layer })),
        after.entities.map(({ vertices, closed, layer }) => ({ vertices, closed, layer })),
    );
    assert.equal(ui.exportDXF(), source);
});

test('offset at exact neck collapse produces two separate contours', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const c = new G.Contour(polygon(offsetCases[1].points).vertices, true);
    for (const mode of ['cut', 'round']) {
        const result = G.offset_contour(c, 1, mode);
        assert.equal(result.length, 2);
        for (const part of result) assertValidOffset(G, c, part, 1);
        for (const a of result[0].segments()) {
            for (const b of result[1].segments()) assert.ok(G.segment_distance(a, b) > G.TOL);
        }
    }
});

test('Offset Both uses independent distances and a single undo step', async () => {
    const ui = await browserPort();
    ui.load([line([0, 0], [30, 0])]);
    const before = ui.document();
    ui.tool('Offset');
    ui.element('offset-side').value = 'both';
    ui.element('value').value = '2';
    ui.element('offset-right-distance').value = '4';
    ui.element('copy').checked = false;
    ui.points([[10, 0]]);
    assert.deepEqual(
        ui.document().entities.map((e) => e.vertices[0][1]),
        [2, -4],
    );
    ui.click('undo');
    assert.deepEqual(ui.document(), before);
});

test('Offset uses the explicit side for arcs and circles in either orientation', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const ui = await browserPort();
    const arc = new G.Contour([
        [-5, 0, 1],
        [5, 0, 0],
    ]);
    const circle = G.circle_contour([0, 0], 5);
    for (const [kind, original] of [
        ['arc', arc],
        ['circle', circle],
    ]) {
        for (const source of [original, original.reversed()]) {
            ui.load([{ kind, vertices: source.vertices, closed: source.closed, layer: '0' }]);
            ui.tool('Offset');
            ui.element('value').value = '1';
            ui.element('offset-side').value = kind === 'circle' ? 'inside' : source === original ? 'left' : 'right';
            ui.points([[3, -4]]);
            const after = ui.document().entities;
            assert.equal(after.length, 2, ui.element('status').textContent);
            const [segment] = new G.Contour(after[1].vertices, after[1].closed).segments();
            const r = G.arc_from_bulge(segment.start, segment.end, segment.bulge).radius;
            assert.ok(Math.abs(r - 4) < 1e-8, `${kind}: expected inward radius 4, got ${r}`);
        }
    }
});

test(
    'topology of round offset regressions agrees with native MiniCAD',
    { skip: !process.env.CADCAM_MINICAD_SOURCE || !process.env.CADCAM_MINICAD_PYTHON },
    async () => {
        const { Geometry: G } = await import(port + 'geometry/geometry.js');
        const script = [
            'import json, sys',
            'from app.core.geometry.contour_model import Contour',
            'from app.core.geometry.contours import offset_contour',
            'cases = json.loads(sys.argv[1])',
            'result = [offset_contour(Contour(tuple((*p,0) for p in case["points"]),True),case["distance"],"inside" if case["inward"] else "outside",corner="round") for case in cases]',
            'print(json.dumps([[c.vertices for c in parts] for parts in result]))',
        ].join('\n');
        const { stdout } = await promisify(execFile)(
            process.env.CADCAM_MINICAD_PYTHON,
            ['-B', '-c', script, JSON.stringify(offsetCases)],
            { cwd: path.resolve(process.env.CADCAM_MINICAD_SOURCE) },
        );
        const expected = JSON.parse(stdout);
        for (const [index, item] of offsetCases.entries()) {
            const source = new G.Contour(polygon(item.points).vertices, true);
            const native = expected[index];
            assert.equal(native.length, item.count, item.name);
            if (!item.count) {
                assert.throws(() => G.offset_contour(source, item.distance, 'round'), /Offset collapses the contour/);
                continue;
            }
            const result = G.offset_contour(source, item.inward ? item.distance : -item.distance, 'round');
            assert.equal(result.length, native.length, item.name);
            const areas = (parts) => parts.map((part) => Math.abs(part.signed_area())).sort((a, b) => a - b);
            const expectedAreas = areas(native.map((vertices) => new G.Contour(vertices, true)));
            areas(result).forEach((area, i) => assert.ok(Math.abs(area - expectedAreas[i]) < 1e-4, item.name));
        }
    },
);

test('Offset reports when Cut requires Round fallback but not for a normal cut', async () => {
    const ui = await browserPort();
    const b = Math.tan(Math.PI / 8);
    const rounded = {
        kind: 'polyline',
        closed: true,
        layer: '0',
        vertices: [
            [0, 0, 0],
            [10, 0, b],
            [12, 2, 0],
            [12, 8, b],
            [10, 10, 0],
            [0, 10, b],
            [-2, 8, 0],
            [-2, 2, b],
        ],
    };
    ui.load([rounded]);
    ui.tool('Offset');
    ui.element('value').value = '3';
    ui.element('offset-corner').value = 'cut';
    ui.element('offset-side').value = 'inside';
    ui.points([[5, 0]]);
    assert.equal(ui.document().entities.length, 2);
    assert.match(ui.element('status').textContent, /Round.*Cut/);
    // Straight-edged L: arms collapse in Cut, but the concave Round
    // corner can still enclose a small region. This is the other fallback
    // path (all raw supports existed; no valid cut contour survived).
    const lShape = polygon([
        [0, 0],
        [10, 0],
        [10, 2],
        [2, 2],
        [2, 10],
        [0, 10],
    ]);
    ui.load([lShape]);
    ui.tool('Offset');
    ui.element('value').value = '1.1';
    ui.element('offset-corner').value = 'cut';
    ui.element('offset-side').value = 'inside';
    ui.points([[5, 0]]);
    assert.equal(ui.document().entities.length, 2);
    assert.ok(ui.document().entities[1].vertices.some((v) => v[2] !== 0));
    assert.match(ui.element('status').textContent, /Round.*Cut/);
    ui.load([square(0, 20)]);
    ui.tool('Offset');
    ui.element('value').value = '3';
    ui.element('offset-corner').value = 'cut';
    ui.element('offset-side').value = 'inside';
    ui.points([[5, 0]]);
    assert.equal(ui.document().entities.length, 2);
    assert.equal(ui.element('status').textContent, 'Offset created');
});

test('open self-intersecting contours yield only verified offset chains', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const original = new G.Contour([
        [0, 0, 0],
        [12, 12, 0],
        [0, 12, 0],
        [10, 0, 0],
    ]);
    const sourceEdges = [...original.segments()];
    assert.equal(G.segment_intersections(sourceEdges[0], sourceEdges[2]).length, 1);
    for (const mode of ['cut', 'round']) {
        for (const source of [original, original.reversed()]) {
            for (const signed of [-0.5, 0.5]) {
                const result = G.offset_contour(source, signed, mode);
                assert.ok(result.length >= 2, 'crossing must split the offset');
                for (const part of result) assertValidOffset(G, source, part, Math.abs(signed));
                for (let i = 0; i < result.length; i++) {
                    for (let j = i + 1; j < result.length; j++) {
                        for (const a of result[i].segments()) {
                            for (const b of result[j].segments()) assert.ok(G.segment_distance(a, b) > G.TOL);
                        }
                    }
                }
            }
        }
        const closed = new G.Contour(original.vertices, true);
        assert.throws(() => G.offset_contour(closed, 0.5, mode), /The contour must not intersect itself/);
    }
});

test('offset broad-phase index agrees with brute-force inclusive box queries', async () => {
    const { BoundsIndex, expandedBounds } = await import(port + 'geometry/spatial-index.js');
    let seed = 193601;
    const random = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 2 ** 32;
    };
    const boxes = [
        [-1e6, -2, 1e6, 2],
        [0, 0, 0, 0],
        [10, 10, 10, 10],
        ...Array.from({ length: 256 }, () => {
            const x = random() * 200 - 100,
                y = random() * 200 - 100;
            return [x, y, x + random() * 30, y + random() * 30];
        }),
    ];
    const tree = new BoundsIndex(boxes);
    const brute = ([x0, y0, x1, y1]) =>
        boxes.flatMap(([a, b, c, d], i) => (a <= x1 && b <= y1 && c >= x0 && d >= y0 ? [i] : []));
    for (const box of [
        [0, 0, 0, 0],
        [10, 10, 10, 10],
        [0, 0, Infinity, 0],
        [-Infinity, -Infinity, Infinity, Infinity],
        ...boxes.map((b) => expandedBounds(b, 0.4)),
    ]) {
        const expected = brute(box);
        assert.deepEqual(tree.query(box), expected);
        assert.equal(
            tree.some(box, (i) => i % 2 === 0),
            expected.some((i) => i % 2 === 0),
        );
        assert.equal(
            tree.some(box, () => false),
            false,
        );
    }
    assert.deepEqual(new BoundsIndex([]).query([0, 0, 10, 10]), []);
});

test('indexed offset validates existing drawing template contours in both corner modes', async () => {
    const { Geometry: G } = await import(port + 'geometry/geometry.js');
    const { readFileSync } = require('node:fs');
    let count = 0;
    for (const name of ['plate-with-holes', 'slot-plate', 'plate', 'plate-with-hole-grid', 'flange-2d']) {
        const recipe = JSON.parse(
            readFileSync(path.join(__dirname, '../templates', name, 'golden.json'), 'utf8'),
        ).recipe;
        for (const action of recipe.actions) {
            let source;
            if (action.op === 'rectangle') {
                const [x0, y0] = action.start,
                    [x1, y1] = action.end;
                source = new G.Contour(
                    [
                        [x0, y0, 0],
                        [x1, y0, 0],
                        [x1, y1, 0],
                        [x0, y1, 0],
                    ],
                    true,
                );
            } else if (action.op === 'circle') source = G.circle_contour(action.center, action.radius);
            else if (action.op === 'lwpolyline' && action.closed) source = new G.Contour(action.vertices, true);
            else continue;
            count++;
            for (const corner of ['cut', 'round']) {
                for (const distance of [-0.5, 0.5]) {
                    const [result, ...others] = G.offset_contour(source, distance, corner);
                    assert.equal(others.length, 0, name);
                    assert.equal(result.closed, true, name);
                    assertValidOffset(G, source, result, Math.abs(distance));
                    assert.ok(
                        distance > 0
                            ? Math.abs(result.signed_area()) < Math.abs(source.signed_area())
                            : Math.abs(result.signed_area()) > Math.abs(source.signed_area()),
                        name,
                    );
                }
            }
        }
    }
    assert.ok(count >= 20);
});
