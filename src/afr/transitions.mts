import type { Graph, Face } from './topology.mjs';
import { parallel, dot, minus, precision, frame, onAxis } from './geometry.mjs';

function supports(g: Graph, f: Face) {
    return f.edges.flatMap((id) => {
        const edge = g.edges[id];
        const neighbor = edge.faces.find((i) => i !== f.id);
        return neighbor === undefined || edge.faces.length !== 2
            ? []
            : [{ edge, face: g.faces[neighbor], join: g.adjacency[id] }];
    });
}

// A bevel between perpendicular planes is geometrically measurable even
// when the design intent (profile cut or edge chamfer) is unknowable.
function bevel(g: Graph, f: Face) {
    const n = f.normal;
    if (!n || f.wires.length !== 1 || f.edges.length !== 4) return [];
    const sides = supports(g, f).filter(
        (s) => s.edge.curve.kind === 'line' && s.face.normal && Math.abs(dot(s.face.normal, n)) > precision.angular,
    );
    if (sides.length !== 2) return [];
    const [a, b] = sides;
    if (
        a.edge.curve.kind !== 'line' ||
        b.edge.curve.kind !== 'line' ||
        !parallel(a.edge.curve.direction, b.edge.curve.direction) ||
        Math.abs(dot(a.face.normal!, b.face.normal!)) > precision.angular ||
        a.join !== b.join ||
        (a.join !== 'convex' && a.join !== 'concave')
    )
        return [];
    const span = minus(a.edge.start, b.edge.start);
    return [
        {
            face: f.id,
            type: 'planarBevel',
            supportFaces: [a.face.id, b.face.id],
            edgeIds: [a.edge.id, b.edge.id],
            frame: frame(a.edge.start, n, a.edge.curve.direction),
            offsets: [Math.abs(dot(span, b.face.normal!)), Math.abs(dot(span, a.face.normal!))],
            interpretations: ['chamfer', 'profile'],
        },
    ];
}

function blend(g: Graph, f: Face) {
    const s = f.surface;
    if (s?.kind !== 'cylinder' && s?.kind !== 'torus') return [];
    const contacts = supports(g, f).filter(({ edge, face, join }) => {
        if (join !== 'tangent') return false;
        if (s.kind === 'cylinder')
            return face.normal && edge.curve.kind === 'line' && parallel(edge.curve.direction, s.axis);
        if (
            edge.curve.kind !== 'circle' ||
            !parallel(edge.curve.axis, s.axis) ||
            !onAxis(edge.curve.center, s.location, s.axis)
        )
            return false;
        const surface = face.surface;
        if (face.normal) return parallel(face.normal, s.axis);
        return (
            (surface?.kind === 'cylinder' || surface?.kind === 'cone') &&
            parallel(surface.axis, s.axis) &&
            onAxis(surface.location, s.location, s.axis)
        );
    });
    if (contacts.length !== 2 || contacts[0].face.id === contacts[1].face.id) return [];
    return [
        {
            face: f.id,
            type: 'tangentRadius',
            supportFaces: contacts.map((c) => c.face.id),
            edgeIds: contacts.map((c) => c.edge.id),
            frame: frame(s.location, s.axis, s.xDirection),
            radius: s.kind === 'torus' ? s.minorRadius : s.radius,
            interpretations: ['fillet', 'profile'],
        },
    ];
}

export function transitions(g: Graph) {
    return [...g.faces.flatMap((f) => bevel(g, f)), ...g.faces.flatMap((f) => blend(g, f))];
}
