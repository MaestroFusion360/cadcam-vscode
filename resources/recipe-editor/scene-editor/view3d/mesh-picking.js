// @ts-check
/** @import { ThreeModule } from '../types.js' */
/** @import { Mesh, Vector3 } from 'three' */

const creaseCosine = Math.cos((18 * Math.PI) / 180);

function connectedGroups(count) {
    const parent = new Int32Array(count).map((_, index) => index);
    function root(index) {
        while (parent[index] !== index) {
            parent[index] = parent[parent[index]];
            index = parent[index];
        }
        return index;
    }
    return { root, join: (a, b) => (parent[root(a)] = root(b)) };
}

/** @param {ThreeModule} THREE @param {Mesh} mesh */
export function createMeshPicking(THREE, mesh) {
    const { geometry } = mesh;
    const position = geometry.getAttribute('position');
    const index = geometry.getIndex();
    const count = index?.count ?? position.count;
    const vertexIds = new Map();
    /** @type {Vector3[]} */
    const vertices = [];
    const corners = new Int32Array(count);
    mesh.updateWorldMatrix(true, false);
    const point = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
        point.fromBufferAttribute(position, index ? index.getX(i) : i);
        const key = `${point.x},${point.y},${point.z}`;
        let id = vertexIds.get(key);
        if (id === undefined) {
            id = vertices.length;
            vertexIds.set(key, id);
            vertices.push(point.clone().applyMatrix4(mesh.matrixWorld));
        }
        corners[i] = id;
    }

    /** @type {Map<string, {a: number, b: number, triangles: number[]}>} */
    const meshEdges = new Map();
    const normals = [];
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    for (let i = 0; i + 2 < count; i += 3) {
        const a = corners[i];
        const b = corners[i + 1];
        const c = corners[i + 2];
        const triangle = i / 3;
        normals.push(
            ab.subVectors(vertices[b], vertices[a]).cross(ac.subVectors(vertices[c], vertices[a])).clone().normalize(),
        );
        for (const [start, end] of [
            [a, b],
            [b, c],
            [c, a],
        ]) {
            if (start === end) continue;
            const key = `${Math.min(start, end)},${Math.max(start, end)}`;
            const edge = meshEdges.get(key);
            if (edge) edge.triangles.push(triangle);
            else meshEdges.set(key, { a: start, b: end, triangles: [triangle] });
        }
    }

    // Across a smooth shared side the triangles belong to the same visible patch.
    const faces = connectedGroups(normals.length);
    const edges = [];
    for (const edge of meshEdges.values()) {
        const [left, right] = edge.triangles;
        if (edge.triangles.length === 2 && normals[left].dot(normals[right]) > creaseCosine) faces.join(left, right);
        else edges.push(edge);
    }

    const curves = connectedGroups(edges.length);
    const ends = new Map();
    const segments = new Float32Array(edges.length * 6);
    for (const [i, { a, b, triangles }] of edges.entries()) {
        vertices[a].toArray(segments, i * 6);
        vertices[b].toArray(segments, i * 6 + 3);
        const adjacent = triangles
            .map(faces.root)
            .sort((x, y) => x - y)
            .join(',');
        for (const [vertex, other] of [
            [a, b],
            [b, a],
        ]) {
            const key = `${vertex}:${adjacent}`;
            const list = ends.get(key) ?? [];
            list.push({ edge: i, vertex, other });
            ends.set(key, list);
        }
    }
    // Follow the crease through tessellation vertices up to a corner or branch.
    for (const list of ends.values()) {
        if (list.length !== 2) continue;
        const [first, second] = list;
        const origin = vertices[first.vertex];
        ab.subVectors(vertices[first.other], origin).normalize();
        ac.subVectors(vertices[second.other], origin).normalize();
        if (ab.dot(ac) < -0.5) curves.join(first.edge, second.edge);
    }

    function regionLookup(groups, length, stride, write) {
        const members = new Map();
        for (let i = 0; i < length; i++) {
            const id = groups.root(i);
            const region = members.get(id) ?? [];
            region.push(i);
            members.set(id, region);
        }
        const cache = new Map();
        return (element) => {
            const id = groups.root(element);
            if (!cache.has(id)) {
                const elements = members.get(id);
                const coordinates = new Float32Array(elements.length * stride);
                elements.forEach((entry, i) => write(coordinates, i * stride, entry));
                cache.set(id, coordinates);
            }
            return cache.get(id);
        };
    }

    return {
        segments,
        // Query an interior point, not the possibly ambiguous click on a seam.
        facePoint(triangle) {
            return vertices[corners[triangle * 3]]
                .clone()
                .add(vertices[corners[triangle * 3 + 1]])
                .add(vertices[corners[triangle * 3 + 2]])
                .multiplyScalar(1 / 3)
                .toArray();
        },
        face: regionLookup(faces, normals.length, 9, (output, offset, triangle) => {
            for (let i = 0; i < 3; i++) vertices[corners[triangle * 3 + i]].toArray(output, offset + i * 3);
        }),
        edge: regionLookup(curves, edges.length, 6, (output, offset, edge) => {
            output.set(segments.subarray(edge * 6, edge * 6 + 6), offset);
        }),
    };
}
