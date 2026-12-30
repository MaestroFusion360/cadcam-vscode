type Box = Readonly<import('../../types.js').Bounds2>;
type Entry = { box: Box; id: number };
type Node = { box: Box; entries: Entry[]; left: Node | null; right: Node | null };

/** @param {Box} a @param {Box} b */
function intersects(a: Box, b: Box) {
    return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

/** @param {Box} box @param {number} margin @returns {Box} */
export function expandedBounds(box: Box, margin: number): Box {
    return [box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin];
}

/** @param {Entry[]} entries @returns {Node | null} */
function build(entries: Entry[]): Node | null {
    if (!entries.length) return null;
    /** @type {import('../../types.js').Bounds2} */
    const box: import('../../types.js').Bounds2 = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { box: b } of entries) {
        box[0] = Math.min(box[0], b[0]);
        box[1] = Math.min(box[1], b[1]);
        box[2] = Math.max(box[2], b[2]);
        box[3] = Math.max(box[3], b[3]);
    }
    if (entries.length <= 8) return { box, entries, left: null, right: null };
    // Balance by the centre of each segment box. A large box is stored only
    // once (unlike a uniform grid that duplicates it in every covered cell).
    const xAxis = box[2] - box[0] >= box[3] - box[1];
    entries.sort((a, b) => {
        const d = xAxis ? a.box[0] + a.box[2] - b.box[0] - b.box[2] : a.box[1] + a.box[3] - b.box[1] - b.box[3];
        return d || a.id - b.id;
    });
    const mid = Math.floor(entries.length / 2);
    return { box, entries: [], left: build(entries.slice(0, mid)), right: build(entries.slice(mid)) };
}

/**
 * Static AABB tree for broad-phase geometry queries. The input ordinal is
 * stable; callers must still perform exact line/arc geometry checks.
 */
export class BoundsIndex {
    root: Node | null;
    /** @param {readonly Box[]} bounds */
    constructor(bounds: readonly Box[]) {
        this.root = build(bounds.map((box, id) => ({ box, id })));
    }

    /** @param {Box} box @param {(index: number) => boolean} predicate */
    some(box: Box, predicate: (index: number) => boolean) {
        /** @param {Node | null} node @returns {boolean} */
        function visit(node: Node | null): boolean {
            if (!node || !intersects(node.box, box)) return false;
            for (const entry of node.entries) {
                if (intersects(entry.box, box) && predicate(entry.id)) return true;
            }
            return visit(node.left) || visit(node.right);
        }
        return visit(this.root);
    }

    /** @param {Box} box @returns {number[]} */
    query(box: Box): number[] {
        /** @type {number[]} */
        const ids: number[] = [];
        this.some(box, (id) => {
            ids.push(id);
            return false;
        });
        // Preserve the old exhaustive scan's order for reproducible graph
        // stitching and numerical tie-breaking.
        return ids.sort((a, b) => a - b);
    }
}
