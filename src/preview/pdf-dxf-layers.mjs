export const pdfLayers = {
    geometry: 'PDF_GEOMETRY',
    text: 'PDF_TEXT',
    dimensions: 'PDF_DIMENSIONS',
    symbols: 'PDF_SYMBOLS',
};

// Add engineering glyphs here. Every character must be a standalone symbol so a
// label such as "±0,1" is still routed as a dimension tolerance, not a symbol.
const symbolCharacters = new Set([
    ...'±∓+−-×÷=⌀Ø∅⌖⌯⌴⌵⌶⌷⌸⌹⌺⌻⌼⏥⏤⏦⏧⊥∥∣∠∡∢∟⊾⊿△▲▽▼▷◁◇◆□■▭○●◎◉◯°′″∶∞≈≤≥≠↔↕↖↗↘↙→←↑↓⇄⇅⇒⇐⇑⇓➤✦✧✓✔✗✘⌂',
]);

export function isPdfSymbol(text) {
    const trimmed = text.trim();
    return trimmed.length > 0 && [...trimmed].every((character) => symbolCharacters.has(character));
}

const dimensionPrefix = /^(?:[⌀Ø∅]\s*\d|R\s*\d|\d+(?:[.,]\d+)?\s*(?:°|±|радиус))/iu;
const numberFragment = /^[+−-]?\d+(?:[.,]\d+)?$/u;
const diameterSymbol = /^[⌀Ø∅]$/u;

function uniquePoints(points) {
    const result = [];
    for (const point of points) {
        if (!result.some(({ x, y }) => Math.abs(x - point.x) <= 1e-6 && Math.abs(y - point.y) <= 1e-6)) {
            result.push(point);
        }
    }
    return result;
}

function bounds(points) {
    const xs = points.map(({ x }) => x);
    const ys = points.map(({ y }) => y);
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function boundsArea({ minX, minY, maxX, maxY }) {
    return (maxX - minX) * (maxY - minY);
}

function overlapArea(a, b) {
    return (
        Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) *
        Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY))
    );
}

function contains(outer, inner, tolerance) {
    return (
        inner.minX >= outer.minX - tolerance &&
        inner.minY >= outer.minY - tolerance &&
        inner.maxX <= outer.maxX + tolerance &&
        inner.maxY <= outer.maxY + tolerance
    );
}

function cross(origin, a, b) {
    return (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
}

function convexHull(points) {
    const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    if (sorted.length <= 2) return sorted;
    const lower = [];
    for (const point of sorted) {
        while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), point) <= 1e-9) lower.pop();
        lower.push(point);
    }
    const upper = [];
    for (let index = sorted.length - 1; index >= 0; index -= 1) {
        const point = sorted[index];
        while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), point) <= 1e-9) upper.pop();
        upper.push(point);
    }
    return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function distance(a, b) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

function vertexAngle(previous, current, next) {
    const ax = previous.x - current.x;
    const ay = previous.y - current.y;
    const bx = next.x - current.x;
    const by = next.y - current.y;
    const denominator = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (!denominator) return Math.PI;
    return Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / denominator)));
}

function normalizeArrow(points) {
    const hull = convexHull(uniquePoints(points));
    if (hull.length < 3) return;
    let tipIndex = 0;
    let tipAngle = Math.PI;
    for (let index = 0; index < hull.length; index += 1) {
        const angle = vertexAngle(
            hull[(index - 1 + hull.length) % hull.length],
            hull[index],
            hull[(index + 1) % hull.length],
        );
        if (angle < tipAngle) {
            tipAngle = angle;
            tipIndex = index;
        }
    }
    if (tipAngle > (70 * Math.PI) / 180) return;
    const tip = hull[tipIndex];
    const base = hull
        .filter((_, index) => index !== tipIndex)
        .sort((a, b) => distance(tip, b) - distance(tip, a))
        .slice(0, 2);
    if (base.length < 2) return;
    const [left, right] = base;
    const baseCenter = { x: (left.x + right.x) / 2, y: (left.y + right.y) / 2 };
    const length = distance(tip, baseCenter);
    const width = distance(left, right);
    if (!(length > 1e-6) || !(width > 0)) return;
    const ratio = width / length;
    if (ratio < 0.08 || ratio > 0.9) return;
    // MiniCAD dimensions and leaders use arrowWidth = arrowSize / 3.
    const halfWidth = length / 6;
    const normal = { x: -(tip.y - baseCenter.y) / length, y: (tip.x - baseCenter.x) / length };
    return {
        tip: { x: tip.x, y: tip.y },
        left: { x: baseCenter.x + normal.x * halfWidth, y: baseCenter.y + normal.y * halfWidth },
        right: { x: baseCenter.x - normal.x * halfWidth, y: baseCenter.y - normal.y * halfWidth },
    };
}

