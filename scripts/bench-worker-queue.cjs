const { resolve } = require('node:path');
const { performance } = require('node:perf_hooks');
const { SceneWorker } = require('../out/minicad/sceneWorker');

function summarize(values) {
    const sorted = [...values].sort((a, b) => a - b);
    const percentile = (p) => sorted[Math.ceil(sorted.length * p) - 1];
    return { p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: sorted.at(-1) };
}

async function main() {
    const [model, project, count = '20'] = process.argv.slice(2);
    const samples = Number(count);
    if (!model || !project || !Number.isSafeInteger(samples) || samples < 1)
        throw Error('Expected model.step project.cnc [samples]');
    const launcher = JSON.parse(process.env.CADCAM_MINICAD_LAUNCHER || '{"path":"minicad"}');
    const worker = new SceneWorker(launcher, process.cwd());
    const signal = new AbortController().signal;
    const preview = {
        method: 'preview',
        ...(/\.(step|stp|stl)$/i.test(model) ? { source: resolve(model) } : { scene: resolve(model) }),
    };
    const stock = { method: 'cam-stock', source: resolve(project) };
    async function request(query) {
        const response = await worker.request(query, signal);
        if (!response) throw Error('This benchmark requires native worker support.');
        if (query === preview && !Array.isArray(response.meshes)) throw Error('Missing preview meshes');
    }
    const alone = [],
        queued = [];
    try {
        const start = performance.now();
        await worker.warmUp();
        const handshakeMs = performance.now() - start;
        await request(preview);
        await request(stock);
        for (let i = 0; i < samples; i++) {
            const startPreview = performance.now();
            await request(preview);
            alone.push(performance.now() - startPreview);
            const startPair = performance.now();
            await Promise.all([request(stock), request(preview)]);
            queued.push(performance.now() - startPair);
        }
        console.log(
            JSON.stringify(
                { samples, handshakeMs, preview: summarize(alone), previewBehindStock: summarize(queued) },
                null,
                2,
            ),
        );
    } finally {
        worker.dispose();
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
