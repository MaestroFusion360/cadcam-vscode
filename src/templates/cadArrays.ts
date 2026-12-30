import { createRequire } from 'node:module';
import { t } from '../core/localization';
import { record } from '../core/model';

type Point = [number, number];
interface DrawingGeometry {
    rectangularArrayOffsets(rows: number, columns: number, dx: number, dy: number, selectionSize: number): Point[];
    circularArrayAngles(count: number, sweep: number, selectionSize: number): number[];
    rotate(point: Point, angle: number): Point;
    Geometry: {
        add(a: Point, b: Point): Point;
        sub(a: Point, b: Point): Point;
        radians(angle: number): number;
        dist(a: Point, b: Point): number;
    };
}

// Built by prepare-preview.cjs from the drawing editor's actual geometry modules.
// Do not load browser UI or a second implementation of array placement.
const loadGeometry = (): DrawingGeometry => createRequire(__filename)('./drawing-geometry.cjs') as DrawingGeometry;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const point = (value: unknown): value is Point => Array.isArray(value) && value.length === 2 && value.every(finite);
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));

/** Expand template-only circle arrays. Never send the array marker to MiniCAD. */
export function expandCadArrays(actions: unknown[], rounded: (value: number) => number): unknown[] {
    const result: unknown[] = [];
    const invalid = () => new Error('Invalid CAD template circle array.');
    const overlap = () => new Error('CAD template array circles must not touch or overlap.');
    for (const action of actions) {
        if (!record(action) || action.op !== 'array') {
            result.push(action);
        } else {
            const { seed, kind } = action;
            if (
                !record(seed) ||
                !only(seed, ['op', 'center', 'radius', 'layer']) ||
                seed.op !== 'circle' ||
                !point(seed.center) ||
                !finite(seed.radius) ||
                seed.radius <= 0 ||
                typeof seed.layer !== 'string'
            )
                throw new Error(t(invalid().message));
            const { center, radius } = seed;
            const { rectangularArrayOffsets, circularArrayAngles, rotate, Geometry: G } = loadGeometry();
            let centers: Point[];
            try {
                if (kind === 'rectangular') {
                    const { rows, columns, dx, dy } = action;
                    if (
                        !only(action, ['op', 'kind', 'seed', 'rows', 'columns', 'dx', 'dy']) ||
                        !finite(rows) ||
                        !finite(columns) ||
                        !finite(dx) ||
                        !finite(dy)
                    )
                        throw invalid();
                    const offsets = rectangularArrayOffsets(rows, columns, dx, dy, 1);
                    centers = [center, ...offsets.map((offset) => G.add(center, offset))];
                    centers = centers.map(([x, y]) => [rounded(x), rounded(y)]);
                    for (let column = 1; column < columns; column++) {
                        if (Math.abs(centers[column][0] - centers[column - 1][0]) <= 2 * radius) throw overlap();
                    }
                    for (let row = 1; row < rows; row++) {
                        if (Math.abs(centers[row * columns][1] - centers[(row - 1) * columns][1]) <= 2 * radius)
                            throw overlap();
                    }
                } else if (kind === 'circular') {
                    const { count, sweep, pivot } = action;
                    if (
                        !only(action, ['op', 'kind', 'seed', 'count', 'sweep', 'pivot']) ||
                        !finite(count) ||
                        !finite(sweep) ||
                        !point(pivot)
                    )
                        throw invalid();
                    const angles = circularArrayAngles(count, sweep, 1);
                    centers = [
                        center,
                        ...angles.map((angle) => G.add(pivot, rotate(G.sub(center, pivot), G.radians(angle)))),
                    ];
                    centers = centers.map(([x, y]) => [rounded(x), rounded(y)]);
                    // Rounding can change the distances between successive centers.
                    if (
                        centers.some(
                            (position, index) => G.dist(position, centers[(index + 1) % centers.length]) <= 2 * radius,
                        )
                    )
                        throw overlap();
                } else throw invalid();
            } catch (error) {
                // The drawing helpers report their existing English localization keys.
                // Translate those keys at the extension host, without mutating webview labels.
                if (error instanceof Error) throw new Error(t(error.message));
                throw error;
            }
            if (result.length + centers.length > 10000) throw new Error(t('Template exceeds complexity limit.'));
            for (const position of centers) result.push({ ...seed, center: position });
        }
        if (result.length > 10000) throw new Error(t('Template exceeds complexity limit.'));
    }
    return result;
}
