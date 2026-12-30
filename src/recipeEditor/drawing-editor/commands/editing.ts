import { closedLoops } from '../document/closed-loops.js';
import type {
    CommandInputs,
    CommandSession,
    DrawingEntity,
    DrawingHit,
    DrawingStore,
    EntityGeometry,
    Measurements,
} from '../types.js';
import type { Point2 } from '../../types.js';
type Segment = InstanceType<typeof G.Segment>;
import { Geometry as G } from '../geometry/geometry.js';
import { extendSegment } from '../geometry/extend.js';
import { element } from '../../shared/core/dom.js';
import { magnitude, vectorAngle } from '../../shared/core/math.js';
import { hatchRegion } from '../geometry/hatch-region.js';
import { Construction } from '../geometry/construction.js';
import { formatNumber } from '../document/units.js';
import { L, template } from '../i18n.js';

const { sub, dist, degrees } = G;

const REFERENCE_LINE_MODES = new Set(['Parallel line', 'Perpendicular line', 'Tangent line']);

// Curve and annotation editing that does not depend on the interactive pick
// loop. Every operation mutates the document through the store.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {CommandInputs} deps.inputs
 * @param {Measurements} deps.measurements
 * @param {EntityGeometry} deps.entities
 * @param {import('../types.js').PropertyTransfer} deps.propertyTransfer
 * @param {() => string} deps.getActiveLayer
 * @param {(text?: string) => void} deps.finish
 * @param {(shape:import('../types.js').HatchShape,id?:number)=>void} deps.openHatch
 */
