import table from './hatch-patterns.json' with { type: 'json' };
import { rotate } from '../../shared/core/math.js';
import { Geometry as G } from './geometry.js';
import { L } from '../i18n.js';
import type { Point2 } from '../../types.js';
import type { HatchShape, HatchFamily } from '../types.js';

// Pattern definitions are recovered from the same MiniCAD GOST tiles and
// line-family definitions, in millimetres.
export const hatchPatterns = Object.freeze({
    gost_metal: 'Metal',
    'gost_non-metal': 'Non-metal',
    gost_stone: 'Natural stone',
    gost_ceramics: 'Ceramics',
    gost_concrete: 'Concrete',
    gost_glass: 'Glass',
    gost_liquid: 'Liquid',
    gost_ground: 'Natural soil',
    gost_ground1: 'Fill soil',
    gost_artificial_stone: 'Artificial stone',
    gost_ferroconcrete: 'Reinforced concrete',
    gost_ferroconcrete1: 'Prestressed concrete',
    gost_wood1: 'Wood, longitudinal',
    gost_sand: 'Sand',
    gost_wood: 'Wood',
});

/** @param {string} pattern @param {number} scale @param {number} angle @returns {HatchFamily[]} */
export function patternFamilies(pattern: string, scale: number, angle: number): HatchFamily[] {
    if (!Object.hasOwn(table, pattern) || !Number.isFinite(scale) || scale <= 0 || !Number.isFinite(angle))
        throw Error(L('Choose a supported pattern, a positive scale and a finite angle'));
    const families = table[pattern as keyof typeof table] as unknown as [number, Point2, Point2, number[]][];
    return families.map(([direction, base, offset, dashes]) => ({
        angle: G.radians(direction) + angle,
        base: rotate(G.mul(base, scale), angle),
        offset: rotate(G.mul(offset, scale), angle),
        dashes: dashes.map((v) => v * scale),
    }));
}

/** @param {HatchShape} entity @returns {HatchFamily[]} */
export function hatchFamilies(entity: HatchShape): HatchFamily[] {
    if (entity.patternLines?.length) return entity.patternLines;
    if (entity.pattern && Object.hasOwn(table, entity.pattern))
        return patternFamilies(entity.pattern, entity.patternScale ?? 1, entity.angle ?? 0);
    const angle = entity.angle ?? Math.PI / 4;
    return [{ angle, base: [0, 0], offset: rotate([0, entity.spacing ?? 3], angle), dashes: [] }];
}

/** Draw a pattern across a model-space bounding rectangle, with clipping owned by the caller.
 * @param {CanvasRenderingContext2D} context
 * @param {HatchFamily[]} families
 * @param {import("../../types.js").Bounds2} bounds
 * @param {(p:Point2)=>Point2} screen
 * @param {number} zoom
 */
export function drawHatchFamilies(
    context: CanvasRenderingContext2D,
    families: HatchFamily[],
    bounds: import('../../types.js').Bounds2,
    screen: (p: Point2) => Point2,
    zoom: number,
) {
    const [x0, y0, x1, y1] = bounds;
    const center = [(x0 + x1) / 2, (y0 + y1) / 2] as Point2;
    const radius = Math.hypot(x1 - x0, y1 - y0) / 2;
    for (const family of families) {
        const d = rotate([1, 0], family.angle),
            n = rotate(d, Math.PI / 2);
        const pitch = G.dot(family.offset, n);
        if (!Number.isFinite(pitch) || Math.abs(pitch) < 1e-10) continue;
        const middle = G.dot(G.sub(center, family.base), n) / pitch;
        const count = radius / Math.abs(pitch);
        const stride = Math.max(1, Math.ceil(3 / (Math.abs(pitch) * zoom)), Math.ceil(count / 5000));
        const first = Math.ceil((middle - count) / stride) * stride,
            last = Math.floor(middle + count);
        if (!Number.isFinite(first + last)) continue;
        let dashes = family.dashes.map((v) => Math.max(Math.abs(v) * zoom, 0.01));
        if (dashes.length && (family.dashes[0] ?? 0) < 0) dashes = [0.01, ...dashes];
        context.setLineDash(dashes);
        for (let index = first; index <= last; index += stride) {
            const base = G.add(family.base, G.mul(family.offset, index));
            const along = G.dot(G.sub(center, base), d) - radius;
            const from = G.add(base, G.mul(d, along)),
                to = G.add(from, G.mul(d, 2 * radius));
            context.lineDashOffset = along * zoom;
            context.beginPath();
            context.moveTo(...screen(from));
            context.lineTo(...screen(to));
            context.stroke();
        }
    }
    context.setLineDash([]);
    context.lineDashOffset = 0;
}
