import type { OcctKernel, ShapeHandle, Vec3 } from 'occt-wasm';
import { cross, dot, minus, norm, shift, unique } from './geometry.mjs';
import { bounds, unit, vector, xyz } from './placement.mjs';

type Kind = 'face' | 'edge' | 'vertex';
type Selector = {
    kind: string;
    value: number | number[] | number[][];
    tolerance?: number;
    left: Selector;
    right: Selector;
};
export type Selection = { kind: Kind; indices?: number[]; selector?: Selector };
type Reference = { object: string; kind: Kind; index: number };
export type Measurement = { first: Reference; second?: Reference };
type Properties = Record<string, number | number[]>;

export function at<T>(items: T[], index: number) {
    if (!Number.isSafeInteger(index) || index < 1 || index > items.length)
        throw Error('Invalid element index ' + index);
    return items[index - 1];
}
function elements(k: OcctKernel, s: ShapeHandle, kind: Kind) {
    if (!['face', 'vertex', 'edge'].includes(kind)) throw Error('Invalid element kind.');
    return k.getSubShapes(s, kind);
}
const radii = (r: number) => ({ radius: r, diameter: 2 * r });
const pair = (a: number, b: number) => ({
    major_radius: a,
    minor_radius: b,
    major_diameter: 2 * a,
    minor_diameter: 2 * b,
});

