// Standard MiniCAD planes: their outward normals are +Z, -Y and +X.
export const planeRotations = {
    XY: [],
    XZ: [['X', 90]],
    YZ: [
        ['X', 90],
        ['Z', 90],
    ],
};

export function primitivePlacement(plane, offsets) {
    const [x, y, z] = offsets;
    const translate = plane === 'XZ' ? [x, -z, y] : plane === 'YZ' ? [z, x, y] : [...offsets];
    const rotate = planeRotations[plane];
    return {
        ...(rotate?.length && { rotate }),
        ...(translate.some(Boolean) && { translate }),
    };
}
