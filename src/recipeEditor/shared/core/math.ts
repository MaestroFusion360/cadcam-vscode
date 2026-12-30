type Point2 = import('../../types.js').Point2;
type Point3 = import('../../types.js').Point3;

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

/**
 * @param {unknown} value
 */
export function optionalNumber(value: unknown) {
    if (value === '' || value === null || value === undefined) return undefined;
    return Number.isFinite(Number(value)) ? Number(value) : undefined;
}

/**
 * @param {readonly number[]} vector
 */
export const magnitude = (vector: readonly number[]) => Math.hypot(...vector);

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 */
export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/**
 * @param {readonly number[]} vector
 * @param {number} angle
 * @returns {Point2}
 */
export const rotate = (vector: readonly number[], angle: number): Point2 => [
    vector[0] * Math.cos(angle) - vector[1] * Math.sin(angle),
    vector[0] * Math.sin(angle) + vector[1] * Math.cos(angle),
];

/**
 * @param {readonly number[]} vector
 */
export const vectorAngle = (vector: readonly number[]) => Math.atan2(vector[1], vector[0]);

/**
 * @param {readonly number[]} vector
 * @returns {Point2}
 */
export function toUnit(vector: readonly number[], message = 'Points must be distinct'): Point2 {
    const length = magnitude(vector);
    if (length < 1e-8) throw Error(message);
    return [vector[0] / length, vector[1] / length];
}

/**
 * @param {Point2} point
 * @returns {Point3}
 */
export const to3d = (point: Point2): Point3 => [...point, 0];
