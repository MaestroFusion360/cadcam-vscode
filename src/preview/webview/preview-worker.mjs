import { Box3, BufferAttribute, BufferGeometry, EdgesGeometry } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import occtImport from '../../../resources/preview/vendor/occt/occt-import-js.js';
import { cncToolpath } from './cnc-toolpath.js';

function hasControlCharacters(text) {
    for (const character of text) {
        const code = character.charCodeAt(0);
        if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
    }
    return false;
}

function stl(data) {
    // A valid binary STL has an exact facet-record length regardless of its header.
    // For non-binary data require a text envelope, not the word "solid" in a header.
    const count = data.byteLength >= 84 ? new DataView(data).getUint32(80, true) : 0;
    const binary = data.byteLength >= 84 && data.byteLength === 84 + 50 * count;
    if (!binary) {
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(data).trimStart();
        } catch {
            throw new Error('Invalid or truncated binary STL');
        }
        if (
            !/^solid(?:[ \t]|\r?\n)/.test(text) ||
            !/\bendsolid(?:[ \t][^\r\n]*)?\s*$/.test(text) ||
            hasControlCharacters(text)
        ) {
            throw new Error('Invalid STL format or truncated binary STL');
        }
        // STLLoader checks a binary header before detecting ASCII; normalize only
        // leading whitespace and pad short text so its header read is safe.
        const encoded = new TextEncoder().encode(text.padEnd(84, ' '));
        data = encoded.buffer;
        if (data.byteLength === 84 + 50 * new DataView(data).getUint32(80, true)) {
            const padded = new Uint8Array(data.byteLength + 1).fill(32);
            padded.set(encoded);
            data = padded.buffer;
        }
    }
    const geometry = new STLLoader().parse(data);
    const position = geometry.getAttribute('position');
    if (!position.count || position.count % 3 || !position.array.every(Number.isFinite)) {
        throw new Error('Invalid STL vertices');
    }
    // STL facets are non-indexed. Compute flat normals from their winding, including exports with zero normals.
    geometry.computeVertexNormals();
    return [
        {
            position: position.array,
            normal: geometry.getAttribute('normal').array,
            color: geometry.getAttribute('color')?.array,
            opacity: geometry.alpha,
        },
    ];
}

async function step(data, wasmBinary) {
    const occt = await occtImport({ wasmBinary });
    const result = occt.ReadStepFile(new Uint8Array(data), null);
    if (!result.success || !result.meshes.length) throw new Error('OCCT returned no STEP meshes');
    return result.meshes.map((mesh) => {
        const index = Uint32Array.from(mesh.index.array);
        const groups = [];
        let start = 0;
        const add = (end, color = mesh.color) => {
            if (end > start) groups.push({ start, count: end - start, color });
            start = end;
        };
        for (const face of mesh.brep_faces ?? []) {
            if (!face.color) continue;
            add(face.first * 3);
            add((face.last + 1) * 3, face.color);
        }
        add(index.length);
        return {
            position: Float32Array.from(mesh.attributes.position.array),
            normal: mesh.attributes.normal && Float32Array.from(mesh.attributes.normal.array),
            index,
            groups,
        };
    });
}

function model(meshes, transfer) {
    for (const mesh of meshes) {
        const box = new Box3().setFromBufferAttribute(new BufferAttribute(mesh.position, 3));
        if (box.isEmpty() || ![...box.min, ...box.max].every(Number.isFinite)) {
            throw new Error('Invalid mesh bounds');
        }
        mesh.bounds = [box.min.toArray(), box.max.toArray()];
        for (const attribute of [mesh.position, mesh.normal, mesh.index, mesh.color]) {
            if (attribute) transfer.push(attribute.buffer);
        }
    }
    return meshes;
}

function cnc(data, transfer) {
    const drawing = new Uint8Array(data.drawing);
    if (!drawing.length) throw new Error('Missing drawing.dxf');
    let traceError;
    if (data.cam.byteLength) {
        try {
            const trace = cncToolpath(JSON.parse(new TextDecoder().decode(data.cam)));
            if (trace.rapid.byteLength || trace.cutting.byteLength) {
                transfer.push(trace.rapid, trace.cutting, trace.progress);
                return { trace };
            }
            if (trace.diagnostics?.length) traceError = trace.diagnostics.join('\n');
        } catch (error) {
            traceError = error.message;
        }
    }
    transfer.push(drawing.buffer);
    return { drawing, traceError };
}

self.onmessage = async ({ data: { task, data, wasm } }) => {
    try {
        const transfer = [];
        let result;
        switch (task) {
            case 'step':
                result = model(await step(data, wasm), transfer);
                break;
            case 'stl':
                result = model(stl(data), transfer);
                break;
            case 'cnc':
                result = cnc(data, transfer);
                break;
            case 'edges':
                result = data.map(({ position, index }) => {
                    const geometry = new BufferGeometry();
                    geometry.setAttribute('position', new BufferAttribute(position, 3));
                    if (index) geometry.setIndex(new BufferAttribute(index, 1));
                    const edges = new EdgesGeometry(geometry, (Math.acos(0.995) * 180) / Math.PI);
                    const array = edges.getAttribute('position').array;
                    transfer.push(array.buffer);
                    return array;
                });
                break;
            default:
                throw new Error(`Unknown preview task: ${task}`);
        }
        self.postMessage({ result }, transfer);
    } catch (error) {
        self.postMessage({ error: error.stack || String(error) });
    }
};
