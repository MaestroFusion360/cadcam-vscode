// @ts-check

/** @typedef {import('../../types.js').Point2} Point2 */
/** @typedef {import('../../types.js').Point3} Point3 */

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
export const clone = (value) => JSON.parse(JSON.stringify(value));

/**
 * @param {unknown} value
 */
export function optionalNumber(value) {
    if (value === '' || value === null || value === undefined) return undefined;
    return Number.isFinite(Number(value)) ? Number(value) : undefined;
}

/**
 * @param {readonly number[]} vector
 */
export const magnitude = (vector) => Math.hypot(...vector);

/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 */
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/**
 * @param {readonly number[]} vector
 * @param {number} angle
 * @returns {Point2}
 */
export const rotate = (vector, angle) => [
    vector[0] * Math.cos(angle) - vector[1] * Math.sin(angle),
    vector[0] * Math.sin(angle) + vector[1] * Math.cos(angle),
];

/**
 * @param {readonly number[]} vector
 */
export const vectorAngle = (vector) => Math.atan2(vector[1], vector[0]);

/**
 * @param {readonly number[]} vector
 * @returns {Point2}
 */
export function toUnit(vector, message = 'Points must be distinct') {
    const length = magnitude(vector);
    if (length < 1e-8) throw Error(message);
    return [vector[0] / length, vector[1] / length];
}

/**
 * @param {Point2} point
 * @returns {Point3}
 */
export const to3d = (point) => [...point, 0];
