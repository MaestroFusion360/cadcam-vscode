import type { Point, TextRun, PdfVectors, Dimension } from '@mlightcad/cad-pdf-plugin-headless';

export type PageVectors = PdfVectors & {
    paperSize?: { width: number; height: number };
    gostStrokes?: boolean;
    textOblique?: number;
};
type Bounds = ReturnType<typeof bounds>;
type Line = Bounds & { id: number; width: number };

export const pdfLayers = {
    frame: 'PDF_FRAME',
    title: 'PDF_TITLE_BLOCK',
    axes: 'PDF_CENTERLINES',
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

export function isPdfSymbol(text: string) {
    const trimmed = text.trim();
    return trimmed.length > 0 && [...trimmed].every((character) => symbolCharacters.has(character));
}

const dimensionPrefix = /^(?:[⌀Ø∅]\s*\d|R\s*\d|\d+(?:[.,]\d+)?\s*(?:°|±|радиус))/iu;
const numberFragment = /^[+−-]?\d+(?:[.,]\d+)?$/u;
const diameterSymbol = /^[⌀Ø∅]$/u;

function uniquePoints(points: Point[]) {
    const result: Point[] = [];
    for (const point of points) {
        if (!result.some(({ x, y }) => Math.abs(x - point.x) <= 1e-6 && Math.abs(y - point.y) <= 1e-6)) {
            result.push(point);
        }
    }
    return result;
}

function bounds(points: Point[]) {
    const xs = points.map(({ x }) => x);
    const ys = points.map(({ y }) => y);
    return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

function boundsArea({ minX, minY, maxX, maxY }: Bounds) {
    return (maxX - minX) * (maxY - minY);
}

function overlapArea(a: Bounds, b: Bounds) {
    return (
        Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) *
        Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY))
    );
}

function contains(outer: Bounds, inner: Bounds, tolerance: number) {
    return (
        inner.minX >= outer.minX - tolerance &&
        inner.minY >= outer.minY - tolerance &&
        inner.maxX <= outer.maxX + tolerance &&
        inner.maxY <= outer.maxY + tolerance
    );
}

function cross(origin: Point, a: Point, b: Point) {
    return (a.x - origin.x) * (b.y - origin.y) - (a.y - origin.y) * (b.x - origin.x);
}

function convexHull(points: Point[]) {
    const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    if (sorted.length <= 2) return sorted;
    const lower = [];
    for (const point of sorted) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 1e-9) lower.pop();
        lower.push(point);
    }
    const upper = [];
    for (let index = sorted.length - 1; index >= 0; index -= 1) {
        const point = sorted[index];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 1e-9) upper.pop();
        upper.push(point);
    }
    return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

function distance(a: Point, b: Point) {
    return Math.hypot(a.x - b.x, a.y - b.y);
}

function vertexAngle(previous: Point, current: Point, next: Point) {
    const ax = previous.x - current.x;
    const ay = previous.y - current.y;
    const bx = next.x - current.x;
    const by = next.y - current.y;
    const denominator = Math.hypot(ax, ay) * Math.hypot(bx, by);
    if (!denominator) return Math.PI;
    return Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / denominator)));
}

