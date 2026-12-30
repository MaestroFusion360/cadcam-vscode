import type { Point2 } from '../../types.js';
import type { DraftSymbol, SymbolPrimitive } from '../types.js';
import { Geometry as G } from './geometry.js';
import { threadGeometry } from './threads.js';
import { required } from '../document/required.js';
import { L } from '../i18n.js';
import { rotate } from '../../shared/core/math.js';
const { add, sub, mul, dist } = G;
/** @param {DraftSymbol} entity @returns {SymbolPrimitive[]} */
export function draftGeometry(entity: DraftSymbol): SymbolPrimitive[] {
    const { height: h, parameters: p } = entity;
    if (![...entity.p, entity.angle ?? 0].every(Number.isFinite))
        throw Error(L('Coordinates and direction must be finite'));
    if (!Number.isFinite(h) || h <= 0) throw Error(L('Use positive finite dimensions'));
    if (p.tool === 'thread') return threadGeometry(p, h);
    const rotation = entity.angle ?? 0;
    const size = p.arrow_length * p.arrow_scale,
        width = p.arrow_width * p.arrow_scale;
    if (!(p.arrow_scale > 0 && Number.isFinite(p.arrow_scale))) throw Error(L('Use positive finite arrow dimensions'));
    if (![size, width, h, p.length].every((x) => x > 0 && Number.isFinite(x)))
        throw Error(L('Use positive finite annotation dimensions'));
    if (!p.label?.trim()) throw Error(L('Enter an annotation label'));
    /** @type {SymbolPrimitive[]} */
    const out: SymbolPrimitive[] = [];
    /** @param {Point2} a @param {Point2} b */
    function line(a: Point2, b: Point2, weight = p.lineweight ?? 25) {
        out.push({ type: 'line', a, b, weight });
    }
    /** @param {Point2} a @param {string} value */
    function text(a: Point2, value: string, gap = 0) {
        out.push({
            type: 'text',
            text: value,
            p: add(a, rotate([0, gap], -rotation)),
            height: h,
            angle: -rotation,
            align: 'center',
        });
    }
    /** @param {Point2} tip @param {Point2} unit */
    function arrow(tip: Point2, unit: Point2) {
        if (p.head === 'none') return;
        if (p.head === 'dot') {
            out.push({ type: 'circle', center: tip, radius: width / 2, filled: true });
            return;
        }
        const tail = sub(tip, mul(unit, size)),
            normal = mul([-unit[1], unit[0]], width / 2);
        const a = add(tail, normal),
            b = sub(tail, normal);
        if (p.head === 'filled') out.push({ type: 'triangle', points: [tip, a, b] });
        else if (p.head === 'open' || p.head === 'closed') {
            line(a, tip);
            line(tip, b);
            if (p.head === 'closed') line(b, a);
        } else throw Error(L('Unknown arrow style'));
    }
    /** @param {Point2} start @param {Point2} elbow @param {number} length @param {number} side */
    function leader(start: Point2, elbow: Point2, length: number, side: number) {
        if (!(dist(start, elbow) >= 1e-9))
            throw Error(L('The leader needs an inclined segment and a horizontal shelf'));
        if (!(length >= 1e-9 && Number.isFinite(length))) throw Error(L('Shelf length must be positive'));
        const delta = rotate([side < 0 ? -length : length, 0], -rotation);
        line(start, elbow);
        line(elbow, add(elbow, delta));
        arrow(start, G.unit(sub(start, elbow)));
        text(add(elbow, mul(delta, 0.5)), p.label, p.tool === 'detail' ? h / 4 : h * 0.2);
    }
    if (p.tool === 'view' || p.tool === 'section') {
        if (!/^\p{Lu}{1,3}$/u.test(p.label)) throw Error(L('Use one to three uppercase datum letters'));
        /** @type {[Point2,Point2][]} */
        const tips: [Point2, Point2][] = [];
        if (p.tool === 'view')
            tips.push([
                [0, 0],
                [0, 1],
            ]);
        else {
            const points = p.section_points ?? [
                    [0, 0],
                    [0, p.length],
                ],
                last = points.length - 1;
            const stroke = p.stroke_length ?? 10,
                offset = p.arrow_offset ?? 2.5;
            if (last < 1 || points.some((v, i) => i > 0 && !(dist(v, required(points[i - 1])) >= 1e-6)))
                throw Error(L('Section points must differ'));
            if (!(stroke >= 8 && stroke <= 20)) throw Error(L('Section end strokes must be between 8 and 20 mm'));
            if (!(offset >= 2 && offset <= 3)) throw Error(L('Section arrow offset must be between 2 and 3 mm'));
            for (const i of [0, last]) {
                const first = required(points[i]),
                    other = required(points[i ? last - 1 : 1]);
                const u = G.unit(sub(other, first));
                line(sub(first, mul(u, stroke)), first, 70);
                tips.push([sub(first, mul(u, stroke - offset)), i ? mul(u, -1) : u]);
            }
            for (let i = 1; i < last; i++) {
                const v = required(points[i]);
                for (const j of [i - 1, i + 1]) {
                    const b = required(points[j]);
                    line(v, add(v, mul(G.unit(sub(b, v)), Math.min(5, dist(v, b) / 3))), 70);
                }
            }
            if (last > 1 && p.section_connectors)
                for (let i = 0; i < last; i++) {
                    const a = required(points[i]),
                        b = required(points[i + 1]),
                        u = G.unit(sub(b, a)),
                        step = dist(a, b) / 3;
                    line(
                        add(a, mul(u, Math.min(i ? 5 : 10, step))),
                        sub(b, mul(u, Math.min(i === last - 1 ? 10 : 5, step))),
                        18,
                    );
                }
            if (p.section_caption !== false) text(p.caption_point ?? [6 * h, p.length / 2], p.label + '-' + p.label);
        }
        for (const [tip, u] of tips) {
            const normal = mul([-u[1], u[0]], p.reverse ? -1 : 1),
                tail = sub(tip, mul(normal, 4 * size));
            line(tip, tail);
            arrow(tip, normal);
            text(tail, p.label, p.tool === 'section' && rotate(sub(tail, tip), rotation)[1] < -1e-9 ? -2 * h : h);
        }
    } else if (p.tool === 'detail') {
        const rx = p.radius_x ?? 10,
            ry = p.detail_shape === 'oval' ? (p.radius_y ?? 10) : rx;
        if (![rx, ry, h].every((v) => v > 0 && Number.isFinite(v)))
            throw Error(L('Use positive finite detail dimensions'));
        const elbow = p.elbow ?? [rx + 3 * h, 2 * h],
            norm = Math.hypot(elbow[0] / rx, elbow[1] / ry);
        if (!(norm > 1)) throw Error(L('Place the leader elbow outside the detail boundary'));
        if (Math.abs(rx - ry) < 1e-9) out.push({ type: 'circle', center: [0, 0], radius: rx });
        else out.push({ type: 'ellipse', center: [0, 0], rx, ry, angle: 0 });
        leader(mul(elbow, 1 / norm), elbow, p.shelf_length ?? 4 * h, p.shelf_side ?? (elbow[0] < 0 ? -1 : 1));
    } else if (p.tool === 'position') {
        const elbow = p.elbow ?? [10, 10],
            end = p.shelf_end ?? [25, 10];
        leader(
            p.anchor ?? [0, 0],
            elbow,
            p.shelf_length ?? dist(elbow, end),
            p.shelf_side ?? (end[0] < elbow[0] ? -1 : 1),
        );
    } else throw Error(L('Unsupported annotation family'));
    return out;
}
