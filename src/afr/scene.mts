import type { Color3, OcctKernel, ShapeHandle, Vec3 } from 'occt-wasm';
import { readFile } from 'node:fs/promises';
import type { SolidRequest } from './node.js';
import { stepInstances, stepText } from './exchange.mjs';
import { at, measure, select, topologyReport, type Measurement, type Selection } from './measure.mjs';
import { primitive, boolean, hole, finishEdges, support, type Action, type Spec } from './features.mjs';
import { dot, minus } from './geometry.mjs';
import { topology } from './topology.mjs';
import { recognize } from './recognition.mjs';
import {
    translation,
    transform,
    identity,
    around,
    rotate,
    scale,
    plane,
    axis,
    multiply,
    inverse,
    point,
    vector,
    zero,
    times,
    bounds,
    xyz,
} from './placement.mjs';

type Feature = {
    before: ShapeHandle;
    after: ShapeHandle;
    matrix: number[];
    resultMatrix: number[];
    action: Action;
    index: number;
    tool?: ShapeHandle;
};
interface Body {
    shape: ShapeHandle;
    matrix: number[];
    name: string;
    kind: string;
    visible: boolean;
    source?: string;
    pivot: Vec3;
    pivot_mode: string;
    section?: [string, number, boolean];
    material?: string | null;
    features: Feature[];
    assembly?: { path: string[] };
    color?: Color3;
}
function body(name: string, kind: string, shape: ShapeHandle, matrix = identity): Body {
    return { shape, name, kind, matrix, pivot: zero, pivot_mode: 'origin', visible: true, features: [] };
}
function pivot(k: OcctKernel, b: Body) {
    if (b.pivot_mode === 'custom') return b.pivot;
    if (b.pivot_mode === 'origin') return zero;
    return vector(bounds(k, b.shape).map(([l, h]) => (b.pivot_mode === 'min' ? l : (l + h) / 2)));
}
function placements(a: Action, p: Vec3) {
    const circular = a.op === 'circular_array';
    const [nx, ny] = circular ? [a.count, 1] : a.counts;
    if (nx * ny > 1000) throw Error('Array exceeds the scene limit.');
    const angle = a.angle ?? (circular ? 360 : 0);
    const step = angle / (Math.abs(angle) === 360 ? nx : nx - 1);
    const basis = multiply(plane(a.plane), rotate('Z', angle));
    return Array.from({ length: nx * ny - 1 }, (_, i) => {
        const j = i + 1;
        if (!circular)
            return translation(point(basis, { x: (j % nx) * a.steps[0], y: Math.floor(j / nx) * a.steps[1], z: 0 }));
        const m = around(rotate(a.axis ?? 'Z', j * step), vector(a.center));
        return a.rotate_copies === false ? translation(minus(point(m, p), p)) : m;
    });
}
function clip(k: OcctKernel, s: ShapeHandle, [direction, offset, positive]: NonNullable<Body['section']>) {
    const n = axis(direction);
    return k.common(s, k.halfSpace(times(n, offset), times(n, positive ? 1 : -1)));
}
function exact(b: Body) {
    if (b.kind === 'stl') throw Error('This operation requires a B-Rep body.');
    return b.shape;
}

function holesAt(k: OcctKernel, shape: ShapeHandle, kind: string, index: number) {
    const graph = topology(k, shape);
    const recognized = recognize(graph) as unknown as {
        features?: Array<Record<string, unknown>>;
    };
    const holes = (recognized.features ?? [])
        .filter((feature) => {
            if (feature.type !== 'hole') return false;
            const ids = kind === 'face' ? feature.wallFaceIds : feature.edgeIds;
            return Array.isArray(ids) && ids.includes(index - 1);
        })
        .map((feature) => ({
            subtype: feature.subtype,
            diameter: feature.diameter,
            depth: feature.depth,
            through: feature.through,
            ...(typeof feature.totalDepth === 'number' ? { totalDepth: feature.totalDepth } : {}),
            ...(feature.conicalEntry ? { conicalEntry: feature.conicalEntry } : {}),
        }));
    if (holes.length || kind !== 'face') return holes;
    const face = graph.faces[index - 1];
    const surface = face?.surface;
    if (!face || face.kind !== 'cylinder' || face.radialSide !== 'internal' || surface?.kind !== 'cylinder')
        return holes;
    const ends = face.edges.flatMap((edge) => {
        const item = graph.edges[edge];
        return [item.start, item.end];
    });
    if (!ends.length) return holes;
    const positions = ends.map((point) => dot(minus(point, surface.location), surface.axis));
    const depth = Math.max(...positions) - Math.min(...positions);
    const fullCylinder = Math.abs(face.area - 2 * Math.PI * surface.radius * depth);
    if (!(depth > 1e-7) || fullCylinder > 1e-6 * Math.max(1, face.area)) return holes;
    return [{ diameter: 2 * surface.radius, depth }];
}