function normalizeArrow(points: Point[]) {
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

function arrowClusters(content: PageVectors, labels: TextRun[], candidates: Dimension[]) {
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
    const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
    const union = (a: number, b: number) => {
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
    const groups = new Map<number, typeof paths>();
    for (const [index, item] of paths.entries()) {
        const root = find(index);
        const group = groups.get(root) ?? [];
        group.push(item);
        groups.set(root, group);
    }
    const arrows = [];
    const removed = new Set<number>();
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

function dimensionLines(
    content: PageVectors,
    candidates: Dimension[],
    removed: Set<number>,
    dimensionPaths: Set<number>,
) {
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

// Sheet coordinates are in millimetres before the model scale is applied.
function sheetLayout(lines: Line[], page: PageVectors['paperSize']) {
    if (!page) return;
    const { width, height } = page;
    const near = (a: number, b: number) => Math.abs(a - b) < 1;
    // ESKD form 1 has a 185 x 55 mm title block against the lower right border.
    const top = lines.find(
        ({ minX, maxX, minY, maxY }) =>
            near(maxX - minX, 185) && near(maxX, width - 5) && near(minY, 60) && minY === maxY,
    );
    if (!top) return;
    const right = lines.find(
        ({ minX, maxX, minY, maxY }) =>
            near(maxX, top.maxX) && minX === maxX && near(minY, 5) && near(maxY, height - 5),
    );
    if (!right) return;
    const insideTitle = ({ minX, minY, maxX, maxY }: Bounds) =>
        (minX >= top.minX - 0.5 && maxY <= top.maxY + 0.5) ||
        maxX <= 21 ||
        maxY <= right.minY + 0.5 ||
        (maxX <= 92 && minY >= right.maxY - 15);
    return {
        insideTitle,
        isBorder: (box: Bounds) =>
            (box.maxX - box.minX >= width - 27 && (box.maxY < 7 || box.minY > height - 7)) ||
            (box.maxY - box.minY >= height - 12 && (box.maxX < 22 || box.minX > width - 7)),
    };
}

function centerlines(lines: Line[]) {
    const groups = new Map<string, { id: number; start: number; end: number; length: number }[]>();
    for (const line of lines) {
        const { minX, maxX, minY, maxY } = line;
        const horizontal = minY === maxY;
        if (!horizontal && minX !== maxX) continue;
        const key = [horizontal, horizontal ? minY : minX, line.width].join('/');
        const group = groups.get(key) ?? [];
        groups.set(key, group);
        const start = horizontal ? minX : minY;
        const end = horizontal ? maxX : maxY;
        group.push({ id: line.id, start, end, length: end - start });
    }
    const ids = new Set<number>();
    for (const group of groups.values()) {
        group.sort((a, b) => a.start - b.start);
        // Long dash, short dash, long dash with similar gaps.
        for (let i = 2; i < group.length; i++) {
            const [a, b, c] = group.slice(i - 2, i + 1);
            const gap = b.start - a.end;
            if (
                gap > 0 &&
                gap < 4 &&
                Math.abs(c.start - b.end - gap) < 0.3 &&
                b.length > 0 &&
                Math.min(a.length, c.length) > 2 * b.length
            ) {
                for (const line of [a, b, c]) ids.add(line.id);
            }
        }
    }
    return ids;
}

function drawingLayers(
    content: PageVectors,
    labels: TextRun[],
    dimensionLabels: Set<number>,
    arrows: ReturnType<typeof arrowClusters>['arrows'],
    removed: Set<number>,
    dimensions: Set<number>,
) {
    const lines: Line[] = [];
    content.subpaths.forEach((path, id) => {
        if (!removed.has(id) && !path.filled && path.points.length <= 3 && uniquePoints(path.points).length === 2)
            lines.push({ ...bounds(path.points), id, width: path.lineWidth });
    });
    const sheet = sheetLayout(lines, content.paperSize);
    const axes = centerlines(lines);
    const layers = new Map<number, string>();
    const elbows = [];
    const tips = arrows.map(({ points }) => points[0]);
    const touches = (points: Point[], anchors: Point[]) =>
        points.some((p) => anchors.some((q) => distance(p, q) < 0.1));
    for (const line of lines) {
        const { id } = line;
        const { points } = content.subpaths[id];
        if (sheet?.isBorder(line)) layers.set(id, pdfLayers.frame);
        else if (sheet?.insideTitle(line)) layers.set(id, pdfLayers.title);
        else if (axes.has(id)) layers.set(id, pdfLayers.axes);
        else if (line.width <= 0.35 && touches(points, tips)) {
            dimensions.add(id);
            if (line.minX !== line.maxX && line.minY !== line.maxY) elbows.push(...points);
        }
    }
    for (const line of lines) {
        if (line.width <= 0.35 && line.minY === line.maxY && touches(content.subpaths[line.id].points, elbows))
            dimensions.add(line.id);
    }
    for (const [id, path] of content.subpaths.entries()) {
        if (!path.filled || path.fillColor !== '#ffffff' || path.color !== '#ffffff' || path.points.length > 6)
            continue;
        const box = bounds(path.points);
        const corners = uniquePoints(path.points);
        if (
            corners.length !== 4 ||
            !corners.every(({ x, y }) => (x === box.minX || x === box.maxX) && (y === box.minY || y === box.maxY))
        )
            continue;
        const page = content.paperSize;
        if (
            page &&
            Math.abs(box.minX) < 0.1 &&
            Math.abs(box.minY) < 0.1 &&
            Math.abs(box.maxX - page.width) < 0.1 &&
            Math.abs(box.maxY - page.height) < 0.1
        ) {
            removed.add(id);
            continue;
        }
        // White knockout behind a dimension. Keep enclosed strokes such as the square sign.
        if (
            labels.some(
                ({ position: { x, y }, height }, index) =>
                    dimensionLabels.has(index) &&
                    box.maxY - box.minY < 2 * height &&
                    x >= box.minX - 0.1 &&
                    x <= box.maxX &&
                    y >= box.minY &&
                    y <= box.maxY,
            )
        ) {
            removed.add(id);
            for (const line of lines) if (contains(box, line, 0.05)) layers.set(line.id, pdfLayers.symbols);
        }
    }
    return { layers, sheet };
}

export function splitPdfLayers(content: PageVectors, labels: TextRun[], candidates: Dimension[]) {
    const { arrows, removed } = arrowClusters(content, labels, candidates);
    const dimensionPaths = new Set<number>();
    const dimensionLabels = new Set<number>();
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

    const { layers, sheet } = drawingLayers(content, labels, dimensionLabels, arrows, removed, dimensionPaths);
    return {
        subpaths: content.subpaths.flatMap((path, index) =>
            removed.has(index)
                ? []
                : [
                      {
                          ...path,
                          layerName:
                              layers.get(index) ??
                              (dimensionPaths.has(index)
                                  ? path.filled
                                      ? pdfLayers.symbols
                                      : pdfLayers.dimensions
                                  : pdfLayers.geometry),
                      },
                  ],
        ),
        labels: labels.map((run, index) => ({
            ...run,
            layerName: sheet?.insideTitle(bounds([run.position]))
                ? pdfLayers.title
                : isPdfSymbol(run.text)
                  ? pdfLayers.symbols
                  : dimensionLabels.has(index)
                    ? pdfLayers.dimensions
                    : pdfLayers.text,
        })),
        arrows,
    };
}
