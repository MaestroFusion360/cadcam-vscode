import type { Vec3 } from 'occt-wasm';
import type { Edge, Face, Graph, Wire } from './topology.mjs';
import {
    dot,
    minus,
    norm,
    near,
    same,
    parallel,
    precision,
    frame,
    tau,
    unique,
    onAxis,
    shift,
    up,
} from './geometry.mjs';

const key = (ids: number[]) => unique(ids).join(',');
const boundary = (w: Wire) => w.uses.map((u) => u.edge);
const other = (edge: Edge, id: number) => (edge.faces.length === 2 ? edge.faces.find((i) => i !== id) : undefined);

export function circle(edges: Edge[]) {
    const first = edges[0]?.curve;
    if (first?.kind !== 'circle' || first.radius <= precision.linear) return;
    let angle = 0;
    for (const { curve: c } of edges) {
        if (
            c.kind !== 'circle' ||
            !near(first.radius, c.radius) ||
            !same(first.center, c.center) ||
            !parallel(c.axis, first.axis)
        )
            return;
        angle += c.last - c.first;
    }
    if (Math.abs(angle - tau) <= precision.angular) return { center: first.center, diameter: first.radius * 2 };
}

// Two semicircular caps joined tangentially by two lines or concentric arcs.
function slot(edges: Edge[]) {
    if (edges.length !== 4) return;
    for (let i = 0; i < 2; i++) {
        const [a, b, c, d] = [0, 1, 2, 3].map((j) => edges[(i + j) % 4].curve);
        if (
            a.kind !== 'circle' ||
            c.kind !== 'circle' ||
            !near(a.radius, c.radius) ||
            Math.abs(a.last - a.first - Math.PI) > precision.angular ||
            Math.abs(c.last - c.first - Math.PI) > precision.angular
        )
            continue;
        const span = minus(a.center, c.center),
            length = norm(span),
            width = a.radius * 2;
        if (length <= precision.linear) continue;
        if (
            b.kind === 'line' &&
            d.kind === 'line' &&
            parallel(b.direction, d.direction) &&
            near(Math.abs(dot(span, b.direction)), length) &&
            near(b.last - b.first, length) &&
            near(d.last - d.first, length)
        )
            return { subtype: 'straight', length: length + width, width };
        if (
            b.kind === 'circle' &&
            d.kind === 'circle' &&
            same(b.center, d.center) &&
            near(Math.abs(b.radius - d.radius), width) &&
            Math.abs(b.last - b.first - (d.last - d.first)) <= precision.angular &&
            near(norm(minus(a.center, b.center)), (b.radius + d.radius) / 2) &&
            near(norm(minus(c.center, b.center)), (b.radius + d.radius) / 2)
        )
            return {
                subtype: 'curved',
                center: b.center,
                pathRadius: (b.radius + d.radius) / 2,
                sweep: b.last - b.first,
                width,
            };
    }
}

function vertical(f: Face, z: Vec3) {
    return f.normal
        ? Math.abs(dot(f.normal, z)) <= precision.angular
        : f.surface?.kind === 'cylinder' && parallel(f.surface.axis, z);
}

// A prismatic band has two complete rims. Grow over split walls and reject
// interruptions, branches and additional boundary loops, including cross-bores.
function band(g: Graph, start: Wire, z: Vec3, entry?: number) {
    const walls = new Set<number>(),
        end: number[] = [];
    const rim = new Set(
        entry === undefined
            ? boundary(start)
            : g.faces[entry].edges.filter((i) => !boundary(start).includes(i) && g.edges[i].faces.length === 2),
    );
    if (!rim.size) return;
    for (const id of rim) {
        const wall = other(g.edges[id], entry ?? start.face);
        if (wall === undefined || !vertical(g.faces[wall], z)) return;
        walls.add(wall);
    }
    for (const id of walls) {
        const f = g.faces[id];
        for (const e of f.edges) {
            if (rim.has(e)) continue;
            const edge = g.edges[e],
                adjacent = other(edge, id);
            if (adjacent === undefined) {
                if (f.wires.some((w) => g.wires[w].uses.filter((u) => u.edge === e).length === 2)) continue;
                return;
            }
            if (vertical(g.faces[adjacent], z)) walls.add(adjacent);
            else end.push(e);
        }
    }
    if (end.length) return { walls: [...walls], end: unique(end), rim: [...rim] };
}

