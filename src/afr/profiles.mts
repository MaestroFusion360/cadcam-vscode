import type { Graph, Face } from './topology.mjs';
import { circle } from './recognition.mjs';
import { dot, minus, near, parallel, frame, onAxis, unique, precision, tau } from './geometry.mjs';

// A meridian section is justified only between two complete coaxial rings.
// A cylindrical corner of a milled profile is not a turned diameter.
function segment(g: Graph, f: Face) {
    const s = f.surface;
    if (
        !f.radialSide ||
        (s?.kind !== 'cylinder' && s?.kind !== 'cone') ||
        Math.abs(f.uv.uMax - f.uv.uMin - tau) > precision.angular
    )
        return;
    const rings = [[], []] as [number[], number[]];
    let origin;
    for (const id of f.edges) {
        const e = g.edges[id];
        if (e.faces.length === 1 && f.wires.some((i) => g.wires[i].uses.filter((u) => u.edge === id).length === 2))
            continue;
        if (e.faces.length !== 2 || e.curve.kind !== 'circle' || !parallel(e.curve.axis, s.axis)) return;
        origin ??= e.curve.center;
        rings[
            onAxis(e.curve.center, origin, s.axis) && near(dot(minus(e.curve.center, origin), s.axis), 0) ? 0 : 1
        ].push(id);
    }
    const a = circle(rings[0].map((i) => g.edges[i])),
        b = circle(rings[1].map((i) => g.edges[i]));
    if (!a || !b || !onAxis(a.center, b.center, s.axis)) return;
    const delta = dot(minus(b.center, a.center), s.axis);
    if (near(delta, 0)) return;
    const [start, end] = delta > 0 ? [a, b] : [b, a];
    return {
        face: f.id,
        type: s.kind,
        side: f.radialSide,
        start,
        end,
        length: Math.abs(delta),
        frame: frame(start.center, s.axis, s.xDirection),
        edgeIds: rings.flat(),
    };
}

export function profiles(g: Graph) {
    const segments = g.faces.flatMap((f) => {
        const item = segment(g, f);
        return item ? [item] : [];
    });
    const ringOwners = new Map(segments.flatMap((s) => s.edgeIds.map((e) => [e, s] as const)));
    const shoulders = g.faces.flatMap((f) => {
        if (!f.normal || f.wires.length !== 2) return [];
        const rings = f.wires.map((i) => g.wires[i].uses.map((u) => u.edge));
        const owners = rings.map((r) => ringOwners.get(r[0]));
        const [left, right] = owners;
        if (
            !left ||
            !right ||
            left === right ||
            !parallel(f.normal, left.frame.z) ||
            !parallel(f.normal, right.frame.z) ||
            !onAxis(left.start.center, right.start.center, f.normal) ||
            !rings.every((r, i) => r.every((e) => ringOwners.get(e) === owners[i]))
        )
            return [];
        const a = circle(rings[0].map((i) => g.edges[i])),
            b = circle(rings[1].map((i) => g.edges[i]));
        if (!a || !b) return [];
        const sides = rings.map((r) => r.every((e) => g.adjacency[e] === 'concave'));
        return [
            {
                face: f.id,
                walls: [left.face, right.face],
                radialWidth: Math.abs(a.diameter - b.diameter) / 2,
                concaveWalls: [left.face, right.face].filter((_, i) => sides[i]),
            },
        ];
    });
    const grooves = segments.flatMap((s) => {
        if (s.type !== 'cylinder') return [];
        const ends = shoulders.filter((a) => a.concaveWalls.length === 1 && a.concaveWalls.includes(s.face));
        if (ends.length !== 2 || !near(ends[0].radialWidth, ends[1].radialWidth)) return [];
        return [
            {
                floor: s.face,
                side: s.side,
                width: s.length,
                depth: ends[0].radialWidth,
                shoulders: ends.map((a) => a.face),
            },
        ];
    });
    const faceGrooves = shoulders.flatMap((s) => {
        if (s.concaveWalls.length !== 2) return [];
        const walls = segments.filter((t) => s.walls.includes(t.face));
        if (!walls.every((w) => w.type === 'cylinder') || !near(walls[0].length, walls[1].length)) return [];
        return [{ floor: s.face, side: 'axial', width: s.radialWidth, depth: walls[0].length, wallFaces: s.walls }];
    });
    return { segments, shoulders, grooves: [...grooves, ...faceGrooves] };
}

// Partial walls have no closed opposite contour. Keep measured steps separate
// from closed pockets. The open boundary does not identify a unique operation.
export function ledges(g: Graph) {
    return g.faces.flatMap((f) => {
        const n = f.normal,
            p = f.surface;
        if (!n || p?.kind !== 'plane') return [];
        const outer = f.wires.map((i) => g.wires[i]).find((w) => w.outer);
        if (!outer || !outer.ordered) return [];
        const floor = outer.uses.map((u) => u.edge);
        const open = floor.filter((e) => g.adjacency[e] === 'convex');
        const closed = floor.filter((e) => g.adjacency[e] === 'concave');
        if (!open.length || !closed.length || open.length + closed.length !== floor.length) return [];
        const walls = unique(closed.flatMap((e) => g.edges[e].faces.filter((i) => i !== f.id)));
        const rims: number[] = [];
        for (const wall of walls) {
            const w = g.faces[wall];
            // A boss foot on an inner loop does not make the entire
            // surrounding plane the wall of an open pocket viewed sideways.
            if (w.wires.length !== 1) return [];
            if (
                w.normal
                    ? Math.abs(dot(w.normal, n)) > precision.angular
                    : w.surface?.kind !== 'cylinder' || !parallel(w.surface.axis, n)
            )
                return [];
            const top = w.edges.filter(
                (e) =>
                    g.adjacency[e] === 'convex' &&
                    g.edges[e].faces.some((i) => {
                        const m = g.faces[i].normal;
                        return m && parallel(n, m) && dot(m, n) > 0;
                    }),
            );
            if (!top.length) return [];
            rims.push(...top);
        }
        const heights = rims.map((e) => dot(minus(g.edges[e].start, p.location), n));
        if (!heights.length || heights[0] <= precision.linear || !heights.every((h) => near(h, heights[0]))) return [];
        return [
            {
                floor: f.id,
                contour: outer.id,
                openEdges: open,
                wallFaces: walls,
                rimEdges: rims,
                depth: heights[0],
                frame: frame(g.edges[closed[0]].start, n, p.xDirection),
            },
        ];
    });
}
