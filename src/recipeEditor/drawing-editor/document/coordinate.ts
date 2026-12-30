/**
 * @param {string} value
 * @returns {{ relative: boolean, point: import("../../types.js").Point2 } | undefined}
 */
export function parseCoordinate(
    value: string,
): { relative: boolean; point: import('../../types.js').Point2 } | undefined {
    const text = value.trim();
    const relative = text.startsWith('@');
    const parts = text.replace(/^@/, '').split(/[,;\s]+/);
    if (parts.length !== 2 || parts.some((part) => !part)) return;
    /** @type {import("../../types.js").Point2} */
    const point: import('../../types.js').Point2 = [Number(parts[0]), Number(parts[1])];
    if (point.every(Number.isFinite)) return { relative, point };
}
