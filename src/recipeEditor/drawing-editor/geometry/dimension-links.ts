import type { DrawingHit, DrawingEntity, DimensionShape } from '../types.js';
import type { Point2 } from '../../types.js';
import { Geometry as G } from './geometry.js';
import { required } from '../document/required.js';
import { L } from '../i18n.js';
import { lookupFit } from './fits.js';
import { mmToModel, dimensionFactor } from '../document/units.js';
const { add, sub, mul, mod, TAU } = G;
/**
 * @param {DrawingHit[]} picks
 * @param {Point2} p
 * @returns {[Point2, Point2, Point2]}
 */
export function lineSector(picks: DrawingHit[], p: Point2): [Point2, Point2, Point2] {
    const [first, second] = picks.map((pick) => pick.segment);
    if (!first || !second) throw Error(L('Pick a straight edge'));
    const center = G.line_intersection(first.start, first.end, second.start, second.end);
    if (!center) throw Error(L('The lines must not be parallel or coincident'));
    /** @param {readonly number[]} v */
    const direction = (v: readonly number[]) => mod(Math.atan2(required(v[1]), required(v[0])), TAU);
    const rays = [first, second]
        .flatMap((line) => {
            const v = sub(line.end, line.start);
            return [v, mul(v, -1)];
        })
        .sort((a, b) => direction(a) - direction(b));
    const pointer = direction(sub(p, center));
    const index = rays.findIndex(
        (ray, i) =>
            mod(pointer - direction(ray), TAU) <=
            mod(direction(required(rays[(i + 1) % 4])) - direction(ray), TAU) + 1e-12,
    );
    return [center, add(center, required(rays[index])), add(center, required(rays[(index + 1) % 4]))];
}

/** @param {DimensionShape} dimension */
function detach(dimension: DimensionShape) {
    delete dimension.sources;
    if (dimension.annotation) {
        delete dimension.annotation.source_binding;
        delete dimension.annotation.source_signature;
    }
}
/** Remap only sources copied together, including across sheets.
 * @param {DrawingEntity[]} copies @param {Map<number,number>} ids */
export function relinkCopies(copies: DrawingEntity[], ids: Map<number, number>) {
    for (const e of copies)
        if (e.kind === 'dimension') {
            if (!e.sources?.every((s) => ids.has(s.id))) detach(e);
            else for (const s of e.sources) s.id = required(ids.get(s.id));
        }
}
/** @param {DimensionShape} dimension @param {Map<number,string>} handles */
export function nativeBinding(dimension: DimensionShape, handles: Map<number, string>) {
    const sources = dimension.sources;
    if (!sources?.length || !sources.every((s) => handles.has(s.id))) return;
    return {
        kind: dimension.dim,
        handles: sources.map((s) => required(handles.get(s.id))),
        indices: sources.map((s) => s.index),
    };
}
/** Rebuild measured geometry inside the same undo transaction as the source edit.
 * @param {import('../types.js').DrawingDocument} doc @param {(e:DrawingEntity)=>boolean} changed
 * @param {{candidates: DrawingEntity[], find: (id:number)=>DrawingEntity|undefined, onUpdate:(e:DrawingEntity)=>void}} [scope] */
export function refreshDimensions(
    doc: import('../types.js').DrawingDocument,
    changed: (e: DrawingEntity) => boolean,
    scope?: {
        candidates: DrawingEntity[];
        find: (id: number) => DrawingEntity | undefined;
        onUpdate: (e: DrawingEntity) => void;
    },
) {
    const candidates = scope?.candidates ?? doc.entities;
    if (!candidates.some((e) => e.kind === 'dimension' && e.sources?.length)) return;
    const byId = scope ? undefined : new Map(doc.entities.map((e) => [e.id, e]));
    const find = scope?.find ?? ((id) => byId?.get(id));
    for (const e of candidates) {
        if (e.kind !== 'dimension' || !e.sources?.length) continue;
        if (
            !e.sources.some((s) => {
                const source = find(s.id);
                return !source || changed(source);
            })
        )
            continue;
        scope?.onUpdate(e);
        /** @type {DrawingHit[]} */
        const picks: DrawingHit[] = [];
        for (const source of e.sources) {
            const entity = find(source.id);
            if (!entity?.vertices) break;
            const segment = [...new G.Contour(entity.vertices, entity.closed).segments()][source.index];
            if (!segment) break;
            picks.push({ entity, index: source.index, segment, point: e.p });
        }
        const segment = picks[0]?.segment;
        if (!segment || picks.length !== e.sources.length) {
            detach(e);
            continue;
        }
        let measured;
        if (e.dim === 'diameter' || e.dim === 'radius') {
            if (!segment.bulge) {
                detach(e);
                continue;
            }
            const arc = G.arc_from_bulge(segment.start, segment.end, segment.bulge);
            const direction = G.unit(sub(e.b, e.a));
            e.a = [arc.center[0], arc.center[1]];
            e.b = add(e.a, mul(direction, arc.radius));
            measured = arc.radius * (e.dim === 'diameter' ? 2 : 1);
        } else if (e.dim === 'angular') {
            if (picks.length !== 2 || picks.some((p) => p.segment?.bulge)) {
                detach(e);
                continue;
            }
            if (
                !G.line_intersection(
                    segment.start,
                    segment.end,
                    required(picks[1]?.segment).start,
                    required(picks[1]?.segment).end,
                )
            ) {
                detach(e);
                continue;
            }
            [e.center, e.a, e.b] = lineSector(picks, e.p);
        } else {
            if (segment.bulge) {
                detach(e);
                continue;
            }
            e.a = [segment.start[0], segment.start[1]];
            e.b = [segment.end[0], segment.end[1]];
            measured =
                e.dim === 'horizontal'
                    ? Math.abs(e.a[0] - e.b[0])
                    : e.dim === 'vertical'
                      ? Math.abs(e.a[1] - e.b[1])
                      : G.dist(e.a, e.b);
            if (measured < 1e-9) throw Error(L('Dimension must have a nonzero measured length'));
        }
        const annotation = e.annotation;
        if (
            measured &&
            annotation?.fit &&
            annotation.automatic !== false &&
            !annotation.numeric_override &&
            e.tolerance &&
            e.tolerance.format !== 'none'
        ) {
            const unit = mmToModel(1, doc.units ?? 4);
            const fit = lookupFit(measured / unit, annotation.fit);
            if (!fit) throw Error(L('Select a size between 0 and 500 mm for a fit'));
            e.tolerance.upper = fit.upper * unit * dimensionFactor(e);
            e.tolerance.lower = fit.lower * unit * dimensionFactor(e);
        }
        delete e.textPosition;
        delete e.textAngle;
        if (annotation) {
            delete annotation.shelf_elbow;
            delete annotation.source_signature;
        }
    }
}