export function createEditingCommands({
    store,
    session,
    inputs,
    measurements,
    entities,
    propertyTransfer,
    getActiveLayer,
    finish,
    openHatch,
}: {
    store: DrawingStore;
    session: CommandSession;
    inputs: CommandInputs;
    measurements: Measurements;
    entities: EntityGeometry;
    propertyTransfer: import('../types.js').PropertyTransfer;
    getActiveLayer: () => string;
    finish: (text?: string) => void;
    openHatch: (shape: import('../types.js').HatchShape, id?: number) => void;
}) {
    const { contour, contourEntity, nearestSegment, segmentEntity, segments } = entities;

    function join() {
        const selection = store.selectedEntities();
        if (selection.length < 2 || selection.some((entity) => !entity.vertices || entity.closed))
            throw Error(L('Select at least two open curves'));
        if (new Set(selection.map((entity) => entity.layer.toLowerCase())).size !== 1)
            throw Error(L('Join requires objects on the same layer'));
        propertyTransfer.requireCompatible(selection);
        const { contours, junctions, dropped } = G.build_chains(selection.flatMap(segments));
        if (junctions.length || dropped) throw Error(L('Select one chain without branches or zero-length segments'));
        const joined =
            contours.length === 2 && contours.every((item) => !item.closed)
                ? G.join_open_corner(contours[0], contours[1])
                : contours.length === 1
                  ? contours[0]
                  : undefined;
        if (!joined) throw Error(L('Select one connected chain or two open chains meeting at a corner'));
        store.change(() => {
            store.remove(selection.map((entity) => entity.id));
            store.put(propertyTransfer.inherit(contourEntity(joined), selection[0]), selection[0].layer);
        }, []);
        finish(L('Joined'));
    }

    /** @param {DrawingHit} hit @param {Segment[]} parts */
    function splitReplace(hit: DrawingHit, parts: Segment[], replacements = new Map([[hit.index, parts]])) {
        const width = propertyTransfer.width(hit.entity);
        const contours = G.replace_contour_segments(contour(hit.entity), replacements);
        store.remove([hit.entity.id]);
        contours.forEach((item) => {
            const kind =
                item.segment_count === 1 && !width
                    ? Math.abs(item.vertices[0][2]) > 1e-12
                        ? 'arc'
                        : 'line'
                    : 'polyline';
            store.put(propertyTransfer.inherit(contourEntity(item, kind), hit.entity), hit.entity.layer);
        });
    }

    /** @param {Segment} segment @param {readonly number[]} start @param {readonly number[]} end */
    function retained(segment: Segment, start: readonly number[], end: readonly number[]) {
        const t0 = G.segment_parameter(segment, start);
        const t1 = G.segment_parameter(segment, end);
        if (Math.abs(t0 - t1) < 1e-8) throw Error(L('Zero-length result'));
        if (!segment.bulge) return t0 < t1 ? new G.Segment(start, end) : new G.Segment(end, start);
        return G.segment_slice(segment, Math.min(t0, t1), Math.max(t0, t1));
    }

    /** @param {DrawingHit} first @param {DrawingHit} second */
    function corner(first: DrawingHit, second: DrawingHit) {
        if (!first.segment || !second.segment) throw Error(L('Pick two different segments'));
        if (first.entity.id === second.entity.id && first.index === second.index)
            throw Error(L('Pick two different segments'));
        propertyTransfer.validate(first.entity);
        propertyTransfer.validate(second.entity);
        const shape = G.corner_between_lines(first.segment, second.segment, first.point, second.point, inputs.value(), {
            fillet: session.mode === 'Fillet',
        });
        let firstSegment = retained(first.segment, ...shape.first);
        let secondSegment = retained(second.segment, ...shape.second);
        let connector = G.corner_connector(shape);
        store.change(() => {
            if (first.entity.id === second.entity.id) {
                const shapeSegments = [...contour(first.entity).segments()];
                const count = shapeSegments.length;
                let index = first.index;
                let last = second.index;
                /** @param {number} position */
                const next = (position: number) => (first.entity.closed ? (position + 1) % count : position + 1);
                if (next(index) !== last && next(last) !== index) throw Error(L('Select adjacent contour segments'));
                if (next(last) === index) {
                    [index, last] = [last, index];
                    [firstSegment, secondSegment] = [secondSegment, firstSegment];
                    connector = connector.flipped();
                }
                if (dist(firstSegment.end, connector.start) > dist(firstSegment.end, connector.end))
                    connector = connector.flipped();
                if (dist(firstSegment.end, connector.start) > 1e-5 || dist(connector.end, secondSegment.start) > 1e-5)
                    throw Error(L('Pick the sides away from the corner'));
                shapeSegments[index] = firstSegment;
                shapeSegments[last] = secondSegment;
                shapeSegments.splice(index + 1, 0, connector);
                const updated = new G.Contour(
                    [
                        ...shapeSegments.map((segment) => [...segment.start, segment.bulge]),
                        ...(!first.entity.closed ? [[...shapeSegments[shapeSegments.length - 1].end, 0]] : []),
                    ],
                    first.entity.closed,
                );
                Object.assign(first.entity, contourEntity(updated));
            } else {
                splitReplace(first, [firstSegment]);
                splitReplace(second, [secondSegment]);
                store.put(propertyTransfer.inherit(segmentEntity(connector), first.entity), first.entity.layer);
            }
        }, [first.entity.id, second.entity.id]);
    }

    /** @param {Point2} point */
    function hatchAt(point: Point2) {
        const loops = hatchRegion(store.entities().filter(store.visible).flatMap(segments), point);
        openHatch({
            kind: 'hatch',
            loops: closedLoops(loops.map((loop) => contourEntity(loop))),
            spacing: 5,
            angle: 0,
        });
    }

    function hatchSelection() {
        const selection = store.selectedEntities();
        if (selection.length === 1 && selection[0].kind === 'hatch') {
            openHatch(selection[0], selection[0].id);
            return;
        }
        if (!selection.length || selection.some((e) => !e.vertices)) return;
        const closed = selection.filter((e) => e.closed).map((e) => contour(e));
        const open = selection.filter((e) => !e.closed).flatMap(segments);
        if (open.length) {
            const chains = G.build_chains(open);
            if (chains.junctions || chains.dropped || chains.contours.some((c) => !c.closed)) return;
            closed.push(...chains.contours);
        }
        if (closed.length)
            openHatch({
                kind: 'hatch',
                loops: closedLoops(closed.map((loop) => contourEntity(loop))),
                spacing: 5,
                angle: 0,
            });
    }

    /** @param {DrawingEntity | undefined} entity @param {string} kind */
    function measure(entity: DrawingEntity | undefined, kind: string) {
        if (!entity) throw Error(L('Pick an object to measure'));
        const shape = entity.vertices ? contour(entity) : undefined;
        if (kind === 'area') {
            const area =
                entity.kind === 'ellipse'
                    ? Math.PI * magnitude(entity.major) ** 2 * entity.ratio
                    : shape?.closed
                      ? Math.abs(shape.signed_area())
                      : undefined;
            if (area === undefined) throw Error(L('Area requires a closed contour'));
            return template('Area {0} {1}²', measurements.lengthText(area, 2), measurements.displayUnit);
        }
        if (shape && (entity.kind === 'circle' || entity.kind === 'arc')) {
            const [edge] = shape.segments();
            const radius = G.arc_from_bulge(edge.start, edge.end, edge.bulge).radius;
            const diameter = template(
                'Diameter {0} {1}',
                measurements.lengthText(radius * 2),
                measurements.displayUnit,
            );
            return kind === 'diameter'
                ? diameter
                : `${template('Radius {0} {1}', measurements.lengthText(radius), measurements.displayUnit)} | ${diameter} | ${template('Length {0} {1}', measurements.lengthText(shape.length()), measurements.displayUnit)}`;
        }
        if (kind === 'diameter') throw Error(L('Diameter requires a circle or arc'));
        if (shape && entity.kind === 'line') {
            const [edge] = shape.segments();
            return `${template('Length {0} {1}', measurements.lengthText(shape.length()), measurements.displayUnit)} | ${template('Angle {0} deg', formatNumber(degrees(vectorAngle(sub(edge.end, edge.start)))))}`;
        }
        if (shape)
            return `${template('Length {0} {1}', measurements.lengthText(shape.length()), measurements.displayUnit)} | ${L(shape.closed ? 'Closed' : 'Open')}`;
        if (entity.kind === 'point')
            return template(
                'X {0} | Y {1} {2}',
                measurements.lengthText(entity.p[0]),
                measurements.lengthText(entity.p[1]),
                measurements.displayUnit,
            );
        throw Error(L('This object has no supported measurement'));
    }

    /** @param {DrawingHit} hit */
    function offsetResult(hit: DrawingHit) {
        if (!hit.segment) throw Error(L('Select a curve segment'));
        const shape = contour(hit.entity);
        const width = propertyTransfer.width(hit.entity);
        const side = element('offset-side').value;
        const directions = side === 'both' ? ['left', 'right'] : [side];
        const circle = !width && G.circle_geometry(shape);
        let usedRoundFallback = false;
        const created = directions.flatMap((direction) => {
            const amount =
                side === 'both' && direction === 'right'
                    ? measurements.lengthField('offset-right-distance')
                    : inputs.value();
            const distance = G.signed_distance(shape, amount, direction);
            if (circle) {
                const radius = circle[1] - distance * (shape.orientation === 'ccw' ? 1 : -1);
                if (radius <= 1e-6) throw Error(L('Offset radius collapses'));
                return [contourEntity(G.circle_contour(circle[0], radius).oriented(shape.orientation), 'circle')];
            }
            const result = G.offset_contour_result(shape, distance, element('offset-corner').value);
            usedRoundFallback ||= result.usedRoundFallback;
            return result.contours.map((part) =>
                !width && !part.closed && part.segment_count === 1
                    ? segmentEntity([...part.segments()][0])
                    : contourEntity(part),
            );
        });
        return {
            created: created.map((item) => propertyTransfer.inherit(item, hit.entity)),
            usedRoundFallback,
        };
    }

    /** @param {DrawingHit} hit */
    function offset(hit: DrawingHit) {
        const { created, usedRoundFallback } = offsetResult(hit);
        store.change(() => {
            if (!inputs.copyOriginal()) store.remove([hit.entity.id]);
            created.forEach((entity) => store.put(entity, hit.entity.layer));
        }, []);
        finish(L(usedRoundFallback ? 'Offset created using Round because Cut was not possible' : 'Offset created'));
    }

    /** @param {DrawingHit} hit @param {Point2} point @param {Point2} raw */
    function referenceCandidates(hit: DrawingHit, point: Point2, raw: Point2) {
        if (!hit.segment) throw Error(L('Select a straight segment'));
        if (session.mode === 'Tangent line' && Math.abs(hit.segment.bulge) < 1e-12)
            throw Error(L('Select a circle or circular arc'));
        if (session.mode !== 'Tangent line' && Math.abs(hit.segment.bulge) > 1e-12)
            throw Error(L('Select a straight segment'));
        const arc =
            Math.abs(hit.segment.bulge) > 1e-12
                ? G.arc_from_bulge(hit.segment.start, hit.segment.end, hit.segment.bulge)
                : undefined;
        const options = {
            direction: sub(hit.segment.end, hit.segment.start),
            center: arc?.center,
            radius: arc?.radius,
        };
        const starts =
            session.mode === 'Parallel line'
                ? Construction.parallel_origins(hit.segment, point, raw, inputs.parallelOptions())
                : [point];
        const length = inputs.infinite() ? 1 : inputs.value();
        return starts.map((start) => {
            const points = Construction.reference_line_points(session.mode, start, length, options);
            return inputs.line(...points);
        });
    }

    /** @param {DrawingHit} hit @param {Point2} point @param {Point2} raw */
    function referenceLine(hit: DrawingHit, point: Point2, raw: Point2) {
        const lines = referenceCandidates(hit, point, raw);
        const layer = getActiveLayer();
        store.change(() => {
            for (const line of lines) store.put(line, layer);
        }, []);
        finish(L(lines.length === 2 ? 'Parallel lines created' : 'Line created'));
    }

    /** @param {DrawingHit} hit @param {Point2} point */
    function applyCurveCommand(hit: DrawingHit, point: Point2) {
        if (!hit.segment) throw Error(L('Select a curve segment'));
        if (session.mode === 'Break element') {
            const breakPoint = nearestSegment(hit.segment, point);
            propertyTransfer.validate(hit.entity);
            store.change(() => {
                const contours = G.break_contour(contour(hit.entity), hit.index, breakPoint);
                store.remove([hit.entity.id]);
                contours.forEach((item) =>
                    store.put(propertyTransfer.inherit(contourEntity(item), hit.entity), hit.entity.layer),
                );
            }, []);
            finish(L('Broken'));
            return true;
        }
        if (session.mode === 'Trim segment') {
            const cutters = store
                .entities()
                .filter(store.visible)
                .flatMap((entity) =>
                    segments(entity).filter((_, index) => entity.id !== hit.entity.id || index !== hit.index),
                );
            const parts = G.remove_segment_interval(hit.segment, cutters, hit.point);
            store.change(() => splitReplace(hit, parts), []);
            finish(L('Trimmed'));
            return true;
        }
        if (!session.picks.length) {
            session.setPicks([hit]);
            return false;
        }
        const first = session.picks[0];
        if (session.mode === 'Extend') {
            if (!first.segment || first.entity.id === hit.entity.id || !['line', 'arc'].includes(first.entity.kind))
                throw Error(L('Pick an open line or arc and a separate boundary'));
            propertyTransfer.validate(first.entity);
            const result = extendSegment(first.segment, hit.segment, first.point, hit.entity.kind === 'xline');
            store.change(() => Object.assign(first.entity, segmentEntity(result)), [first.entity.id]);
            finish(L('Extended'));
            return true;
        }
        if (session.mode === 'Trim') {
            if (!first.segment) throw Error(L('Pick a different cutting segment'));
            if (first.entity.id === hit.entity.id && first.index === hit.index)
                throw Error(L('Pick a different cutting segment'));
            const firstPart = G.trim_segment_to_segment(first.segment, hit.segment, first.point);
            const secondPart = element('trim-both').checked
                ? G.trim_segment_to_segment(hit.segment, first.segment, hit.point)
                : undefined;
            store.change(() => {
                if (secondPart && first.entity.id === hit.entity.id)
                    splitReplace(
                        first,
                        [],
                        new Map([
                            [first.index, [firstPart]],
                            [hit.index, [secondPart]],
                        ]),
                    );
                else {
                    splitReplace(first, [firstPart]);
                    if (secondPart) splitReplace(hit, [secondPart]);
                }
            }, []);
            finish(L('Trimmed'));
            return true;
        }
        corner(first, hit);
        finish(template('{0} complete', L(session.mode)));
        return true;
    }

    /** @param {Point2[]} points */
    function stretchCandidates(points: Point2[]) {
        const [first, anchor, target] = points;
        if (!first || !anchor || !target) return [];
        const low = [Math.min(first[0], anchor[0]), Math.min(first[1], anchor[1])];
        const high = [Math.max(first[0], anchor[0]), Math.max(first[1], anchor[1])];
        if (high[0] - low[0] <= G.TOL || high[1] - low[1] <= G.TOL) throw Error(L('Stretch area needs a nonzero size'));
        const offset = G.sub(target, anchor);
        /** @param {readonly number[]} p */
        const inside = (p: readonly number[]) =>
            p[0] >= low[0] - 1e-9 && p[0] <= high[0] + 1e-9 && p[1] >= low[1] - 1e-9 && p[1] <= high[1] + 1e-9;
        /** @type {DrawingEntity[]} */
        const result: DrawingEntity[] = [];
        for (const entity of store.entities().filter(store.editable)) {
            if (entity.kind === 'xline') continue;
            const [x0, y0, x1, y1] = entities.bounds(entity);
            const whole = inside([x0, y0]) && inside([x1, y1]);
            if (whole) {
                propertyTransfer.validate(entity);
                result.push(entities.transform(entity, (p) => G.add(p, offset)));
                continue;
            }
            const partial = structuredClone(entity);
            if (partial.vertices && ['line', 'polyline', 'rectangle'].includes(partial.kind)) {
                if (!partial.vertices.some(inside)) continue;
                propertyTransfer.validate(entity);
                partial.vertices.forEach((vertex, index, vertices) => {
                    if (inside(vertex)) vertices[index] = [...G.add(vertex, offset), vertex[2]];
                });
                if (partial.kind === 'rectangle') partial.kind = 'polyline';
                if ([...contour(partial).segments()].some((s) => G.dist(s.start, s.end) <= G.TOL))
                    throw Error(L('Stretch would create a zero-length line'));
            } else if (partial.kind === 'spline') {
                if (!partial.points.some(inside)) continue;
                partial.points.forEach((point, index) => {
                    if (inside(point)) partial.points[index] = G.add(point, offset);
                });
            } else continue;
            result.push(partial);
        }
        return result;
    }

    /** @param {Point2[]} points */
    function stretch(points: Point2[]) {
        const candidates = stretchCandidates(points);
        if (!candidates.length) throw Error(L('No geometry in the stretch area'));
        store.change(
            () =>
                candidates.forEach((candidate) => {
                    const original = store.find(candidate.id);
                    if (original) Object.assign(original, candidate);
                }),
            candidates.map((entity) => entity.id),
        );
        return candidates.length;
    }

    return {
        applyCurveCommand,
        hatchAt,
        hatchSelection,
        join,
        measure,
        offset,
        offsetResult,
        referenceCommands: REFERENCE_LINE_MODES,
        referenceCandidates,
        referenceLine,
        stretch,
        stretchCandidates,
    };
}
