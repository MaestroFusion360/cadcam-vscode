import { stepText } from './exchange.mjs';
import { OcctKernel, type ShapeHandle } from 'occt-wasm';
import { parallel, precision, up, tau } from './geometry.mjs';
import { topology, type Graph } from './topology.mjs';
import { recognize } from './recognition.mjs';
import { ledges, profiles } from './profiles.mjs';
import { transitions } from './transitions.mjs';

export interface Options {
    points?: readonly (readonly [number, number])[];
}

function regions(g: Graph) {
    return g.faces
        .flatMap((f) => {
            if (f.surface?.kind !== 'plane' || !f.normal || !parallel(f.normal, up)) return [];
            const outer = f.wires.find((i) => g.wires[i].outer);
            if (outer === undefined) throw Error('Planar face has no outer wire.');
            return [
                {
                    face: f.id,
                    z: f.surface.location.z,
                    normalZ: f.normal.z,
                    area: f.area,
                    outer,
                    inner: f.wires.filter((i) => i !== outer),
                },
            ];
        })
        .sort((a, b) => b.z - a.z || b.area - a.area);
}

function contours(g: Graph) {
    return g.wires
        .filter((w) => {
            const n = g.faces[w.face].normal;
            return n && parallel(n, up);
        })
        .map((w) => ({
            id: w.id,
            face: w.face,
            outer: w.outer,
            ordered: w.ordered,
            segments: w.uses.map(({ edge, reversed }) => {
                const { start, end, curve: c, faces } = g.edges[edge];
                const base = {
                    edge,
                    adjacent: faces.find((i) => i !== w.face),
                    start: reversed ? end : start,
                    end: reversed ? start : end,
                };
                if (c.kind === 'circle') {
                    const sweep = (c.last - c.first) * (reversed ? -1 : 1) * Math.sign(c.axis.z);
                    return {
                        ...base,
                        kind: Math.abs(Math.abs(sweep) - tau) <= precision.angular ? 'circle' : 'arc',
                        center: c.center,
                        radius: c.radius,
                        sweep,
                    };
                }
                return { ...base, kind: c.kind };
            }),
        }));
}

export function inspectShape(k: OcctKernel, shape: ShapeHandle, { points = [] }: Options = {}) {
    if (!Array.isArray(points) || points.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite)))
        throw Error('Expected finite [x, y] points.');
    if (!k.isValid(shape)) throw Error('Invalid B-Rep after STEP transfer.');
    const mark = k.checkpoint();
    try {
        const g = topology(k, shape);
        const bounds = k.getBoundingBox(shape, { precise: true, useTriangulation: false });
        const height = bounds.zmax - bounds.zmin;
        // Extend the finite ray by one model height beyond each side of the box.
        const rays = points.map(([x, y]) => ({
            origin: { x, y, z: bounds.zmax + height },
            direction: { x: 0, y: 0, z: -3 * height },
        }));
        const samples = rays.length
            ? k.castRays(shape, rays, precision.linear).map((hit, i) => ({
                  xy: points[i],
                  z: hit?.point.z ?? null,
                  face: hit?.face ?? null,
              }))
            : [];
        return {
            version: 1,
            units: 'mm',
            precision,
            bounds,
            regions: regions(g),
            contours: contours(g),
            samples,
            ...recognize(g),
            ledges: ledges(g),
            profiles: profiles(g),
            transitions: transitions(g),
            topology: g,
        };
    } finally {
        k.releaseSince(mark);
    }
}

export { OcctKernel };
export { stepText };

export async function inspectStep(bytes: ArrayBuffer, options: Options = {}) {
    const text = stepText(bytes);
    const kernel = await OcctKernel.init();
    try {
        return inspectShape(kernel, kernel.importStep(text), options);
    } finally {
        kernel[Symbol.dispose]();
    }
}
export type Inspection = ReturnType<typeof inspectShape>;
