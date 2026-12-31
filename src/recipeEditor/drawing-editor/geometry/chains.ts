// SPDX-License-Identifier: GPL-3.0-only
import { required } from '../document/required.js';
import { type Coordinates } from './common.js';
import { dist, JOIN_TOL } from './planar.js';
import { ContourError, Segment, Contour, fromSegments } from './segments.js';

export class Nodes {
    tol: number;
    points: Coordinates[];
    cells: Map<string, number[]>;
    constructor(tol: number) {
        this.tol = tol;
        this.points = [];
        this.cells = new Map();
    }
    node(p: Coordinates) {
        const cx = Math.floor(required(p[0]) / this.tol),
            cy = Math.floor(required(p[1]) / this.tol);
        for (let dx = -1; dx <= 1; dx++)
            for (let dy = -1; dy <= 1; dy++)
                for (const i of this.cells.get(`${cx + dx},${cy + dy}`) ?? [])
                    if (dist(required(this.points[i]), p) <= this.tol) return i;
        const i = this.points.length;
        this.points.push(p);
        const k = `${cx},${cy}`;
        const cell = this.cells.get(k);
        if (cell) cell.push(i);
        else this.cells.set(k, [i]);
        return i;
    }
}
export function connected_indices(contours: Contour[], seeds: Iterable<number>) {
    const nodes = new Nodes(JOIN_TOL),
        incident = new Map<number, number[]>(),
        endpoints = new Map<number, number[]>();
    contours.forEach((c, i) => {
        if (c.closed) return;
        const pair = [
            nodes.node(required(c.vertices[0]).slice(0, 2)),
            nodes.node(required(c.vertices[c.vertices.length - 1]).slice(0, 2)),
        ];
        endpoints.set(i, pair);
        for (const n of pair) {
            if (!incident.has(n)) incident.set(n, []);
            required(incident.get(n)).push(i);
        }
    });
    const found = new Set(seeds),
        pending = [...found];
    while (pending.length) {
        for (const node of endpoints.get(required(pending.pop())) ?? []) {
            const around = required(incident.get(node));
            if (around.length > 2)
                throw new ContourError('Connected path has a junction; choose explicit curves or use Curve');
            for (const i of around)
                if (!found.has(i)) {
                    found.add(i);
                    pending.push(i);
                }
        }
    }
    return [...found].sort((a, b) => a - b);
}
export function build_chains(segments: Segment[], tol = JOIN_TOL) {
    return build_contour_chains(
        segments.map((s) => fromSegments([s])),
        tol,
    );
}
export function build_contour_chains(contours: Contour[], tol = JOIN_TOL) {
    if (!(tol > 0 && Number.isFinite(tol))) throw new ContourError('Join tolerance must be positive');
    const nodes = new Nodes(tol);
    const complete = contours.filter((c) => c.closed);
    const edges: [number, number, Contour][] = [];
    let dropped = 0;
    for (const c of contours) {
        if (c.closed) continue;
        const a = nodes.node(required(c.vertices[0]).slice(0, 2)),
            b = nodes.node(required(c.vertices[c.vertices.length - 1]).slice(0, 2));
        if (a === b) {
            if (c.segment_count > 1) complete.push(new Contour(c.vertices.slice(0, -1), true));
            else dropped++;
            continue;
        }
        edges.push([a, b, c]);
    }
    const incident: number[][] = nodes.points.map(() => []);
    edges.forEach(([a, b], i) => {
        required(incident[a]).push(i);
        required(incident[b]).push(i);
    });
    const visited = edges.map(() => false);
    function walk(first_node: number, edge: number) {
        let node = first_node,
            closed = false;
        const path: Segment[] = [];
        while (true) {
            const [a, b, c] = required(edges[edge]);
            visited[edge] = true;
            for (const segment of (a === node ? c : c.reversed()).segments()) path.push(segment);
            node = a === node ? b : a;
            if (node === first_node) {
                closed = true;
                break;
            }
            if (required(incident[node]).length !== 2) break;
            const next = required(incident[node]).find((e) => e !== edge);
            if (next === undefined || visited[next]) break;
            edge = next;
        }
        complete.push(fromSegments(path, closed));
    }
    incident.forEach((around, n) => {
        if (around.length !== 2) for (const e of around) if (!visited[e]) walk(n, e);
    });
    edges.forEach(([a], i) => {
        if (!visited[i]) walk(a, i);
    });
    return {
        contours: complete,
        junctions: nodes.points.filter((_, i) => required(incident[i]).length >= 3),
        dropped,
    };
}
