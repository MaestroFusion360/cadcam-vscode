export type Axis = 'x' | 'y' | 'z';
export type MeshData = { position: Float32Array; index?: Uint32Array; bounds: [number[], number[]] };

// Extract only triangle/plane intersections, in the uncentred model coordinates.
export function* sectionSegments(meshes: MeshData[], axis: Axis, at: number): Generator<void, Float32Array> {
    const component = { x: 0, y: 1, z: 2 }[axis];
    const vertices: number[] = [];
    let deadline = performance.now() + 6;
    let triangles = 0;
    for (const { position: p, index, bounds } of meshes) {
        if (at < bounds[0][component] || at > bounds[1][component]) continue;
        const edge = (a: number, b: number) => {
            const da = p[a + component] - at;
            const db = p[b + component] - at;
            const below = da < 0;
            if (below === db < 0) return;
            const t = da / (da - db);
            for (let k = 0; k < 3; k++) vertices.push(k === component ? at : p[a + k] + (p[b + k] - p[a + k]) * t);
        };
        const count = index?.length ?? p.length / 3;
        for (let i = 0; i + 2 < count; i += 3) {
            // Yield between batches so the next slider change can supersede this cut.
            if (++triangles % 4096 === 0 && performance.now() >= deadline) {
                yield;
                deadline = performance.now() + 6;
            }
            const a = 3 * (index?.[i] ?? i);
            const b = 3 * (index?.[i + 1] ?? i + 1);
            const c = 3 * (index?.[i + 2] ?? i + 2);
            const below = p[a + component] < at;
            if (below === p[b + component] < at && below === p[c + component] < at) continue;
            const start = vertices.length;
            edge(a, b);
            edge(b, c);
            edge(c, a);
            // Discard isolated vertex contacts.
            if (
                vertices[start] === vertices[start + 3] &&
                vertices[start + 1] === vertices[start + 4] &&
                vertices[start + 2] === vertices[start + 5]
            )
                vertices.length = start;
        }
    }
    return Float32Array.from(vertices);
}
