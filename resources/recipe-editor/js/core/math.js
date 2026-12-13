export const clone = (value) => JSON.parse(JSON.stringify(value));

export function optionalNumber(value) {
    if (value === '' || value === null || value === undefined) return undefined;
    return Number.isFinite(Number(value)) ? Number(value) : undefined;
}

export const magnitude = (vector) => Math.hypot(...vector);

export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export const rotate = (vector, angle) => [
    vector[0] * Math.cos(angle) - vector[1] * Math.sin(angle),
    vector[0] * Math.sin(angle) + vector[1] * Math.cos(angle),
];

export const vectorAngle = (vector) => Math.atan2(vector[1], vector[0]);

export function toUnit(vector, message = 'Points must be distinct') {
    const length = magnitude(vector);
    if (length < 1e-8) throw Error(message);
    return [vector[0] / length, vector[1] / length];
}

export const to3d = (point) => [...point, 0];
