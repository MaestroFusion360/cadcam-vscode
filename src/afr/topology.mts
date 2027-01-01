import type { OcctKernel, ShapeHandle, Vec3 } from 'occt-wasm';
import { cross, dot, minus, precision, unique } from './geometry.mjs';

export interface Use {
    edge: number;
    reversed: boolean;
    from: number;
    to: number;
}
export interface Wire {
    id: number;
    face: number;
    outer: boolean;
    ordered: boolean;
    uses: Use[];
}

// TopoDS_Iterator retains both seam uses but need not follow wire order.
// Never connect coincident endpoints from different topological vertices.
function order(uses: Use[]) {
    const next = new Map(uses.map((use) => [use.from, use]));
    if (!uses.length || next.size !== uses.length) return;
    const ordered = [uses[0]];
    next.delete(uses[0].from);
    while (next.size) {
        const use = next.get(ordered[ordered.length - 1].to);
        if (!use) return;
        ordered.push(use);
        next.delete(use.from);
    }
    if (ordered[ordered.length - 1].to === ordered[0].from) return ordered;
}

export function topology(k: OcctKernel, shape: ShapeHandle) {
    const faceHandles = k.getSubShapes(shape, 'face');
    const edgeHandles = k.getSubShapes(shape, 'edge');
    const vertexHandles = k.getSubShapes(shape, 'vertex');
    const vertices = vertexHandles.map((v) => k.vertexPosition(v));
    const owners = k.ancestorsIndexed(shape, 'edge', 'face');
    const wires: Wire[] = [];
    const edges = edgeHandles.map((e, id) => {
        const curve = k.curveData(e);
        const ids = k
            .iterShapes(e)
            .map((v) => ({ id: k.subShapesIndexed(shape, v, 'vertex')[0], orientation: k.shapeOrientation(v) }));
        const first = ids.find((v) => v.orientation === k.shapeOrientation(e));
        const last = ids.find((v) => v.orientation !== k.shapeOrientation(e));
        if (!first || !last) throw Error('Missing oriented edge endpoints.');
        const p = k.curvePointAtParam(e, curve.first);
        const q = k.curvePointAtParam(e, curve.last);
        const faces = Array.from(owners.values.subarray(owners.offsets[id], owners.offsets[id + 1]));
        return {
            id,
            faces,
            vertices: unique([first.id, last.id]),
            from: first.id,
            to: last.id,
            start: p,
            end: q,
            curve,
        };
    });

    const faces = faceHandles.map((f, id) => {
        const kind = k.surfaceType(f);
        const surface = ['plane', 'cylinder', 'cone', 'torus', 'sphere'].includes(kind) ? k.surfaceData(f) : undefined;
        const outer = k.outerWire(f);
        const wireIds = k.getSubShapes(f, 'wire').map((w) => {
            const uses = k.iterShapes(w).map((e) => {
                const [edge] = k.subShapesIndexed(shape, e, 'edge');
                const { from: a, to: b } = edges[edge];
                const reversed = k.shapeOrientation(e) === 'reversed';
                return { edge, reversed, from: reversed ? b : a, to: reversed ? a : b };
            });
            const ordered = order(uses);
            const wire = {
                id: wires.length,
                face: id,
                outer: k.isSame(w, outer),
                ordered: !!ordered,
                uses: ordered ?? uses,
            };
            wires.push(wire);
            return wire.id;
        });
        const uv = k.uvBounds(f);
        const u = (uv.uMin + uv.uMax) / 2,
            v = (uv.vMin + uv.vMax) / 2;
        const normal = surface?.kind === 'plane' ? k.surfaceNormal(f, u, v) : undefined;
        let radialSide: 'internal' | 'external' | undefined;
        if (surface?.kind === 'cylinder' || surface?.kind === 'cone') {
            const delta = minus(k.pointOnSurface(f, u, v), surface.location);
            const radial = cross(surface.axis, delta);
            const sign = dot(radial, cross(surface.axis, k.surfaceNormal(f, u, v)));
            if (Math.abs(sign) > precision.linear) radialSide = sign > 0 ? 'external' : 'internal';
        }
        return {
            id,
            kind,
            orientation: k.shapeOrientation(f),
            surface,
            normal,
            radialSide,
            uv,
            wires: wireIds,
            edges: unique(wireIds.flatMap((i) => wires[i].uses.map((t) => t.edge))),
            area: k.getSurfaceArea(f),
        };
    });

    const signs = new Map<number, number>();
    for (const wire of wires)
        for (const use of wire.uses)
            if (edges[use.edge].faces[0] === wire.face) signs.set(use.edge, use.reversed ? -1 : 1);
    function normal(id: number, p: Vec3) {
        if (faces[id].normal) return faces[id].normal!;
        const f = faceHandles[id];
        const { u, v } = k.uvFromPoint(f, p);
        return k.surfaceNormal(f, u, v);
    }
    const adjacency = edges.map(({ id, curve, faces: pair }) => {
        const [a, b] = pair;
        if (pair.length !== 2) return pair.length === 1 ? 'boundaryOrSeam' : 'nonManifold';
        if (!faces[a].surface || !faces[b].surface || !signs.has(id)) return 'unknown';
        const e = edgeHandles[id],
            t = (curve.first + curve.last) / 2;
        const point = k.curvePointAtParam(e, t);
        const n = normal(a, point),
            m = normal(b, point);
        const sine = dot(cross(n, m), k.curveTangent(e, t)) * signs.get(id)!;
        if (Math.abs(sine) <= precision.angular) return dot(n, m) > 0 ? 'tangent' : 'unknown';
        return sine > 0 ? 'convex' : 'concave';
    });
    const shells = k.getSubShapes(shape, 'shell').map((h) => k.subShapesIndexed(shape, h, 'face'));
    const solids = k.getSubShapes(shape, 'solid').map((h) => k.subShapesIndexed(shape, h, 'shell'));
    const solidFaces = new Set(solids.flatMap((s) => s.flatMap((i) => shells[i])));
    if (!solids.length || solidFaces.size !== faces.length) throw Error('Expected only closed STEP solids.');
    return { solids, shells, faces, wires, edges, vertices, adjacency };
}
export type Graph = ReturnType<typeof topology>;
export type Face = Graph['faces'][number];
export type Edge = Graph['edges'][number];
