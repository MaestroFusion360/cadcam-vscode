// Reproducible, dependency-free benchmark; no wall-clock assertions in CI.
// Usage: node scripts/bench-drawing-offset.cjs [segment counts...]
const { performance } = require('node:perf_hooks');
require('./register-ts-source-loader.cjs');

async function main() {
    const { Geometry: G } = await import('../src/recipeEditor/drawing-editor/geometry/geometry.js');
    const counts = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [100, 200, 400];
    if (counts.some((n) => !Number.isInteger(n) || n < 3)) throw Error('Use integer segment counts >= 3');
    const contour = (n, mixed) =>
        new G.Contour(
            Array.from({ length: n }, (_, i) => {
                const angle = (2 * Math.PI * i) / n;
                const radius = mixed ? 100 + 8 * Math.sin(5 * angle) : 100;
                return [radius * Math.cos(angle), radius * Math.sin(angle), mixed && i % 3 === 0 ? 0.02 : 0];
            }),
            true,
        );
    console.log(`Node ${process.version}; outward offset 0.4 units; one measured run per case`);
    for (const mixed of [false, true]) {
        for (const mode of ['cut', 'round']) {
            G.offset_contour(contour(32, mixed), -0.4, mode); // warmup
            for (const n of counts) {
                const source = contour(n, mixed);
                const start = performance.now();
                const result = G.offset_contour(source, -0.4, mode);
                console.log(
                    JSON.stringify({
                        fixture: mixed ? 'wavy lines/arcs' : 'regular polygon',
                        segments: n,
                        mode,
                        ms: Number((performance.now() - start).toFixed(2)),
                        contours: result.length,
                        outputSegments: result.reduce((sum, item) => sum + [...item.segments()].length, 0),
                        area: Number(result.reduce((sum, item) => sum + item.signed_area(), 0).toFixed(6)),
                    }),
                );
            }
        }
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
