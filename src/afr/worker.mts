import type { ShapeHandle } from 'occt-wasm';
import type { Spec } from './features.mjs';
import { readFile } from 'node:fs/promises';
import { parentPort } from 'node:worker_threads';
import { OcctKernel, inspectShape, stepText, type Options } from './index.mjs';
import type { Request } from './node.js';
import { evaluateScene } from './scene.mjs';

const kernel = await OcctKernel.init();
// Retain just one STEP transfer across stats, picking and AFR. Compare bytes
// so a model saved in place never inherits the previous file's geometry.
const empty = kernel.checkpoint();
let cached: { bytes: Buffer; shape: ShapeHandle } | undefined;
async function importedShape(request: Request) {
    const objects = request.method === 'afr' ? [] : (request.recipe as { objects: Spec[] }).objects;
    const source =
        request.method === 'afr'
            ? request.source
            : objects.length === 1 && !objects[0].assembly
              ? objects[0].source
              : undefined;
    if (!source || !/\.st(?:e)?p$/i.test(source)) return;
    const bytes = await readFile(source);
    if (!cached?.bytes.equals(bytes)) {
        kernel.releaseSince(empty);
        cached = { bytes, shape: kernel.importStep(stepText(bytes)) };
    }
    return cached.shape;
}
parentPort!.on('message', async (request: Request) => {
    const imported = await importedShape(request);
    const mark = kernel.checkpoint();
    try {
        if (request.method === 'afr') {
            const shape = imported ?? kernel.importStep(stepText(await readFile(request.source)));
            const { topology, ...map } = inspectShape(kernel, shape, { points: request.points as Options['points'] });
            parentPort!.postMessage(request.includeTopology ? { ...map, topology } : map);
        } else {
            parentPort!.postMessage(await evaluateScene(kernel, request, imported));
        }
    } finally {
        kernel.releaseSince(mark);
    }
});
