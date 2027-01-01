const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync, readFileSync } = require('node:fs');
const fs = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { inspectModel } = require('../out/technology/modelInspection');
const { matchTop } = require('../out/technology/topContours');

let k, inspectStep, inspectShape;
const p = (x = 0, y = 0, z = 0) => ({ x, y, z });
const box = () => k.makeBoxFromCorners(p(-20, -20, 0), p(20, 20, 10));
const bore = (radius, z) => k.translate(k.makeCylinder(radius, 15), 0, 0, z);
const close = (a, b) => assert.ok(Math.abs(a - b) <= 1e-7, a + ' != ' + b);
const bytes = (file) => Uint8Array.from(readFileSync(file)).buffer;
before(async () => {
    const { OcctKernel } = await import('occt-wasm');
    k = await OcctKernel.init();
    ({ inspectStep, inspectShape } = await import('../out/afr/index.mjs'));
});
after(() => k?.[Symbol.dispose]());

test('a raised island, flat bottom and outside point give different heights without projections', () => {
    const island = k.translate(k.makeBox(20, 18, 4), -10, -9, 10);
    const part = k.cut(k.fuse(box(), island), bore(4, 11));
    const count = k.shapeCount;
    const map = inspectShape(k, part, {
        points: [
            [0, 0],
            [6, 0],
            [12, 0],
            [35, 0],
        ],
    });
    assert.equal(k.shapeCount, count);
    assert.deepEqual(
        map.samples.map((s) => s.z),
        [11, 14, 10, null],
    );
    assert.deepEqual(
        map.regions.map((r) => r.z),
        [14, 11, 10, 0],
    );
    assert.deepEqual(
        map.regions.map((r) => r.inner.length),
        [1, 0, 1, 0],
    );
    const boss = map.features.find((f) => f.type === 'boss');
    const hole = map.features.find((f) => f.type === 'hole');
    assert.equal(boss.depth, 4);
    assert.equal(boss.contour, map.regions[2].inner[0]);
    assert.equal(boss.oppositeContour, map.regions[0].outer);
    assert.equal(map.ledges.length, 0);
    assert.deepEqual(boss.related, [hole.id]);
    assert.equal(hole.diameter, 8);
    assert.equal(hole.depth, 3);
    assert.equal(hole.oppositeContour, map.regions[1].outer);
    assert.deepEqual(inspectShape(k, part).features, map.features);
    assert.ok(map.contours.every((c) => c.ordered));
    assert.throws(() => inspectShape(k, part, { points: [[NaN, 0]] }), /finite/);
});

test('coaxial steps survive changing the axis, translation, STEP units and export order', async () => {
    const shape = k.cut(k.cut(box(), bore(3, -1)), bore(6, 7));
    const transformed = k.rotate(k.translate(shape, 12, 8, -2), { point: p(), direction: p(1, 1, 1) }, Math.PI * 0.8);
    for (const result of [
        inspectShape(k, transformed),
        inspectShape(k, k.cut(k.cut(box(), bore(6, 7)), bore(3, -1))),
        await inspectStep(new TextEncoder().encode(k.exportStep(shape, { unit: 'inch' })).buffer),
    ]) {
        assert.equal(result.features.length, 2);
        const outer = result.features.find((f) => f.subtype === 'stepped'),
            inner = result.features.find((f) => f.through);
        close(outer.diameter, 12);
        close(outer.depth, 3);
        close(inner.diameter, 6);
        close(inner.depth, 7);
        assert.deepEqual(outer.related, [inner.id]);
    }
    const cone = k.translate(k.makeCone(3, 8, 5), 0, 0, 7);
    const [opening] = inspectShape(k, k.cut(k.cut(box(), bore(3, -1)), cone)).features;
    close(opening.conicalEntry.depth, 3);
    assert.deepEqual(opening.conicalEntry.interpretations, ['countersink', 'chamfer']);
});

test('overlapping cuts are not independent round holes, external cylinder is not a bore', () => {
    const part = k.cut(box(), k.fuse(bore(4, 3), k.translate(bore(4, 3), 5, 0, 0)));
    const map = inspectShape(k, part);
    assert.ok(!map.features.some((f) => f.type === 'hole'));
    assert.ok(map.unresolved.length);
    const shaft = inspectShape(k, k.makeCylinder(8, 20));
    assert.equal(shaft.features.length, 0);
    assert.equal(shaft.profiles.segments[0].side, 'external');
    assert.equal(shaft.profiles.grooves.length, 0);
    const sphere = inspectShape(k, k.makeSphere(3), {
        points: [
            [0, 0],
            [2, 0],
        ],
    });
    assert.equal(sphere.regions.length, 0);
    close(sphere.samples[1].z, Math.sqrt(5));
});

