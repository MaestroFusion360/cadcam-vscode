import type { OcctKernel, ShapeHandle, Vec3 } from 'occt-wasm';
import { cross, dot, norm, shift, minus, up } from './geometry.mjs';

export const xyz = ({ x, y, z }: Vec3) => [x, y, z];
export const zero = { x: 0, y: 0, z: 0 };
export const X = { x: 1, y: 0, z: 0 },
    Y = { x: 0, y: 1, z: 0 };
export const axis = (name: string) => (name === 'X' ? X : name === 'Y' ? Y : up);
export const vector = ([x, y, z]: number[] = [0, 0, 0]) => ({ x, y, z });
export const times = (v: Vec3, n: number) => shift(zero, v, n);
export function unit(v: Vec3) {
    if (!(norm(v) > 1e-12)) throw Error('Expected a nonzero direction.');
    return times(v, 1 / norm(v));
}
export const radians = (deg: number) => (deg * Math.PI) / 180;

// OCCT takes a row-major 3x4 affine transform. Keep the local shape intact
// for selectors and pivot edits, including compounded mirrors and uniform scales.
export const frame = (x = X, y = Y, z = up, p = zero) => [x.x, y.x, z.x, p.x, x.y, y.y, z.y, p.y, x.z, y.z, z.z, p.z];
export const identity = frame();
export const translation = (v: Vec3) => frame(X, Y, up, v);
export function point(m: number[], v: Vec3, w = 1) {
    const row = (i: number) => m[i] * v.x + m[i + 1] * v.y + m[i + 2] * v.z + w * m[i + 3];
    return { x: row(0), y: row(4), z: row(8) };
}
export const multiply = (a: number[], b: number[]) =>
    b.map((_, i) => {
        const row = i - (i % 4),
            col = i % 4;
        return a[row] * b[col] + a[row + 1] * b[col + 4] + a[row + 2] * b[col + 8] + (col === 3 ? a[row + 3] : 0);
    });
export function inverse(m: number[]) {
    const s = dot(point(m, X, 0), point(m, X, 0));
    const r = frame(vector(m), vector(m.slice(4)), vector(m.slice(8))).map((n) => n / s);
    return multiply(r, translation(times(point(m, zero), -1)));
}
export const around = (m: number[], p: Vec3) => multiply(translation(minus(p, point(m, p))), m);
export function rotate(name: string, deg: number) {
    const n = axis(name),
        c = Math.cos(radians(deg)),
        s = Math.sin(radians(deg));
    const turn = (v: Vec3) => shift(shift(times(v, c), cross(n, v), s), n, dot(n, v) * (1 - c));
    return frame(turn(X), turn(Y), turn(up));
}
export function scale(factor: number, mirror?: string) {
    const size = (name: string) => times(axis(name), name === mirror ? -factor : factor);
    return frame(size('X'), size('Y'), size('Z'));
}
export function plane(name?: string) {
    return name === 'XZ' ? frame(X, up, times(Y, -1)) : name === 'YZ' ? frame(Y, up, X) : identity;
}
export function transform(k: OcctKernel, s: ShapeHandle, m: number[]) {
    return m.every((v, i) => v === identity[i]) ? s : k.transform(s, m);
}
export function bounds(k: OcctKernel, s: ShapeHandle) {
    const b = k.getBoundingBox(s, { precise: true, useTriangulation: false });
    return [
        [b.xmin, b.xmax],
        [b.ymin, b.ymax],
        [b.zmin, b.zmax],
    ];
}
