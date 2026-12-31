import type { Bounds2 } from '../../types.js';

// Keep the empty extent as the identity of a union. Callers choose their own fallback.
export function mergeBounds<T>(items: readonly T[], bounds: (item: T) => Readonly<Bounds2>): Bounds2 {
    let left = Infinity,
        bottom = Infinity,
        right = -Infinity,
        top = -Infinity;
    for (const item of items) {
        const box = bounds(item);
        left = Math.min(left, box[0]);
        bottom = Math.min(bottom, box[1]);
        right = Math.max(right, box[2]);
        top = Math.max(top, box[3]);
    }
    return [left, bottom, right, top];
}

export function pointBounds(points: readonly (readonly [number, number, ...number[]])[]): Bounds2 {
    let left = Infinity,
        bottom = Infinity,
        right = -Infinity,
        top = -Infinity;
    for (const point of points) {
        left = Math.min(left, point[0]);
        bottom = Math.min(bottom, point[1]);
        right = Math.max(right, point[0]);
        top = Math.max(top, point[1]);
    }
    return [left, bottom, right, top];
}