export async function evaluateScene(k: OcctKernel, request: SolidRequest, imported?: ShapeHandle) {
    const recipe = request.recipe as { objects: Spec[]; actions?: Action[] };
    let bodies = new Map<string, Body>();
    const get = (name?: string) => {
        const b = name ? bodies.get(name) : bodies.size === 1 ? [...bodies.values()][0] : undefined;
        if (!b) throw Error('Select an existing body' + (name ? ' (' + name + ')' : '') + '.');
        return b;
    };
    const placed = (b: Body) => transform(k, b.shape, b.matrix);
    const world = (name: string) => {
        const b = get(name);
        return transform(k, exact(b), b.matrix);
    };
    const add = (b: Body) => {
        if (bodies.size >= 1000 || bodies.has(b.name))
            throw Error('Duplicate body name or scene limit exceeded: ' + b.name);
        bodies.set(b.name, b);
    };
    function unique(name: string) {
        let candidate = name;
        for (let i = 2; bodies.has(candidate); i++) candidate = name + '[' + i + ']';
        return candidate;
    }
    for (const spec of recipe.objects) {
        const { name, source, transform: t } = spec;
        let m = scale(t?.scale ?? 1, t?.mirror);
        for (const [axis, angle] of t?.rotate ?? []) m = multiply(rotate(axis, angle), m);
        if (t?.translate) m = multiply(translation(vector(t.translate)), m);
        if (source) {
            if (imported !== undefined) {
                add({ ...body(name, 'step', imported, m), source });
                continue;
            }
            const bytes = await readFile(source);
            if (spec.assembly) {
                for (const part of stepInstances(k, stepText(bytes))) {
                    const path = [name, ...part.path];
                    add({
                        ...body(unique(path.join('/')), 'step', part.shape, multiply(m, part.placement)),
                        source,
                        assembly: { path },
                        color: part.color,
                    });
                }
            } else {
                const mesh = /\.stl$/i.test(source);
                add({
                    ...body(name, mesh ? 'stl' : 'step', mesh ? k.importStl(bytes) : k.importStep(stepText(bytes)), m),
                    source,
                });
            }
        } else if (spec.boolean)
            add(body(name, spec.boolean, boolean(k, spec.boolean, world(spec.base), world(spec.tool)), m));
        else add(body(name, spec.primitive, primitive(k, spec), m));
    }

    function feature(b: Body, a: Action, index: number, tool?: ShapeHandle): Body {
        const before = exact(b),
            matrix = b.matrix;
        let resultMatrix = identity,
            after: ShapeHandle;
        switch (a.op) {
            case 'hole':
                after = hole(k, placed(b), a);
                break;
            case 'boolean':
                after = boolean(k, a.operation, placed(b), tool!);
                break;
            case 'fillet':
            case 'chamfer':
                after = finishEdges(k, before, matrix, a);
                resultMatrix = matrix;
                break;
            case 'rectangular_array':
            case 'circular_array': {
                const original = b.features.find((f) => f.index === a.source_action);
                if (!original) throw Error('Feature array source is unavailable.');
                // Apply the material added/removed by the selected operation, in the current frame.
                const delta = multiply(matrix, inverse(original.resultMatrix));
                const left = transform(k, original.before, multiply(delta, original.matrix));
                const right = transform(k, original.after, matrix);
                const cut = k.cut(left, right),
                    join = k.cut(right, left);
                const remove = k.getVolume(cut) > 1e-8,
                    append = k.getVolume(join) > 1e-8;
                if (!remove && !append) throw Error('Empty feature array source.');
                after = placed(b);
                for (const m of placements(a, k.getCenterOfMass(remove ? cut : join))) {
                    if (remove) after = k.cut(after, transform(k, cut, m));
                    if (append) after = k.fuse(after, transform(k, join, m));
                }
                break;
            }
            default:
                throw Error('Unsupported feature ' + a.op);
        }
        if (!k.isValid(after) || !k.getSubShapes(after, 'face').length) throw Error('Invalid or empty feature result.');
        const next = {
            ...b,
            shape: after,
            matrix: resultMatrix,
            section: undefined,
            features: [...b.features, { before, after, matrix, resultMatrix, action: a, index, tool }],
        };
        if (resultMatrix === identity) next.pivot_mode = 'origin';
        next.pivot = pivot(k, next);
        return next;
    }
    function edit(b: Body, a: Action) {
        const first = at(b.features, a.index + 1);
        let rebuilt = { ...b, shape: first.before, matrix: first.matrix, features: b.features.slice(0, a.index) };
        let prior = first.matrix;
        for (const f of b.features.slice(a.index)) {
            rebuilt.matrix = multiply(multiply(f.matrix, inverse(prior)), rebuilt.matrix);
            prior = f.resultMatrix;
            if (f === first && a.op === 'delete_feature') continue;
            const patch = f === first ? a.parameters : undefined;
            const op = { ...f.action, ...patch, op: f.action.op } as Action;
            rebuilt = feature(rebuilt, op, f.index, patch?.tool ? world(patch.tool) : f.tool);
        }
        rebuilt.matrix = multiply(multiply(b.matrix, inverse(prior)), rebuilt.matrix);
        return rebuilt;
    }
    function measured(a: Measurement) {
        const result = measure(k, world, a);
        if (a.second || (a.first.kind !== 'face' && a.first.kind !== 'edge')) return result;
        const properties = 'properties' in result ? result.properties : undefined;
        if (!properties || typeof properties.radius !== 'number') return result;
        const holes = holesAt(k, world(a.first.object), a.first.kind, a.first.index);
        return holes.length ? { ...result, holes } : result;
    }
    function apply(a: Action, index: number): unknown {
        if (a.op === 'measure') return measured(a);
        if (a.op === 'create') {
            const basis = a.face ? support(k, world(a.object), a.face).matrix : plane(a.plane);
            const m = multiply(basis, translation(vector(a.offsets)));
            const name = a.name ?? unique(a.primitive);
            add(body(name, a.primitive, primitive(k, { ...a.parameters, primitive: a.primitive }), m));
            return { object: name, kind: a.primitive, parameters: a.parameters };
        }
        const b = get(a.object),
            object = b.name;
        const next = { ...b };
        const p = point(b.matrix, b.pivot);
        switch (a.op) {
            case 'select':
                return { object, kind: a.select.kind, indices: select(k, exact(b), a.select) };
            case 'diagnose': {
                const valid = k.isValid(exact(b));
                return { object, valid, issues: valid ? [] : ['Invalid B-Rep'] };
            }
            case 'copy':
                add({ ...b, name: a.name });
                return { object: a.name };
            case 'delete':
                bodies.delete(object);
                return { object };
            case 'visible':
                next.visible = a.value;
                break;
            case 'material':
                next.material = a.material;
                break;
            case 'section':
                next.section = [a.axis, a.offset, a.positive ?? true];
                break;
            case 'clear_section':
                next.section = undefined;
                break;
            case 'position':
                next.matrix = multiply(translation(minus(vector(a.point), p)), b.matrix);
                next.section = undefined;
                break;
            case 'pivot':
                next.pivot_mode = a.mode;
                next.pivot = a.mode === 'custom' ? vector(a.point) : pivot(k, next);
                next.section = undefined;
                break;
            case 'rotate':
            case 'scale':
            case 'mirror': {
                const change =
                    a.op === 'rotate' ? rotate(a.axis, a.angle) : a.op === 'scale' ? scale(a.factor) : scale(1, a.axis);
                next.matrix = multiply(around(change, p), b.matrix);
                next.section = undefined;
                break;
            }
            case 'split': {
                const shape = world(object);
                const pieces = [true, false].map((side) =>
                    k.getSubShapes(clip(k, shape, [a.axis, a.offset, side]), 'solid'),
                );
                if (pieces.some((group) => !group.length)) throw Error('Plane does not split this body.');
                bodies.delete(object);
                const objects = pieces.flat().map((shape, i) => {
                    const name = object + '.split' + (i + 1);
                    add({ ...b, ...body(name, b.kind, shape), visible: b.visible, section: undefined });
                    return name;
                });
                return { objects };
            }
            case 'rectangular_array':
            case 'circular_array':
                if (a.source_action === undefined) {
                    const objects = placements(a, p).map((m) => {
                        const name = unique(object);
                        add({ ...b, name, matrix: multiply(m, b.matrix), section: undefined });
                        return name;
                    });
                    return { object, objects };
                }
                bodies.set(object, feature(b, a, index));
                return { object };
            case 'boolean':
                if (a.tool === object) throw Error('Choose a different tool body.');
                bodies.set(object, feature(b, a, index, world(a.tool)));
                bodies.delete(a.tool);
                return { object };
            case 'hole':
            case 'fillet':
            case 'chamfer':
                bodies.set(object, feature(b, a, index));
                return { object };
            case 'edit_feature':
            case 'delete_feature':
                bodies.set(object, edit(b, a));
                return { object };
            default:
                throw Error('Unsupported OCCT action ' + a.op);
        }
        bodies.set(object, next);
        return { object };
    }
    const undo: Map<string, Body>[] = [],
        redo: Map<string, Body>[] = [];
    const actions = (recipe.actions ?? []).map((a, i) => {
        try {
            if (a.op === 'undo' || a.op === 'redo') {
                const [from, to] = a.op === 'undo' ? [undo, redo] : [redo, undo];
                if (!from.length) throw Error('Nothing to ' + a.op);
                to.push(bodies);
                bodies = from.pop()!;
                return { op: a.op, objects: [...bodies.keys()] };
            }
            if (!['measure', 'diagnose', 'select'].includes(a.op)) {
                undo.push(bodies);
                bodies = new Map(bodies);
                redo.length = 0;
            }
            return { op: a.op, ...(apply(a, i) as object) };
        } catch (e) {
            throw Error('actions[' + i + '] ' + a.op + ': ' + (e instanceof Error ? e.message : String(e)));
        }
    });
    const base = { status: 'ok', scene: request.file, actions };
    if (request.method === 'measure') return { ...base, ...measured(request.query as Measurement) };
    if (request.method === 'topology' || request.method === 'select') {
        const b = get(request.object);
        if (request.method === 'topology')
            return { ...base, ...topologyReport(k, world(b.name), b.name, request.kind) };
        const q = request.query as Selection;
        return { ...base, object: b.name, kind: q.kind, indices: select(k, exact(b), q) };
    }
    const selected = request.object ? [get(request.object)] : [...bodies.values()];
    if (request.method === 'export') {
        const items = selected.filter((b) => !request.visibleOnly || b.visible);
        if (!items.length) throw Error('No bodies to export.');
        const report = { ...base, object: items.length === 1 ? items[0].name : 'scene' };
        if (request.format === 'stl') return { report, data: k.exportStl(k.makeCompound(items.map(placed))) };
        const doc = k.createXCAFDocument();
        try {
            for (const b of items) {
                const s = world(b.name);
                if (!k.isValid(s) || !k.getSubShapes(s, 'face').length) throw Error('Invalid or empty body ' + b.name);
                doc.addShape(s, { name: b.name, color: b.color });
            }
            return { report, data: doc.exportSTEP() };
        } finally {
            doc.close();
        }
    }
    const meshes: string[] = [],
        meshNames: string[] = [];
    const objects = selected.map((b) => {
        const s = placed(b);
        const triangles = k.meshShape(s).triangleCount;
        if (request.method === 'preview' && (b.visible || request.object)) {
            const display = b.section ? clip(k, s, b.section) : s;
            const mesh = k.exportStl(display);
            meshes.push(Buffer.from(mesh).toString('base64'));
            meshNames.push(b.name);
        }
        const volume = k.getVolume(s);
        return {
            name: b.name,
            visible: b.visible,
            kind: b.kind,
            source: b.source ?? null,
            assembly: b.assembly ?? null,
            section: b.section ?? null,
            pivot: xyz(b.pivot),
            pivot_mode: b.pivot_mode,
            material: b.material ?? null,
            mass_kg: null,
            features: b.features.map(({ action }) => ({ ...action, kind: action.operation ?? action.op })),
            area: k.getSurfaceArea(s),
            volume,
            center_of_mass: volume ? xyz(k.getCenterOfMass(s)) : null,
            bounds: bounds(k, s),
            triangles,
        };
    });
    const report = { ...base, objects };
    return request.method === 'preview' ? { report, meshes, meshNames } : report;
}
