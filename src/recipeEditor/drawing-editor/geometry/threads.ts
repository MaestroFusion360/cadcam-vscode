import type { Point2 } from '../../types.js';
import type { DraftParameters, SymbolPrimitive, DimensionShape } from '../types.js';
import table from '../../shared/data/threads.json' with { type: 'json' };
import { dimensionParts } from './dimension.js';
import { L } from '../i18n.js';
export const diameters = table.nominal_diameters_mm;
/** @param {number} diameter */
export function variants(diameter: number) {
    const row = table.threads.find((r) => Math.abs(r.diameter_mm - diameter) < 1e-8);
    /** @type {{pitch_mm:number,hole_mm?:number}[]} */
    const result: { pitch_mm: number; hole_mm?: number }[] = [];
    if (row)
        for (const v of [row.main, row.fine, row.fine2, row.superfine]) {
            if (!v) continue;
            result.push(v);
            if ('alt_pitch_mm' in v && typeof v.alt_pitch_mm === 'number') result.push({ pitch_mm: v.alt_pitch_mm });
        }
    return result;
}
/** @param {DraftParameters} p @param {number} h @returns {SymbolPrimitive[]} */
export function threadGeometry(p: DraftParameters, h: number): SymbolPrimitive[] {
    const {
        diameter: d = 10,
        pitch = 1.5,
        length: l = 20,
        chamfer_depth: c = 0,
        internal,
        blind,
        hole_diameter: hole = d - pitch,
        hole_depth: depth = l + 2 * pitch,
        representation: view,
    } = p;
    if (![d, pitch, l, c, hole, depth].every(Number.isFinite)) throw Error(L('Use finite thread dimensions'));
    if (Math.min(d, pitch, l) <= 0 || pitch * 1.22687 >= d || !view || !['longitudinal', 'end', 'both'].includes(view))
        throw Error(L('Invalid thread pitch or representation'));
    if (blind && !internal) throw Error(L('A blind hole requires an internal thread'));
    if (internal && !(hole > 0 && hole < d))
        throw Error(L('Drill diameter must be positive and smaller than the nominal diameter'));
    const outer = d / 2,
        inner = internal ? hole / 2 : (d - 1.22687 * pitch) / 2,
        main = internal ? inner : outer,
        thin = internal ? outer : inner;
    if (c < 0 || c >= Math.min(l, main))
        throw Error(L('Chamfer depth must be nonnegative and smaller than the radius and thread length'));
    if (blind && depth <= l) throw Error(L('Hole depth must exceed thread length'));
    /** @type {SymbolPrimitive[]} */
    const out: SymbolPrimitive[] = [];
    /** @param {Point2} a @param {Point2} b */
    function line(a: Point2, b: Point2, weight = 50, linetype = 'CONTINUOUS') {
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-10) out.push({ type: 'line', a, b, weight, linetype });
    }
    const margin = Math.max(1, pitch),
        x = view === 'both' ? -1.5 * d - c : 0;
    if (view !== 'end') {
        const extent = blind ? depth : l,
            mouth = internal ? main + c : main - c;
        for (const side of [-1, 1]) {
            line([0, side * mouth], [c, side * main]);
            line([c, side * main], [extent, side * main]);
            line([Math.max(0, c - (outer - inner)), side * thin], [l, side * thin], 18);
        }
        const opening = internal ? Math.max(outer, mouth) : mouth;
        line([0, -opening], [0, opening]);
        if (internal && c) line([c, -inner], [c, inner]);
        line([l, -outer], [l, outer]);
        let end = l;
        if (blind) {
            line([depth, -inner], [depth, inner]);
            end = depth + inner / Math.tan(Math.PI / 3);
            line([depth, -inner], [end, 0]);
            line([end, 0], [depth, inner]);
        }
        line([-margin, 0], [end + margin, 0], 18, 'DASHDOT');
    }
    if (view !== 'longitudinal') {
        out.push(
            { type: 'circle', center: [x, 0], radius: main, weight: 50 },
            { type: 'arc', center: [x, 0], radius: thin, start: Math.PI / 4, sweep: 1.5 * Math.PI, weight: 18 },
        );
        const extent = outer + margin;
        line([x - extent, 0], [x + extent, 0], 18, 'DASHDOT');
        line([x, -extent], [x, extent], 18, 'DASHDOT');
    }
    if (p.dimensions) {
        /** @param {DimensionShape} shape */
        function dimension(shape: DimensionShape) {
            const parts = dimensionParts({ ...shape, height: h, arrowSize: h / 4 });
            for (const [a, b] of parts.lines) if (a && b) line(a, b, 18);
            for (const [a, b, c] of parts.arrows) if (a && b && c) out.push({ type: 'triangle', points: [a, b, c] });
            out.push({
                type: 'text',
                p: parts.text.p,
                text: parts.text.text,
                angle: parts.text.angle ?? 0,
                height: h,
                align: 'center',
                attachment: 5,
            });
        }
        const override = 'M' + d + 'x' + pitch;
        if (view !== 'end')
            dimension({
                kind: 'dimension',
                dim: 'horizontal',
                a: [0, 0],
                b: [l, 0],
                p: [0, -outer - 2 * h],
                override: String(l / (p.unit_factor ?? 1)),
            });
        if (view === 'longitudinal')
            dimension({ kind: 'dimension', dim: 'vertical', a: [0, -outer], b: [0, outer], p: [-2 * h, 0], override });
        else dimension({ kind: 'dimension', dim: 'diameter', a: [x, 0], b: [x + outer, 0], p: [x + d, d], override });
    }
    return out;
}