test('open ledges, closed pockets and round ended slots', () => {
    const open = inspectShape(k, k.cut(box(), k.makeBoxFromCorners(p(-6, -5, 6), p(6, 22, 12))));
    assert.ok(open.ledges.some((l) => l.depth === 4 && l.frame.z.z === 1 && l.openEdges.length === 1));
    assert.equal(open.features.length, 0);
    const pocket = inspectShape(k, k.cut(box(), k.makeBoxFromCorners(p(-4, -2, 7), p(4, 2, 11))));
    assert.equal(pocket.features[0].type, 'pocket');
    close(pocket.features[0].depth, 3);
    const wire = k.makeWire([
        k.makeLineEdge(p(-5, -2, 5), p(5, -2, 5)),
        k.makeArcEdge(p(5, -2, 5), p(7, 0, 5), p(5, 2, 5)),
        k.makeLineEdge(p(5, 2, 5), p(-5, 2, 5)),
        k.makeArcEdge(p(-5, 2, 5), p(-7, 0, 5), p(-5, -2, 5)),
    ]);
    const slot = k.cut(box(), k.extrude(k.makeFace(wire), 0, 0, 10));
    const [feature] = inspectShape(k, slot).features;
    assert.equal(feature.type, 'slot');
    close(feature.width, 4);
    close(feature.length, 14);
    close(feature.depth, 5);
});

test('R2 bottom fillets are measured as tangent transitions but currently leave the pocket unresolved', () => {
    const sharp = k.cut(box(), k.makeBoxFromCorners(p(-8, -6, 4), p(8, 6, 12)));
    const sharpMap = inspectShape(k, sharp);
    assert.equal(sharpMap.features.length, 1);
    assert.equal(sharpMap.features[0].type, 'pocket');
    assert.equal(sharpMap.features[0].subtype, 'closed');
    close(sharpMap.features[0].depth, 6);

    const solid = k.getSubShapes(sharp, 'solid')[0];
    const bottom = k.getSubShapes(solid, 'edge').filter((edge) => {
        const curve = k.curveData(edge);
        const start = k.curvePointAtParam(edge, curve.first);
        const end = k.curvePointAtParam(edge, curve.last);
        return Math.abs(start.z - 4) < 1e-7 && Math.abs(end.z - 4) < 1e-7;
    });
    assert.equal(bottom.length, 4);
    const roundedMap = inspectShape(k, k.fillet(solid, bottom, 2));
    // Current behavior: no guessed pocket; the four constant-radius transitions
    // are measured, and the pocket is left unresolved until fillet-aware
    // recognition is designed and approved separately.
    assert.equal(roundedMap.features.length, 0);
    assert.equal(
        roundedMap.transitions.filter((t) => t.type === 'tangentRadius' && Math.abs(t.radius - 2) <= 1e-7).length,
        4,
    );
    assert.ok(roundedMap.unresolved.some((face) => face.kind === 'cylinder' && face.reason === 'noVerifiedFeature'));
    assert.ok(roundedMap.unresolved.length > sharpMap.unresolved.length);
});

test('curved slot requires concentric sides and two semicircular end caps', () => {
    const q = (x, y) => p(x, y, 5),
        r = Math.sqrt(2);
    const arc = k.makeWire([
        k.makeArcEdge(q(12, 0), q(6 * r, 6 * r), q(0, 12)),
        k.makeArcEdge(q(0, 12), q(-2, 10), q(0, 8)),
        k.makeArcEdge(q(0, 8), q(4 * r, 4 * r), q(8, 0)),
        k.makeArcEdge(q(8, 0), q(10, -2), q(12, 0)),
    ]);
    const c = k.cut(box(), k.extrude(k.makeFace(arc), 0, 0, 10));
    const [slot] = inspectShape(k, c).features;
    assert.equal(slot.subtype, 'curved');
    close(slot.pathRadius, 10);
    close(slot.sweep, Math.PI / 2);
    close(slot.width, 4);
});

test('two supports distinguish a measurable bevel or radius from an ordinary box', () => {
    const base = box(),
        edge = k.getSubShapes(base, 'edge')[0];
    assert.deepEqual(inspectShape(k, base).transitions, []);
    const [bevel] = inspectShape(k, k.chamfer(base, [edge], 3)).transitions;
    assert.deepEqual(bevel.offsets, [3, 3]);
    const [blend] = inspectShape(k, k.fillet(base, [edge], 3)).transitions;
    close(blend.radius, 3);
    assert.equal(blend.supportFaces.length, 2);
});