function arrowClusters(content, labels, candidates) {
    const references = [
        ...candidates.map(({ arrowSize }) => arrowSize).filter((size) => Number.isFinite(size) && size > 0),
        ...labels.map(({ height }) => height).filter((height) => Number.isFinite(height) && height > 0),
        4,
    ];
    const limit = Math.max(...references) * 1.6;
    const paths = [];
    for (const [id, path] of content.subpaths.entries()) {
        if (!path.filled) continue;
        const box = bounds(path.points);
        if (box.maxX - box.minX > limit || box.maxY - box.minY > limit) continue;
        if (uniquePoints(path.points).length < 3) continue;
        paths.push({ id, path, box, area: boundsArea(box) });
    }
    const parent = paths.map((_, index) => index);
    const find = (index) => (parent[index] === index ? index : (parent[index] = find(parent[index])));
    const union = (a, b) => {
        const left = find(a);
        const right = find(b);
        if (left !== right) parent[right] = left;
    };
    for (let a = 0; a < paths.length; a += 1) {
        for (let b = a + 1; b < paths.length; b += 1) {
            const overlap = overlapArea(paths[a].box, paths[b].box);
            if (overlap > 0.5 * Math.min(paths[a].area, paths[b].area)) union(a, b);
        }
    }
    const groups = new Map();
    for (const [index, item] of paths.entries()) {
        const root = find(index);
        const group = groups.get(root) ?? [];
        group.push(item);
        groups.set(root, group);
    }
    const arrows = [];
    const removed = new Set();
    for (const group of groups.values()) {
        if (group.length < 2) continue;
        const outer = group.reduce((largest, item) => (item.area > largest.area ? item : largest));
        const triangle = normalizeArrow(outer.path.points);
        if (!triangle) continue;
        for (const item of group) removed.add(item.id);
        arrows.push({
            layerName: pdfLayers.symbols,
            points: [triangle.tip, triangle.left, triangle.right],
            box: outer.box,
        });
    }
    for (const arrow of arrows) {
        const tolerance = Math.max(0.05, boundsArea(arrow.box) ** 0.5 * 0.01);
        for (const [id, path] of content.subpaths.entries()) {
            if (removed.has(id)) continue;
            if (uniquePoints(path.points).length > 8) continue;
            if (contains(arrow.box, bounds(path.points), tolerance)) removed.add(id);
        }
    }
    return { arrows, removed };
}

function dimensionLines(content, candidates, removed, dimensionPaths) {
    for (const candidate of candidates) {
        const rotation = Number(candidate.rotation) || 0;
        const axis = { x: Math.cos(rotation), y: Math.sin(rotation) };
        const normal = { x: -axis.y, y: axis.x };
        const origin = candidate.dimLinePoint;
        if (!origin) continue;
        const measured = Number(candidate.measured) || 0;
        const textHeight = Number(candidate.text?.height) || 0;
        const tail = Math.max(textHeight * 1.5, (Number(candidate.arrowSize) || 0) * 2, 5);
        const tolerance = Math.max(0.2, textHeight * 0.02);
        for (const [id, path] of content.subpaths.entries()) {
            if (removed.has(id) || dimensionPaths.has(id) || path.filled) continue;
            const points = uniquePoints(path.points);
            if (points.length !== 2) continue;
            const [a, b] = points;
            const acrossA = (a.x - origin.x) * normal.x + (a.y - origin.y) * normal.y;
            const acrossB = (b.x - origin.x) * normal.x + (b.y - origin.y) * normal.y;
            if (Math.abs(acrossA) > tolerance || Math.abs(acrossB) > tolerance) continue;
            const alongA = (a.x - origin.x) * axis.x + (a.y - origin.y) * axis.y;
            const alongB = (b.x - origin.x) * axis.x + (b.y - origin.y) * axis.y;
            if (Math.max(alongA, alongB) < -tail || Math.min(alongA, alongB) > measured + tail) continue;
            dimensionPaths.add(id);
        }
    }
}

export function splitPdfLayers(content, labels, candidates) {
    const { arrows, removed } = arrowClusters(content, labels, candidates);
    const dimensionPaths = new Set();
    const dimensionLabels = new Set();
    for (const candidate of candidates) {
        dimensionLabels.add(Number(candidate.text.id.slice(5)));
        for (const id of candidate.consumed) {
            if (typeof id === 'number' && !removed.has(id)) dimensionPaths.add(id);
        }
        for (const id of candidate.extensionIds ?? []) {
            if (typeof id === 'number' && !removed.has(id)) dimensionPaths.add(id);
        }
    }
    dimensionLines(content, candidates, removed, dimensionPaths);

    // PDF producers often draw a diameter sign or tolerance as separate text runs.
    const anchors = labels.flatMap(({ text }, index) => {
        const label = text.trim();
        if (dimensionPrefix.test(label)) dimensionLabels.add(index);
        return dimensionLabels.has(index) || diameterSymbol.test(label) ? [index] : [];
    });
    for (const index of anchors) {
        const run = labels[index];
        const cos = Math.cos(run.rotation);
        const sin = Math.sin(run.rotation);
        for (let nextIndex = index + 1; nextIndex <= index + 3 && nextIndex < labels.length; nextIndex++) {
            const next = labels[nextIndex];
            const x = next.position.x - run.position.x;
            const y = next.position.y - run.position.y;
            const along = x * cos + y * sin;
            const across = Math.abs(x * sin - y * cos);
            if (
                along < 0 ||
                along > (run.width ?? 0) + run.height * 2 ||
                across > run.height * 0.8 ||
                (!isPdfSymbol(next.text) && !numberFragment.test(next.text.trim()))
            ) {
                break;
            }
            dimensionLabels.add(nextIndex);
        }
    }

    return {
        subpaths: content.subpaths.flatMap((path, index) =>
            removed.has(index)
                ? []
                : [
                      {
                          ...path,
                          layerName: dimensionPaths.has(index)
                              ? path.filled
                                  ? pdfLayers.symbols
                                  : pdfLayers.dimensions
                              : pdfLayers.geometry,
                      },
                  ],
        ),
        labels: labels.map((run, index) => ({
            ...run,
            layerName: isPdfSymbol(run.text)
                ? pdfLayers.symbols
                : dimensionLabels.has(index)
                  ? pdfLayers.dimensions
                  : pdfLayers.text,
        })),
        arrows,
    };
}
