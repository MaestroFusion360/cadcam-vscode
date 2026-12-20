interface Mesh {
    index: { array: number[] };
    attributes: { position: { array: number[] }; normal?: { array: number[] } };
    color?: number[];
    brep_faces?: { first: number; last: number; color?: number[] }[];
}
export default function init(options: {
    wasmBinary: ArrayBuffer;
}): Promise<{ ReadStepFile(bytes: Uint8Array, options: null): { success: boolean; meshes: Mesh[] } }>;
