import type { OcctKernel, ShapeHandle, Vec3 } from 'occt-wasm';
import { readFileSync } from 'node:fs';
import { cross, dot, minus, norm, shift, up } from './geometry.mjs';
import { frame, point, radians, times, unit, xyz, X, Y, zero, bounds, transform } from './placement.mjs';
import { at, eligible, faceEdges, select, type Selection, type Measurement } from './measure.mjs';

export interface Spec {
    name: string;
    primitive: string;
    source?: string;
    assembly?: boolean;
    boolean: string;
    base: string;
    tool: string;
    size?: number[];
    height?: number;
    radius?: number;
    top_radius?: number;
    major_radius?: number;
    minor_radius?: number;
    sides?: number;
    transform?: { translate?: number[]; rotate?: [string, number][]; scale?: number; mirror?: string };
}
// Fields have been checked against the scene v1 catalog before evaluation.
export interface Action extends Measurement {
    op: string;
    object: string;
    name: string;
    primitive: string;
    parameters: Spec;
    plane: string;
    axis: string;
    offset: number;
    positive?: boolean;
    angle: number;
    point: number[];
    mode: string;
    value: boolean;
    factor: number;
    material: string | null;
    face: number;
    offsets: number[];
    kind: string;
    diameter: number;
    thread?: { diameter: number; pitch: number };
    through?: boolean;
    depth: number;
    drill_angle?: number;
    chamfer_width: number;
    chamfer_angle?: number;
    head_diameter: number;
    head_depth: number;
    head_angle?: number;
    tool: string;
    operation: string;
    size: number;
    size2?: number;
    reference_face: number;
    select: Selection;
    source_action?: number;
    counts: number[];
    steps: number[];
    count: number;
    center: number[];
    rotate_copies?: boolean;
    index: number;
    indices: number[];
    from_step: number;
}
export function primitive(k: OcctKernel, p: Spec) {
    const [dx, dy, dz] = p.size ?? [20, 20, 20],
        h = p.height ?? 20,
        r = p.radius ?? 10,
        t = p.top_radius ?? 0;
    const height = Math.abs(h);
    const signed = (s: ShapeHandle) => (h < 0 ? transform(k, s, frame(X, Y, times(up, -1))) : s);
    switch (p.primitive) {
        case 'box':
            return k.makeBoxFromCorners(zero, { x: dx, y: dy, z: dz });
        case 'cylinder':
            return signed(k.makeCylinder(r, height));
        case 'sphere':
            return k.makeSphere(r);
        case 'cone':
            return signed(r === t ? k.makeCylinder(r, height) : k.makeCone(r, t, height));
        case 'torus':
            return k.makeTorus(p.major_radius ?? 15, p.minor_radius ?? 5);
        case 'prism':
        case 'pyramid': {
            const sides = p.sides ?? (p.primitive === 'prism' ? 3 : 4);
            const polygon = (radius: number, z: number) => {
                const vertices = Array.from({ length: sides }, (_, i) => ({
                    x: radius * Math.cos((2 * Math.PI * i) / sides),
                    y: radius * Math.sin((2 * Math.PI * i) / sides),
                    z,
                }));
                return k.makeWire(vertices.map((p, i) => k.makeLineEdge(p, vertices[(i + 1) % sides])));
            };
            if (p.primitive === 'prism' || t === r) return k.extrude(k.makeFace(polygon(r, 0)), 0, 0, h);
            if (!r || !t) {
                const z = r ? 0 : h,
                    tip = { x: 0, y: 0, z: r ? h : 0 };
                const vertices = Array.from({ length: sides }, (_, i) => ({
                    x: (r || t) * Math.cos((2 * Math.PI * i) / sides),
                    y: (r || t) * Math.sin((2 * Math.PI * i) / sides),
                    z,
                }));
                const face = (points: Vec3[]) =>
                    k.makeFace(k.makeWire(points.map((p, i) => k.makeLineEdge(p, points[(i + 1) % points.length]))));
                return k.sewAndSolidify([
                    face([...vertices].reverse()),
                    ...vertices.map((p, i) => face([p, vertices[(i + 1) % sides], tip])),
                ]);
            }
            return k.loft([polygon(r, 0), polygon(t, h)], true, true);
        }
        default:
            throw Error('Unknown primitive ' + p.primitive);
    }
}
export function boolean(k: OcctKernel, op: string, a: ShapeHandle, b: ShapeHandle) {
    switch (op) {
        case 'union':
            return k.fuse(a, b);
        case 'cut':
            return k.cut(a, b);
        case 'intersection':
            return k.common(a, b);
        default:
            throw Error('Unknown boolean operation ' + op);
    }
}
export function support(k: OcctKernel, shape: ShapeHandle, i: number) {
    const face = at(k.getSubShapes(shape, 'face'), i),
        s = k.surfaceData(face);
    if (s.kind !== 'plane') throw Error('Select a planar face.');
    const n = k.surfaceNormal(face, 0, 0);
    return {
        n,
        location: s.location,
        matrix: frame(s.xDirection, cross(n, s.xDirection), n, k.getSurfaceCenterOfMass(face)),
    };
}

