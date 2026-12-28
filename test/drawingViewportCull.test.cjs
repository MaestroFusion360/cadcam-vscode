const assert = require('node:assert/strict');
const { test } = require('node:test');
const { fixture } = require('../scripts/bench-drawing-render.cjs');

test('render culls offscreen geometry but keeps boundary geometry and infinite lines', async () => {
    const f = await fixture(1000);
    f.renderer.render();
    assert.ok(f.strokes() < 30, 'offscreen line segments must not be submitted');
    f.store.change(() => {
        f.store.put(
            {
                kind: 'line',
                closed: false,
                vertices: [
                    [100, 0, 0],
                    [102, 10, 0],
                ],
            },
            '0',
        );
        f.store.put({ kind: 'xline', p: [10000, 0], direction: [1, 0] }, '0');
    });
    f.reset();
    f.renderer.render();
    const after = f.strokes();
    f.store.change(() => {
        f.store.remove(
            f.store
                .entities()
                .slice(-2)
                .map((e) => e.id),
        );
    });
    f.reset();
    f.renderer.render();
    assert.equal(after, f.strokes() + 2);
    f.viewport.ox = -4000;
    f.reset();
    f.renderer.render();
    assert.ok(f.strokes() > 10 && f.strokes() < 30);
});

test('local edits and history update only changed geometry without reindexing the document', async () => {
    const f = await fixture(50000);
    f.renderer.render();
    const untouched = f.store.find(25000);
    const source = f.store.find(1);
    const before = f.strokes();
    f.store.markSaved();
    f.store.change(() => {
        source.vertices[0][0] += 10000;
        source.vertices[1][0] += 10000;
    }, [source.id]);
    assert.equal(f.store.getHistoryState().undo.at(-1).changes.length, 1);
    assert.equal(f.store.dirty, true);
    f.reset();
    f.renderer.render();
    assert.equal(f.strokes(), before - 1);
    f.store.travel(true);
    assert.equal(f.store.dirty, false);
    assert.equal(f.store.find(25000), untouched);
    f.reset();
    f.renderer.render();
    assert.equal(f.strokes(), before);
    f.store.travel(false);
    f.reset();
    f.renderer.render();
    assert.equal(f.strokes(), before - 1);
    f.store.change(() => {
        const moved = f.store.find(50000);
        moved.vertices = [
            [0, 0, 0],
            [3, 5, 0],
        ];
    }, [50000]);
    f.reset();
    f.renderer.render();
    assert.equal(f.strokes(), before);
});