function tip(g: Graph, end: Edge[], axis: Vec3, center: Vec3) {
    const ids = unique(end.flatMap((e) => e.faces)).filter((i) => g.faces[i].kind === 'cone');
    if (ids.length !== 1) return;
    const f = g.faces[ids[0]],
        c = f.surface;
    if (
        c?.kind !== 'cone' ||
        f.radialSide !== 'internal' ||
        !parallel(c.axis, axis) ||
        !onAxis(center, c.location, axis)
    )
        return;
    const apex = shift(c.location, c.axis, -c.refRadius / Math.tan(c.semiAngle));
    if (dot(minus(apex, center), axis) >= -precision.linear) return;
    if (!f.edges.some((i) => g.edges[i].vertices.some((v) => same(g.vertices[v], apex)))) return;
    for (const id of f.edges) {
        const e = g.edges[id];
        if (
            !end.includes(e) &&
            !(
                e.faces.length === 1 &&
                (e.vertices.every((v) => same(g.vertices[v], apex)) ||
                    f.wires.some((w) => g.wires[w].uses.filter((u) => u.edge === id).length === 2))
            )
        )
            return;
    }
    return { face: f.id, apex, includedAngle: 2 * Math.abs(c.semiAngle) };
}

function classify(g: Graph, w: Wire, rims: Map<string, Wire>) {
    const support = g.faces[w.face],
        p = support.surface,
        z = support.normal;
    if (!z || p?.kind !== 'plane' || !w.ordered || w.outer) return;
    const entrance = boundary(w).map((e) => g.edges[e]);
    const [first, ...rest] = unique(entrance.flatMap((e) => e.faces).filter((i) => i !== w.face));
    const entry = rest.length === 0 && g.faces[first]?.kind === 'cone' ? g.faces[first] : undefined;
    const section = band(g, w, z, entry?.id);
    if (!section) return;
    const { walls, end } = section;
    const exit = end.map((e) => g.edges[e]);
    const round = circle(section.rim.map((i) => g.edges[i])),
        bottom = circle(exit);
    const mouth = circle(entrance);
    if (
        entry &&
        (!mouth ||
            !round ||
            entry.radialSide !== 'internal' ||
            entry.surface?.kind !== 'cone' ||
            !parallel(entry.surface.axis, z) ||
            !onAxis(mouth.center, round.center, z) ||
            mouth.diameter <= round.diameter ||
            dot(minus(mouth.center, round.center), z) <= precision.linear)
    )
        return;
    if (
        round &&
        (!bottom ||
            !near(round.diameter, bottom.diameter) ||
            !onAxis(bottom.center, round.center, z) ||
            !walls.every((i) => g.faces[i].kind === 'cylinder'))
    )
        return;
    const origin = mouth?.center ?? entrance[0].start;
    const opposite = rims.get(key(end));
    const plane = opposite && g.faces[opposite.face];
    const point = !opposite && bottom ? tip(g, exit, z, bottom.center) : undefined;
    if (!point && (!plane?.normal || !parallel(plane.normal, z) || !opposite?.ordered)) return;
    const target = bottom?.center ?? exit[0].start;
    const rise = dot(minus(target, origin), z);
    if (near(rise, 0)) return;
    const boss = rise > 0,
        through = !!opposite && !opposite.outer;
    if (through) {
        if (boss || !plane?.normal || dot(plane.normal, z) > 0) return;
        // A through opening is seen from both sides. Prefer the positive model direction.
        if (!entry && (Math.abs(z.z) > precision.angular ? z.z : Math.abs(z.y) > precision.angular ? z.y : z.x) < 0)
            return;
    } else if (plane?.normal && dot(plane.normal, z) < 0) return;
    if (!entrance.every((e) => g.adjacency[e.id] === (boss ? 'concave' : 'convex'))) return;
    if (plane && !exit.every((e) => g.adjacency[e.id] === (boss || through ? 'convex' : 'concave'))) return;
    if (entry) walls.push(entry.id);
    const islands = through ? [] : (plane?.wires.filter((i) => !g.wires[i].outer) ?? []);
    const channel = !boss && !round && !islands.length ? slot(entrance) : undefined;
    const type = boss ? 'boss' : round && !islands.length ? 'hole' : channel ? 'slot' : through ? 'opening' : 'pocket';
    const subtype = boss
        ? round
            ? 'circular'
            : 'profile'
        : through
          ? 'through'
          : point
            ? 'conicalBottom'
            : (channel?.subtype ?? (round ? (islands.length ? 'annularFloor' : 'flatBottom') : 'closed'));
    const horizontal = parallel(z, up);
    return {
        type,
        subtype,
        verification: 'verifiedGeometry',
        frame: frame(origin, z, p.xDirection),
        supportFace: w.face,
        contour: w.id,
        oppositeContour: opposite?.id,
        faceIds: unique([...walls, ...(plane ? [plane.id] : [point!.face]), w.face]),
        wallFaceIds: unique(walls),
        edgeIds: unique([...boundary(w), ...section.rim, ...end]),
        ...(entry && mouth && round
            ? {
                  conicalEntry: {
                      diameter: mouth.diameter,
                      depth: dot(minus(mouth.center, round.center), z),
                      interpretations: ['countersink', 'chamfer'],
                  },
              }
            : {}),
        depth: Math.abs(rise),
        through,
        ...round,
        ...channel,
        ...(horizontal ? { zStart: origin.z, zEnd: target.z } : {}),
        ...(point
            ? { apex: point.apex, includedAngle: point.includedAngle, totalDepth: dot(minus(origin, point.apex), z) }
            : {}),
        ...(!through && plane ? { innerContours: islands } : {}),
    };
}