function properties(k: OcctKernel, e: ShapeHandle, kind: Kind): Properties {
    if (kind === 'vertex') return { point: xyz(k.vertexPosition(e)) };
    if (kind === 'edge') {
        const c = k.curveData(e),
            p = { length: k.curveLength(e) };
        if (c.kind === 'line') return { ...p, direction: xyz(c.direction) };
        if (c.kind === 'circle')
            return { ...p, ...radii(c.radius), center: xyz(c.center), circle_center: xyz(c.center), axis: xyz(c.axis) };
        if (c.kind === 'ellipse')
            return { ...p, ...pair(c.majorRadius, c.minorRadius), center: xyz(c.center), axis: xyz(c.axis) };
        return p;
    }
    const s = k.surfaceData(e),
        p = { area: k.getSurfaceArea(e) };
    switch (s.kind) {
        case 'plane':
            return { ...p, normal: xyz(k.surfaceNormal(e, 0, 0)) };
        case 'cylinder':
            return { ...p, ...radii(s.radius), axis: xyz(s.axis), axis_origin: xyz(s.location) };
        case 'sphere':
            return { ...p, ...radii(s.radius), center: xyz(s.location) };
        case 'torus':
            return { ...p, ...pair(s.majorRadius, s.minorRadius), axis: xyz(s.axis), center: xyz(s.location) };
        case 'cone':
            return {
                ...p,
                ...radii(s.refRadius),
                axis: xyz(s.axis),
                axis_origin: xyz(s.location),
                semi_angle: Math.abs((s.semiAngle * 180) / Math.PI),
                apex: xyz(shift(s.location, s.axis, -s.refRadius / Math.tan(s.semiAngle))),
            };
        default:
            return p;
    }
}
export function measure(k: OcctKernel, world: (name: string) => ShapeHandle, q: Measurement) {
    function item(r: Reference) {
        const shape = at(elements(k, world(r.object), r.kind), r.index);
        return { shape, p: properties(k, shape, r.kind) };
    }
    const { shape: first, p: a } = item(q.first);
    if (!q.second) return { properties: a };
    const { shape: second, p: b } = item(q.second);
    const { distance, pointOnA, pointOnB } = k.closestPoints(first, second);
    const delta = minus(pointOnB, pointOnA);
    const extra: Record<string, number> = {};
    const x = a.normal ?? a.direction ?? a.axis,
        y = b.normal ?? b.direction ?? b.axis;
    if (Array.isArray(x) && Array.isArray(y)) {
        const d = dot(vector(x), vector(y)),
            angle = (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
        extra.angle = !!a.normal !== !!b.normal ? 90 - angle : angle;
        extra.supplementary_angle = 180 - extra.angle;
        if (a.normal && b.normal && Math.abs(d) > 1 - 1e-10) extra.normal_distance = Math.abs(dot(delta, vector(x)));
    }
    if (Array.isArray(a.center) && Array.isArray(b.center))
        extra.center_distance = norm(minus(vector(a.center), vector(b.center)));
    return {
        measurement: {
            distance,
            first: xyz(pointOnA),
            second: xyz(pointOnB),
            delta: xyz(delta),
            first_properties: a,
            second_properties: b,
            ...extra,
        },
    };
}
export function eligible(k: OcctKernel, s: ShapeHandle) {
    const { offsets } = k.ancestorsIndexed(s, 'edge', 'face');
    return (i: number) => offsets[i] - offsets[i - 1] === 2;
}
export function faceEdges(k: OcctKernel, s: ShapeHandle, face: ShapeHandle) {
    return unique(k.subShapesIndexed(s, face, 'edge').map((i) => i + 1));
}
export function topologyReport(k: OcctKernel, s: ShapeHandle, object: string, kind?: string) {
    const modifiable = eligible(k, s);
    return {
        object,
        vertices:
            !kind || kind === 'vertex'
                ? elements(k, s, 'vertex').map((e, i) => ({ index: i + 1, ...properties(k, e, 'vertex') }))
                : undefined,
        edges:
            !kind || kind === 'edge'
                ? elements(k, s, 'edge').map((e, i) => ({
                      index: i + 1,
                      modifiable: modifiable(i + 1),
                      ...properties(k, e, 'edge'),
                  }))
                : undefined,
        faces:
            !kind || kind === 'face'
                ? elements(k, s, 'face').map((e, i) => ({
                      index: i + 1,
                      edges: faceEdges(k, s, e),
                      ...properties(k, e, 'face'),
                  }))
                : undefined,
    };
}
export function select(k: OcctKernel, s: ShapeHandle, q: Selection) {
    const items = elements(k, s, q.kind),
        all = items.map((_, i) => i + 1).filter(q.kind === 'edge' ? eligible(k, s) : () => true);
    const center = (e: ShapeHandle): Vec3 =>
        q.kind === 'edge'
            ? k.getLinearCenterOfMass(e)
            : q.kind === 'face'
              ? k.getSurfaceCenterOfMass(e)
              : k.vertexPosition(e);
    function run({ kind, value, tolerance = 1e-6, left, right }: Selector): number[] {
        if (['union', 'difference', 'intersection'].includes(kind)) {
            const a = run(left),
                b = new Set(run(right));
            return kind === 'union' ? unique([...a, ...b]) : a.filter((i) => b.has(i) === (kind === 'intersection'));
        }
        const v = value as number[];
        if (kind === 'adjacent' || kind === 'common_edges') {
            const faces = elements(k, s, 'face');
            const groups = v.map((i) => faceEdges(k, s, at(faces, i)));
            if (kind === 'common_edges' && groups.length < 2) throw Error('Select at least two faces.');
            if (kind === 'common_edges' && q.kind === 'edge')
                return all.filter((i) => groups.every((g) => g.includes(i)));
            if (kind === 'adjacent' && q.kind === 'face')
                return all.filter(
                    (i) =>
                        !v.includes(i) && faceEdges(k, s, faces[i - 1]).some((j) => groups.some((g) => g.includes(j))),
                );
            throw Error('Selector and element kind do not match.');
        }
        if (['nearest', 'top', 'bottom'].includes(kind)) {
            const target = kind === 'nearest' ? k.makeVertex(v[0], v[1], v[2]) : undefined;
            const n = target === undefined ? unit(vector(v ?? [0, 0, 1])) : undefined;
            const d = all.map((i) =>
                target === undefined
                    ? dot(center(items[i - 1]), n!) * (kind === 'top' ? -1 : 1)
                    : k.closestPoints(items[i - 1], target).distance,
            );
            const min = d.reduce((a, b) => Math.min(a, b), Infinity);
            return all.filter((_, i) => d[i] <= min + tolerance);
        }
        return all.filter((i) => {
            const e = items[i - 1];
            if (kind === 'box') {
                const [a, b] = value as number[][];
                if (a.some((lo, j) => lo > b[j])) throw Error('Expected ordered box corners.');
                return bounds(k, e).every(([lo, hi], j) => lo >= a[j] - tolerance && hi <= b[j] + tolerance);
            }
            if (kind === 'cylinder') return q.kind === 'face' && k.surfaceData(e).kind === 'cylinder';
            if (kind === 'radius' && q.kind === 'face' && k.surfaceData(e).kind !== 'cylinder') return false;
            const p = properties(k, e, q.kind);
            if (kind === 'normal' || kind === 'parallel') {
                const d = kind === 'normal' ? p.normal : p.direction;
                return (
                    Array.isArray(d) &&
                    (kind === 'normal'
                        ? norm(minus(unit(vector(v)), vector(d)))
                        : norm(cross(unit(vector(v)), vector(d)))) <= tolerance
                );
            }
            if (!['length', 'area', 'radius'].includes(kind)) throw Error('Unknown topology selector ' + kind);
            return typeof p[kind] === 'number' && Math.abs(p[kind] - Number(value)) <= tolerance;
        });
    }
    if (q.indices) {
        for (const i of q.indices) at(items, i);
        return unique(q.indices);
    }
    if (!q.selector) throw Error('Missing topology selector.');
    return run(q.selector);
}
