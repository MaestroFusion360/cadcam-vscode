import type { cncToolpath } from '../cnc/cnc-toolpath.js';
export type PreviewArray = import('three').TypedArray;
export type MeshGroup = { start: number; count: number; color: number[] | undefined };
export type PreviewMesh = {
    position: PreviewArray;
    normal?: PreviewArray;
    index?: Uint32Array;
    color?: PreviewArray;
    opacity?: number;
    groups?: MeshGroup[];
    bounds?: [number[], number[]];
};
export type CncTrace = {
    rapid: ArrayBuffer;
    cutting: ArrayBuffer;
    progress: ArrayBuffer;
    complete: boolean;
    diagnostics: string[];
    operations: ReturnType<typeof cncToolpath>['operations'];
};
export type CncTraceResult = { trace: CncTrace; drawing?: never; traceError?: never };
export type CncDrawingResult = {
    drawing: Uint8Array;
    traceError: string | undefined;
    trace?: never;
    operations?: ReturnType<typeof cncToolpath>['operations'];
};
export type CncMetadata = {
    setup?: import('../../../../types/protocol/preview.js').CamSetup;
    tools?: import('../../../../types/protocol/preview.js').CamTool[];
};
export type CncResult = (CncTraceResult | CncDrawingResult) & CncMetadata;
export type CncTaskData = { drawing: ArrayBuffer; cam: ArrayBuffer };
export type EdgeInput = { position: Float32Array; index?: Uint32Array | null };
export type BoundedMesh = PreviewMesh & { bounds: [number[], number[]] };
export type PreviewTaskResult = BoundedMesh[] | CncResult | PreviewArray[];
