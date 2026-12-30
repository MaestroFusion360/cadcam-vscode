import { Box3, BufferAttribute, BufferGeometry, EdgesGeometry } from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import occtImport from '../../../../resources/preview/vendor/occt/occt-import-js.js';
import { cncToolpath } from '../cnc/cnc-toolpath.js';

type PreviewArray = import('three').TypedArray;
type MeshGroup = { start: number; count: number; color: number[] | undefined };
type PreviewMesh = {
    position: PreviewArray;
    normal?: PreviewArray;
    index?: Uint32Array;
    color?: PreviewArray;
    opacity?: number;
    groups?: MeshGroup[];
    bounds?: [number[], number[]];
};
type CncTrace = {
    rapid: ArrayBuffer;
    cutting: ArrayBuffer;
    progress: ArrayBuffer;
    complete: boolean;
    diagnostics: string[];
    operations: ReturnType<typeof cncToolpath>['operations'];
};
type CncTraceResult = { trace: CncTrace; drawing?: never; traceError?: never };
type CncDrawingResult = {
    drawing: Uint8Array;
    traceError: string | undefined;
    trace?: never;
    operations?: ReturnType<typeof cncToolpath>['operations'];
};
type CncMetadata = {
    setup?: import('../../../../types/protocol/preview.js').CamSetup;
    tools?: import('../../../../types/protocol/preview.js').CamTool[];
};
type CncResult = (CncTraceResult | CncDrawingResult) & CncMetadata;
type CncTaskData = { drawing: ArrayBuffer; cam: ArrayBuffer };
type EdgeInput = { position: Float32Array; index?: Uint32Array | null };
type PreviewTaskResult = PreviewMesh[] | CncResult | PreviewArray[];

function hasControlCharacters(text: string): boolean {
    for (const character of text) {
        const code = character.charCodeAt(0);
        if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return true;
    }
    return false;
}

function stl(data: ArrayBuffer): PreviewMesh[] {
    // A valid binary STL has an exact facet-record length regardless of its header.
    // For non-binary data require a text envelope, not the word "solid" in a header.
    const count = data.byteLength >= 84 ? new DataView(data).getUint32(80, true) : 0;
    const binary = data.byteLength >= 84 && data.byteLength === 84 + 50 * count;
    if (!binary) {
        let text: string;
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
    const opacity = 'alpha' in geometry && typeof geometry.alpha === 'number' ? geometry.alpha : undefined;
    return [
        {
            position: position.array,
            normal: geometry.getAttribute('normal').array,
            color: geometry.getAttribute('color')?.array,
            opacity,
        },
    ];
}

async function step(data: ArrayBuffer, wasmBinary: ArrayBuffer): Promise<PreviewMesh[]> {
    const occt = await occtImport({ wasmBinary });
    const result = occt.ReadStepFile(new Uint8Array(data), null);
    if (!result.success || !result.meshes.length) throw new Error('OCCT returned no STEP meshes');
    return result.meshes.map((mesh) => {
        const index = Uint32Array.from(mesh.index.array);
        const groups: MeshGroup[] = [];
        let start = 0;
        const add = (end: number, color: number[] | undefined = mesh.color) => {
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

function addTransferable(array: PreviewArray, transfer: Transferable[]): void {
    if (!(array.buffer instanceof ArrayBuffer)) throw new Error('Preview buffer is not transferable');
    transfer.push(array.buffer);
}

function model(meshes: PreviewMesh[], transfer: Transferable[]): PreviewMesh[] {
    for (const mesh of meshes) {
        const box = new Box3().setFromBufferAttribute(new BufferAttribute(mesh.position, 3));
        if (box.isEmpty() || ![...box.min, ...box.max].every(Number.isFinite)) {
            throw new Error('Invalid mesh bounds');
        }
        mesh.bounds = [box.min.toArray(), box.max.toArray()];
        for (const attribute of [mesh.position, mesh.normal, mesh.index, mesh.color]) {
            if (attribute) addTransferable(attribute, transfer);
        }
    }
    return meshes;
}

function cnc(data: CncTaskData, transfer: Transferable[]): CncResult {
    const drawing = new Uint8Array(data.drawing);
    if (!drawing.length) throw new Error('Missing drawing.dxf');
    let traceError: string | undefined;
    let operations: ReturnType<typeof cncToolpath>['operations'] | undefined;
    let metadata: CncMetadata = {};
    if (data.cam.byteLength) {
        try {
            const project = JSON.parse(new TextDecoder().decode(data.cam));
            metadata = { setup: project.setup ?? undefined, tools: project.tools ?? undefined };
            const trace = cncToolpath(project);
            operations = trace.operations;
            if (trace.rapid.byteLength || trace.cutting.byteLength) {
                transfer.push(trace.rapid, trace.cutting, trace.progress);
                return { trace, ...metadata };
            }
            if (trace.diagnostics?.length) traceError = trace.diagnostics.join('\n');
        } catch (error) {
            traceError = error instanceof Error ? error.message : String(error);
        }
    }
    transfer.push(drawing.buffer);
    return { drawing, traceError, operations, ...metadata };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireArrayBuffer(value: unknown, label: string): ArrayBuffer {
    if (!(value instanceof ArrayBuffer)) throw new Error(`Invalid preview task: missing ${label}`);
    return value;
}

function requireCncData(value: unknown): CncTaskData {
    if (!isRecord(value)) throw new Error('Invalid preview task: malformed CNC data');
    return {
        drawing: requireArrayBuffer(value.drawing, 'drawing'),
        cam: requireArrayBuffer(value.cam, 'cam'),
    };
}

function isEdgeInput(value: unknown): value is EdgeInput {
    if (!isRecord(value)) return false;
    return (
        value.position instanceof Float32Array &&
        (value.index === undefined || value.index === null || value.index instanceof Uint32Array)
    );
}

function isEdgeInputList(value: unknown): value is EdgeInput[] {
    return Array.isArray(value) && value.every(isEdgeInput);
}

function requireEdgeInputs(value: unknown): EdgeInput[] {
    if (!isEdgeInputList(value)) throw new Error('Invalid preview task: malformed edge geometry');
    return value;
}

async function handleMessage(event: MessageEvent<unknown>): Promise<void> {
    try {
        const message = event.data;
        if (!isRecord(message)) throw new Error('Invalid preview task request');
        const { task } = message;
        const transfer: Transferable[] = [];
        let result: PreviewTaskResult | undefined;
        switch (task) {
            case 'step':
                result = model(
                    await step(
                        requireArrayBuffer(message.data, 'step data'),
                        requireArrayBuffer(message.wasm, 'step wasm'),
                    ),
                    transfer,
                );
                break;
            case 'stl':
                result = model(stl(requireArrayBuffer(message.data, 'stl data')), transfer);
                break;
            case 'cnc':
                result = cnc(requireCncData(message.data), transfer);
                break;
            case 'edges':
                result = requireEdgeInputs(message.data).map(({ position, index }) => {
                    const geometry = new BufferGeometry();
                    geometry.setAttribute('position', new BufferAttribute(position, 3));
                    if (index) geometry.setIndex(new BufferAttribute(index, 1));
                    const edges = new EdgesGeometry(geometry, (Math.acos(0.995) * 180) / Math.PI);
                    const array = edges.getAttribute('position').array;
                    addTransferable(array, transfer);
                    return array;
                });
                break;
            default:
                throw new Error(`Unknown preview task: ${String(task)}`);
        }
        self.postMessage({ result }, { transfer });
    } catch (error) {
        self.postMessage({ error: error instanceof Error ? error.stack || error.message : String(error) });
    }
}

self.onmessage = handleMessage;