export function recognize(g: Graph) {
    const rims = new Map<string, Wire>();
    for (const w of g.wires) if (g.faces[w.face].normal) rims.set(key(boundary(w)), w);
    const features = g.wires.flatMap((w) => {
        const f = classify(g, w, rims);
        return f ? [{ ...f, id: 'F' + w.id, related: [] as string[], interpretations: [] as string[] }] : [];
    });
    const byContour = new Map(
        features.flatMap((f) =>
            [f.contour, ...(f.through && f.oppositeContour !== undefined ? [f.oppositeContour] : [])].map(
                (id) => [id, f] as const,
            ),
        ),
    );
    for (const f of features) {
        for (const wire of f.innerContours ?? []) {
            const child = byContour.get(wire);
            if (!child) continue;
            f.related.push(child.id);
            child.related.push(f.id);
            if (
                f.subtype === 'annularFloor' &&
                f.innerContours?.length === 1 &&
                (child.type === 'hole' || child.subtype === 'annularFloor') &&
                child.center &&
                f.center &&
                onAxis(child.center, f.center, f.frame.z) &&
                child.diameter! < f.diameter!
            ) {
                f.type = 'hole';
                f.subtype = 'stepped';
                f.interpretations.push('counterbore');
            }
        }
    }
    const covered = new Set(features.flatMap((f) => f.faceIds));
    const unresolved = g.faces
        .filter((f) => !covered.has(f.id))
        .map((f) => ({
            face: f.id,
            kind: f.kind,
            reason: f.normal ? 'planarRegionOnly' : 'noVerifiedFeature',
        }));
    return { features, unresolved };
}
