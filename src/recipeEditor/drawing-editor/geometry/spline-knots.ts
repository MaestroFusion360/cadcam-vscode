export function clampedCubicKnots(pointCount: number): number[] {
    const n = pointCount - 1;
    const k = 3;
    return Array.from({ length: n + k + 2 }, (_, index) =>
        index <= k ? 0 : index >= n + 1 ? 1 : (index - k) / (n + 1 - k),
    );
}