function threadDiameter(thread: NonNullable<Action['thread']>) {
    const { threads } = JSON.parse(readFileSync(new URL('./threads.json', import.meta.url), 'utf8')) as {
        threads: { diameter_mm: number; [key: string]: number | null | { pitch_mm: number; hole_mm: number } }[];
    };
    const sizes = threads.find((x) => x.diameter_mm === thread.diameter);
    for (const entry of Object.values(sizes ?? {}))
        if (entry && typeof entry === 'object' && entry.pitch_mm === thread.pitch) return entry.hole_mm;
    throw Error('Unknown thread diameter or pitch.');
}
function tangent(angle: number) {
    if (!(angle > 0 && angle < 180)) throw Error('Invalid included angle.');
    return Math.tan(radians(angle) / 2);
}
export function hole(k: OcctKernel, s: ShapeHandle, a: Action) {
    const { n, location } = support(k, s, a.face);
    const abs = xyz(n).map(Math.abs),
        axis = abs.indexOf(Math.max(...abs));
    const project = (v: Vec3) => shift(v, n, -dot(v, n));
    const x = unit(project(axis === 0 ? Y : X)),
        v = project(axis === 2 ? Y : up),
        y = unit(shift(v, x, -dot(v, x)));
    const [u, w] = a.offsets ?? [0, 0];
    const p = shift(shift(times(n, dot(n, location)), x, u), y, w);
    const inward = times(n, -1),
        m = frame(x, cross(inward, x), inward, p);
    const diameter = a.thread ? threadDiameter(a.thread) : a.diameter;
    if (!(diameter > 0) || (a.diameter !== undefined && Math.abs(diameter - a.diameter) > 1e-8))
        throw Error('Invalid drill diameter.');
    const r = diameter / 2,
        angle = a.drill_angle ?? 118;
    const depth = a.through ? Math.hypot(...bounds(k, s).map(([lo, hi]) => hi - lo)) + 1 : a.depth;
    if (!(depth > 0) || (a.through && a.depth !== undefined)) throw Error('Specify depth only for a blind hole.');
    let tool = k.makeCylinder(r, depth);
    if (!a.through && angle !== 0) {
        tool = k.fuse(tool, k.translate(k.makeCone(r, 0, r / tangent(angle)), 0, 0, depth));
    }
    if (a.kind && a.kind !== 'simple') {
        const head = a.kind === 'chamfer' ? r + a.chamfer_width : a.head_diameter / 2;
        const entry =
            a.kind === 'counterbore' ? a.head_depth : (head - r) / tangent(a.chamfer_angle ?? a.head_angle ?? 90);
        if (!(head > r && entry > 0) || (!a.through && entry >= depth)) throw Error('Invalid hole entry dimensions.');
        tool = k.fuse(tool, a.kind === 'counterbore' ? k.makeCylinder(head, entry) : k.makeCone(head, r, entry));
    }
    const result = k.cut(s, transform(k, tool, m));
    if (k.getVolume(result) >= k.getVolume(s)) throw Error('Hole does not intersect the body.');
    return result;
}
export function finishEdges(k: OcctKernel, s: ShapeHandle, m: number[], a: Action) {
    const solids = k.getSubShapes(s, 'solid');
    if (solids.length !== 1)
        throw Error(a.op === 'fillet' ? 'Fillet requires a single solid.' : 'Chamfer requires a single solid.');
    const solid = solids[0];
    const faces = k.getSubShapes(solid, 'face'),
        edges = k.getSubShapes(solid, 'edge');
    const indices = select(k, solid, a.select),
        allowed = eligible(k, solid);
    const list =
        a.select.kind === 'face'
            ? [...new Set(indices.flatMap((i) => faceEdges(k, s, at(faces, i))))].filter(allowed)
            : indices;
    if (!list.length || !list.every(allowed) || a.select.kind === 'vertex') throw Error('Select modifiable edges.');
    const items = list.map((i) => at(edges, i));
    const factor = norm(minus(point(m, X), point(m, zero))),
        d = a.size / factor;
    if (a.op === 'fillet') return k.fillet(solid, items, d);
    if (a.size2 === undefined) return k.chamfer(solid, items, d);
    if (items.length !== 1) throw Error('Select one edge for an asymmetric chamfer.');
    return k.chamferAsymmetric(solid, items[0], d, a.size2 / factor, at(faces, a.reference_face));
}
