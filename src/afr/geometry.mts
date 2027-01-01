import type { Vec3 } from 'occt-wasm';

// Precision::Confusion() in mm and Precision::Angular() in radians.
export const precision = { linear: 1e-7, angular: 1e-12 };
export const tau = 2 * Math.PI;
export const up = { x: 0, y: 0, z: 1 };
export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3) => ({
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
});
export const minus = (a: Vec3, b: Vec3) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const shift = (p: Vec3, axis: Vec3, distance: number) => ({
    x: p.x + distance * axis.x,
    y: p.y + distance * axis.y,
    z: p.z + distance * axis.z,
});
export const norm = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const parallel = (a: Vec3, b: Vec3) => norm(cross(a, b)) <= precision.angular;
export const near = (a: number, b: number) => Math.abs(a - b) <= precision.linear;
export const same = (a: Vec3, b: Vec3) => norm(minus(a, b)) <= precision.linear;
export const onAxis = (point: Vec3, origin: Vec3, axis: Vec3) =>
    norm(cross(minus(point, origin), axis)) <= precision.linear;
export const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
export function frame(origin: Vec3, z: Vec3, x: Vec3) {
    return { origin, x, y: cross(z, x), z };
}
