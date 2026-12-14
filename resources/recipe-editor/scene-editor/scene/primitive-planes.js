// @ts-check
// Standard MiniCAD planes: their outward normals are +Z, -Y and +X.
/** @type {Record<string, NonNullable<import("../types.js").SolidTransform["rotate"]>>} */
export const planeRotations = {
    XY: [],
    XZ: [['X', 90]],
    YZ: [
        ['X', 90],
        ['Z', 90],
    ],
};

/**
 * @param {string} plane
 * @param {import("../../types.js").Point3} offsets
 * @returns {import("../types.js").SolidTransform}
 */
export function primitivePlacement(plane, offsets) {
    const [x, y, z] = offsets;
    /** @type {import("../../types.js").Point3} */
    const translate = plane === 'XZ' ? [x, -z, y] : plane === 'YZ' ? [z, x, y] : [...offsets];
    const rotate = planeRotations[plane];
    return {
        ...(rotate?.length && { rotate }),
        ...(translate.some(Boolean) && { translate }),
    };
}
