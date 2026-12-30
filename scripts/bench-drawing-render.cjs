// CPU-side Canvas2D submission benchmark (no GPU or browser required).
const { performance } = require('node:perf_hooks');
require('./register-ts-source-loader.cjs');

async function fixture(count) {
    const port = '../src/recipeEditor/drawing-editor/';
    const { createRenderer } = await import(port + 'rendering/renderer.js');
    const { createEntityGeometry } = await import(port + 'document/entities.js');
    const { createDrawingStore } = await import(port + 'document/document-store.js');
    const store = createDrawingStore();
    const entities = createEntityGeometry({ measureLine: (text, height) => text.length * height });
    const data = store.document;
    data.entities = Array.from({ length: count }, (_, id) => ({
        id: id + 1,
        kind: 'line',
        layer: '0',
        closed: false,
        vertices: [
            [id * 10, 0, 0],
            [id * 10 + 3, 5, 0],
        ],
    }));
    store.load(data);
    let strokes = 0;
    const context = {
        save() {},
        restore() {},
        clearRect() {},
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {
            strokes++;
        },
        setLineDash() {},
        fillText() {},
    };
    const viewport = {
        width: 800,
        height: 600,
        zoom: 4,
        ox: 400,
        oy: 300,
        screen: ([x, y]) => [viewport.ox + x * viewport.zoom, viewport.oy - y * viewport.zoom],
        world: ([x, y]) => [(x - viewport.ox) / viewport.zoom, (viewport.oy - y) / viewport.zoom],
    };
    const renderer = createRenderer({
        context,
        store,
        viewport,
        nativeView: { sync: () => undefined },
        entities,
        getMode: () => 'Select',
        getGridStep: () => 10,
        getDefaultGridStep: () => 10,
        getGridVisible: () => false,
    });
    return {
        renderer,
        store,
        viewport,
        context,
        reset: () => {
            strokes = 0;
        },
        strokes: () => strokes,
    };
}
async function main() {
    for (const count of [1000, 10000, 50000]) {
        const f = await fixture(count);
        let start = performance.now();
        f.renderer.render();
        const cold = performance.now() - start;
        f.reset();
        const times = [];
        for (let i = 0; i < 10; i++) {
            f.viewport.ox = 400 + i;
            start = performance.now();
            f.renderer.render();
            times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        const strokesPerFrame = f.strokes() / 10;
        const edit = [],
            afterEdit = [],
            undo = [],
            afterUndo = [];
        const entity = () => f.store.find(1);
        for (let i = 0; i < 7; i++) {
            start = performance.now();
            f.store.change(() => (entity().vertices[0][1] += 1), [1]);
            edit.push(performance.now() - start);
            start = performance.now();
            f.renderer.render();
            afterEdit.push(performance.now() - start);
            start = performance.now();
            f.store.travel(true);
            undo.push(performance.now() - start);
            start = performance.now();
            f.renderer.render();
            afterUndo.push(performance.now() - start);
        }
        const median = (values) => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(3);
        console.log(
            JSON.stringify({
                count,
                coldMs: +cold.toFixed(3),
                medianMs: +times[5].toFixed(3),
                strokesPerFrame,
                editMs: median(edit),
                afterEditMs: median(afterEdit),
                undoMs: median(undo),
                afterUndoMs: median(afterUndo),
            }),
        );
    }
}
module.exports = { fixture };
if (require.main === module)
    main().catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