test('full revolved profiles distinguish axial, external and internal grooves', () => {
    const outside = k.cut(
        k.makeCylinder(10, 20),
        k.cut(k.translate(k.makeCylinder(11, 5), 0, 0, 5), k.makeCylinder(7, 20)),
    );
    const inside = k.cut(k.makeCylinder(20, 12), k.fuse(bore(5, -1), k.translate(k.makeCylinder(7, 3), 0, 0, 4)));
    const axial = k.cut(box(), k.cut(bore(10, 6), bore(7, 5)));
    for (const [shape, side, width, depth] of [
        [outside, 'external', 5, 3],
        [inside, 'internal', 3, 2],
        [axial, 'axial', 3, 4],
    ]) {
        const { grooves } = inspectShape(k, shape).profiles;
        assert.equal(grooves.length, 1);
        assert.equal(grooves[0].side, side);
        close(grooves[0].width, width);
        close(grooves[0].depth, depth);
    }
});

test('STEP worker returns map by default, supports topology, and never treats STL as a B-Rep', async () => {
    const run = async () => ({ status: 'ok', files: [], steps: [] });
    const settings = { workspaceFolder: process.cwd() };
    const source = 'examples/fusion_sample.step';
    const result = await inspectModel({ source }, settings, run);
    assert.equal(result.heightMap.units, 'mm');
    assert.ok(result.heightMap.regions.length && result.heightMap.contours.length);
    assert.equal(result.heightMap.topology, undefined);
    const detailed = await inspectModel({ source, includeTopology: true }, settings, run);
    assert.ok(detailed.heightMap.topology?.faces.length || detailed.heightMap.reportId);
    assert.equal((await inspectModel({ source: 'part.stl' }, settings, run)).heightMap, undefined);
    await assert.rejects(inspectModel({ source: 'part.stl', heightPoints: [[1, 2]] }, settings, run), /STEP/);
    await assert.rejects(inspectModel({ source, heightPoints: [[1]] }, settings, run), /heightPoints/);
    await assert.rejects(inspectModel({ source }, settings, run, AbortSignal.abort()), /abort/i);
});

test('batch CLI isolates malformed STEP and keeps JSON parseable', async () => {
    const source = 'examples/fusion_sample.step';
    const r = spawnSync(process.execPath, ['out/afr/cli.mjs'], {
        input: JSON.stringify([{ source: 'package.json' }, { source }]),
        encoding: 'utf8',
    });
    assert.equal(r.status, 1);
    const [bad, good] = JSON.parse(r.stdout);
    assert.match(bad.error, /STEP/);
    assert.ok(good.topology.faces.length);
    await assert.rejects(inspectStep(new TextEncoder().encode('ISO-10303-21;DATA;ENDSEC;END-ISO-10303-21;').buffer));
});

test('TOP matching checks the complete geometry and refuses ambiguous groups', async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'afr-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const path = join(dir, 'TOP.dxf');
    const map = inspectShape(k, k.cut(box(), bore(3, 5)));
    const details = [{ layer: '3D_TOP', closed: true, handles: ['A'] }];
    const dxf = (x) =>
        [
            '0',
            'SECTION',
            '2',
            'ENTITIES',
            '0',
            'CIRCLE',
            '5',
            'A',
            '10',
            x,
            '20',
            0,
            '40',
            3,
            '0',
            'ENDSEC',
            '0',
            'EOF',
            '',
        ].join('\n');
    await fs.writeFile(path, dxf(1));
    assert.ok((await matchTop(map, path, details)).every((c) => !c.handles));
    await fs.writeFile(path, dxf(0));
    const match = (await matchTop(map, path, details)).find((c) => c.contour === map.features[0].contour);
    assert.deepEqual(match.handles, ['A']);
    assert.ok((await matchTop(map, path, details.concat(details))).every((c) => !c.handles));
});

const primer = 'tmp/PRIMER/PRIMER.stp';
test('local ASCON PRIMER import keeps R10, bevel, boss and seven recesses', { skip: !existsSync(primer) }, async () => {
    const r = await inspectStep(bytes(primer), {
        points: [
            [0, 0],
            [16, 0],
            [45, 0],
            [55, 0],
        ],
    });
    assert.deepEqual(
        r.samples.map((s) => s.z),
        [-5, 0, -10, null],
    );
    assert.deepEqual(
        r.regions.map((f) => f.z),
        [0, -5, -10, -20],
    );
    const profile = r.contours.find((c) => c.id === r.regions[0].outer);
    assert.equal(profile.segments.length, 6);
    assert.equal(profile.segments.find((s) => s.kind === 'arc').radius, 10);
    assert.equal(r.features.find((f) => f.diameter === 30).depth, 5);
    assert.equal(
        r.features.filter((f) => f.subtype === 'conicalBottom' && f.diameter === 5 && f.depth === 12).length,
        6,
    );
    assert.equal(r.features.find((f) => f.type === 'boss').depth, 10);
    assert.equal(r.ledges.length, 0);
    assert.equal(r.transitions.find((t) => t.type === 'tangentRadius').radius, 10);
    const bevel = r.transitions.find((t) => t.type === 'planarBevel');
    close(bevel.offsets[0], 10);
    close(bevel.offsets[1], 10);
});
