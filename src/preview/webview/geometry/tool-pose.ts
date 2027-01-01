export type ToolPoint = { x: number; y: number; z: number };

/** Read the row-major 3×3 EGP tool orientation for one motion. */
export function toolOrientationMatrix(buffer: ArrayBuffer | undefined, motion: number) {
    if (!buffer) return undefined;
    const values = new Float32Array(buffer);
    const offset = motion * 9;
    if (!Number.isSafeInteger(motion) || motion < 0 || offset + 9 > values.length) return undefined;
    const orientation = Array.from(values.subarray(offset, offset + 9));
    return orientation.some((value) => value !== 0) ? orientation : undefined;
}

/** Row-major local-to-world matrix applied by Qt to the EGP tool silhouette. */
export function toolPoseMatrix(orientation: readonly number[], position: ToolPoint) {
    return [
        orientation[0],
        orientation[1],
        orientation[2],
        position.x,
        orientation[3],
        orientation[4],
        orientation[5],
        position.y,
        orientation[6],
        orientation[7],
        orientation[8],
        position.z,
        0,
        0,
        0,
        1,
    ];
}
