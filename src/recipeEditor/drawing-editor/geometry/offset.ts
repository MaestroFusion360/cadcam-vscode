// SPDX-License-Identifier: GPL-3.0-only
// Exact line/arc offsets, including topology repair and clearance validation.
import { required } from '../document/required.js';
import { template } from '../i18n.js';
import { angle, clamp, fail, minBy } from './common.js';
import { BoundsIndex, expandedBounds } from './spatial-index.js';

type Core = typeof import('./geometry.js').GeometryCore;
type Segment = InstanceType<Core['Segment']>;
type Contour = InstanceType<Core['Contour']>;
type Coordinates = readonly number[];

/** @param {Core} core */
export function createOffsetOperations(core: Core) {
    const {
        TOL,
        TAU,
        Segment,
        ContourError,
        Nodes,
        add,
        sub,
        mul,
        dot,
        dist,
        near,
        cross,
        mod,
        arc_from_bulge,
        segment_support_intersections,
        segment_tangent,
        segment_point,
        segment_parameter,
        segment_intersections,
        segment_length,
        segment_distance,
        segment_slice,
        fromSegments,
    } = core;
    const { abs, hypot, sqrt, atan2 } = Math;
    const E = 1e-12;

    /**
     * @param {Contour} c
     * @param {number} d
     * @param {string} side
     */
    function signed_distance(c: Contour, d: number, side: string) {
        if (!['left', 'right', 'inside', 'outside'].includes(side))
            throw new ContourError(template('Unknown offset side: {0}', side));
        if (!(Number.isFinite(d) && d > 0)) throw new ContourError('Offset distance must be positive');
        if (side === 'left') return d;
        if (side === 'right') return -d;
        if (!c.closed) throw new ContourError('Open contour: use Left or Right');
        if (!['ccw', 'cw'].includes(c.orientation))
            throw new ContourError('Could not determine contour direction (zero area)');
        const inward = c.orientation === 'ccw' ? d : -d;
        return side === 'inside' ? inward : -inward;
    }
    /**
     * @param {Segment} a
     * @param {Segment} b
     * @param {Coordinates} p
     */
    function support_intersection(a: Segment, b: Segment, p: Coordinates) {
        const [, , ps] = segment_support_intersections(a, b);
        return ps.length ? minBy(ps, (q) => dist(q, p)) : null;
    }
    /**
     * @param {Segment} s
     * @param {Coordinates} a
     * @param {Coordinates} b
     */
    function trim_support(s: Segment, a: Coordinates, b: Coordinates) {
        if (abs(s.bulge) <= E || dist(a, b) <= TOL) return new Segment(a, b);
        const arc = arc_from_bulge(s.start, s.end, s.bulge),
            d = Math.sign(s.bulge),
            sweep = d * mod(d * (angle(b, arc.center) - angle(a, arc.center)), TAU);
        return new Segment(a, b, Math.tan(sweep / 4));
    }
    /**
     * @param {Segment[]} ss
     * @param {boolean} closed
     */
    function offset_result(ss: Segment[], closed: boolean, keep = false) {
        if (!keep) ss = ss.filter((s) => dist(s.start, s.end) > TOL);
        if (!ss.length) throw new ContourError('Offset collapsed to zero-length geometry');
        return fromSegments(ss, closed);
    }
    /** @param {Segment} s @param {number} signed */
    function offset_parallel_segment(s: Segment, signed: number) {
        if (abs(s.bulge) <= E) {
            const [dx, dy] = sub(s.end, s.start);
            const l = hypot(dx, dy);
            if (l <= TOL) return null;
            const shift = [(-dy * signed) / l, (dx * signed) / l];
            return new Segment(add(s.start, shift), add(s.end, shift));
        }
        const arc = arc_from_bulge(s.start, s.end, s.bulge);
        const r = arc.radius - Math.sign(arc.sweep) * signed;
        if (r <= TOL) return null;
        const k = r / arc.radius;
        return new Segment(
            add(arc.center, mul(sub(s.start, arc.center), k)),
            add(arc.center, mul(sub(s.end, arc.center), k)),
            s.bulge,
        );
    }

    /**
     * @param {Contour} c
     * @param {number} signed
     */
    function raw_cut_offset(c: Contour, signed: number, corner = 'cut') {
        /** @type {Segment[]} */
        const ss: Segment[] = [];
        /** @type {Coordinates[]} */
        const refs: Coordinates[] = [];
        /** @type {Segment[]} */
        const source: Segment[] = [];
        for (const s of c.segments()) {
            if (dist(s.start, s.end) <= TOL) continue;
            if (abs(s.bulge) <= E) {
                const [dx, dy] = sub(s.end, s.start),
                    l = hypot(dx, dy);
                if (l <= TOL) continue;
                const shift = [(-dy * signed) / l, (dx * signed) / l];
                ss.push(new Segment(add(s.start, shift), add(s.end, shift)));
            } else {
                const a = arc_from_bulge(s.start, s.end, s.bulge),
                    r = a.radius - Math.sign(a.sweep) * signed,
                    k = r / a.radius;
                ss.push(
                    new Segment(
                        add(a.center, mul(sub(s.start, a.center), k)),
                        add(a.center, mul(sub(s.end, a.center), k)),
                        abs(r) > TOL ? s.bulge : 0,
                    ),
                );
            }
            refs.push(s.end);
            source.push(s);
        }
        if (!ss.length) throw new ContourError('Contour is degenerate after removing duplicate vertices');
        /** @type {Map<number, Segment>} */
        const connectors: Map<number, Segment> = new Map();
        for (let i = 0; i < (c.closed ? ss.length : ss.length - 1); i++) {
            const j = (i + 1) % ss.length,
                a = required(ss[i]),
                b = required(ss[j]);
            if (dist(a.end, b.start) <= TOL) continue;
            if (corner === 'round') {
                const incoming = segment_tangent(required(source[i]), true);
                const outgoing = segment_tangent(required(source[j]));
                const turn = Math.atan2(cross(incoming, outgoing), dot(incoming, outgoing));
                if (turn * signed < -TOL) {
                    connectors.set(i, new Segment(a.end, b.start, Math.tan(turn / 4)));
                    continue;
                }
            }
            const p = support_intersection(a, b, required(refs[i]));
            if (!p) connectors.set(i, new Segment(a.end, b.start));
            else {
                ss[i] = trim_support(a, a.start, p);
                ss[j] = trim_support(b, p, b.end);
            }
        }
        return offset_result(
            ss.flatMap((s, i) => {
                const next = connectors.get(i);
                return next ? [s, next] : [s];
            }),
            c.closed,
            true,
        );
    }
    // A raw parallel path is not a boundary: reversed edges, overlapping
    // supports and loops can appear when a narrow passage closes. Construct an
    // arrangement of exact line/arc slices and keep only those with clearance.
    /** @param {Segment} segment @param {Coordinates} point */
    function offset_parameter(segment: Segment, point: Coordinates) {
        const t = clamp(segment_parameter(segment, point));
        return dist(segment_point(segment, t), point) <= TOL * 2 ? t : null;
    }

    /** @param {Segment} a @param {Segment} b */
    function offset_intersections(a: Segment, b: Segment) {
        // Endpoints are needed for collinear/co-circular overlaps, which have
        // no isolated support intersection.
        return [...segment_intersections(a, b), a.start, a.end, b.start, b.end].filter(
            (point) => offset_parameter(a, point) !== null && offset_parameter(b, point) !== null,
        );
    }

    /** @param {Segment} segment */
    const segmentBounds = (segment: Segment) => fromSegments([segment]).bounds();

    /** @param {Segment[]} segments */
    function indexedSegments(segments: Segment[]) {
        const bounds = segments.map(segmentBounds);
        return { segments, bounds, tree: new BoundsIndex(bounds) };
    }

    type IndexedSegments = ReturnType<typeof indexedSegments>;
    /** @param {Segment} part @param {IndexedSegments} source @param {number} distance */
    function hasClearance(part: Segment, source: IndexedSegments, distance: number) {
        // If two curves are closer than distance, their exact AABBs must
        // overlap after expansion by distance. Add the geometric tolerance
        // to make the filter conservative. The narrow phase is unchanged.
        return !source.tree.some(
            expandedBounds(segmentBounds(part), distance + TOL * 4),
            (i) => segment_distance(part, required(source.segments[i])) < distance - TOL * 4,
        );
    }

    /** @param {IndexedSegments} source @param {Coordinates} point */
    function offset_inside(source: IndexedSegments, point: Coordinates) {
        let winding = 0;
        const x = required(point[0]),
            y = required(point[1]);
        // Horizontal ray; a tolerance band includes nearly coincident arc
        // endpoints that the existing analytic crossing test can accept.
        for (const i of source.tree.query([x - TOL * 2, y - TOL * 2, Infinity, y + TOL * 2])) {
            const s = required(source.segments[i]);
            const [ax, ay] = s.start,
                [bx, by] = s.end;
            if (abs(s.bulge) <= E) {
                if (ay > y !== by > y && ax + ((bx - ax) * (y - ay)) / (by - ay) > x) winding += Math.sign(by - ay);
                continue;
            }
            const arc = arc_from_bulge(s.start, s.end, s.bulge);
            const [cx, cy] = arc.center;
            const h2 = arc.radius ** 2 - (y - cy) ** 2;
            if (h2 <= 0) continue; // a horizontal tangent is not a crossing
            for (const crossing of [cx - sqrt(h2), cx + sqrt(h2)]) {
                if (crossing <= x) continue;
                const p = [crossing, y];
                const t = offset_parameter(s, p);
                if (t === null) continue;
                const direction = Math.sign((crossing - cx) * arc.sweep);
                // Half-open intervals avoid counting a shared vertex twice.
                if ((t === 0 && direction < 0) || (t === 1 && direction > 0)) continue;
                winding += direction;
            }
        }
        return winding !== 0;
    }

    /** @param {Coordinates} center @param {number} radius @param {number} direction */
    function offset_circle(center: Coordinates, radius: number, direction: number) {
        const a = add(center, [radius, 0]),
            b = add(center, [-radius, 0]);
        return [new Segment(a, b, direction), new Segment(b, a, direction)];
    }

    /** @param {Segment[]} source @param {number} signed @param {boolean} closed */
    function round_offset_candidates(source: Segment[], signed: number, closed: boolean) {
        const supports = source.map((s) => offset_parallel_segment(s, signed));
        const result = supports.filter((s) => s !== null);
        for (let i = 0; i < (closed ? source.length : source.length - 1); i++) {
            const j = (i + 1) % source.length;
            const first = required(source[i]),
                second = required(source[j]);
            if (closed) {
                // All portions of the vertex circle that are not nearest to
                // this vertex (or are on the wrong side) will be removed.
                result.push(...offset_circle(first.end, abs(signed), -Math.sign(signed)));
            } else {
                const a = segment_tangent(first, true),
                    b = segment_tangent(second);
                const turn = atan2(cross(a, b), dot(a, b));
                if (turn * signed >= -TOL) continue;
                const p = add(first.end, [-a[1] * signed, a[0] * signed]);
                const q = add(second.start, [-b[1] * signed, b[0] * signed]);
                if (dist(p, q) > TOL) result.push(new Segment(p, q, Math.tan(turn / 4)));
            }
        }
        return result;
    }

    // Retain exact support parameters through topology repair. In particular,
    // a tiny arc slice is a poor source from which to reconstruct its circle.
    /** @type {WeakMap<Segment, {candidate: Segment, lo: number, hi: number}>} */
    const sliceOrigins: WeakMap<Segment, { candidate: Segment; lo: number; hi: number }> = new WeakMap();

    /** @param {Segment[]} candidates @param {Segment[]} guards @param {IndexedSegments} source @param {number} signed @param {boolean} closed */
    function offset_slices(
        candidates: Segment[],
        guards: Segment[],
        source: IndexedSegments,
        signed: number,
        closed: boolean,
    ) {
        const distance = abs(signed);
        const cutters = indexedSegments([...candidates, ...guards]);
        /** @type {Segment[]} */
        const parts: Segment[] = [];
        for (const [i, s] of candidates.entries()) {
            const values = [0, 1];
            for (const j of cutters.tree.query(expandedBounds(required(cutters.bounds[i]), TOL))) {
                if (i === j) continue;
                for (const p of offset_intersections(s, required(cutters.segments[j]))) {
                    const t = offset_parameter(s, p);
                    if (t !== null) values.push(t);
                }
            }
            values.sort((a, b) => a - b);
            const length = segment_length(s);
            let lo = 0;
            for (const hi of values) {
                if ((hi - lo) * length <= TOL || dist(segment_point(s, lo), segment_point(s, hi)) <= TOL) continue;
                const part = segment_slice(s, lo, hi);
                sliceOrigins.set(part, { candidate: s, lo, hi });
                lo = hi;
                if (!hasClearance(part, source, distance)) continue;
                if (closed && offset_inside(source, segment_point(part, 0.5)) !== signed > 0) continue;
                parts.push(part);
            }
        }
        return parts;
    }

    type OffsetEdge = { start: number; end: number; segment: Segment };
    /** @param {Segment} a @param {Segment} b */
    function merge_offset_segments(a: Segment, b: Segment) {
        const first = sliceOrigins.get(a),
            second = sliceOrigins.get(b);
        if (first && second && first.candidate === second.candidate) {
            const candidate = first.candidate;
            // Parameter tolerance is expressed in drawing units, not an
            // angular constant on the tangents of potentially tiny slices.
            if (abs(first.hi - second.lo) * segment_length(candidate) > TOL * 4 || !near(a.end, b.start, TOL * 4))
                return null;
            const merged = segment_slice(candidate, first.lo, second.hi);
            sliceOrigins.set(merged, { candidate, lo: first.lo, hi: second.hi });
            return merged;
        }
        // Distinct supports may form one straight edge after a channel
        // collapses. Retain the original strict collinearity test for
        // those; untracked cut_round_joins get a roundoff allowance.
        // Compare tangents with a roundoff allowance scaled by the
        // coordinate magnitude and the shorter segment, capped so genuine
        // corners are not lost.
        if (abs(a.bulge) > E || abs(b.bulge) > E) return null;
        const u = segment_tangent(a),
            v = segment_tangent(b);
        const scale = Math.max(1, ...a.start.map(abs), ...a.end.map(abs), ...b.end.map(abs));
        const length = Math.min(segment_length(a), segment_length(b));
        const angularTolerance =
            first || second ? E : Math.min(1e-9, Math.max(E, (8 * Number.EPSILON * scale) / length));
        if (abs(cross(u, v)) > angularTolerance || dot(u, v) <= 0 || !near(a.end, b.start, TOL)) return null;
        if (dist(a.start, b.end) <= TOL) return null;
        return new Segment(a.start, b.end);
    }
    /** @param {Segment[]} chain @param {boolean} closed */
    function simplify_offset_chain(chain: Segment[], closed: boolean) {
        /** @type {Segment[]} */
        const result: Segment[] = [];
        for (const s of chain) {
            const last = result.at(-1);
            const merged = last && merge_offset_segments(last, s);
            if (merged) result[result.length - 1] = merged;
            else result.push(s);
        }
        if (closed && result.length > 2) {
            const merged = merge_offset_segments(required(result.at(-1)), required(result[0]));
            if (merged) {
                result.pop();
                result[0] = merged;
            }
        }
        return result;
    }
    /** @param {OffsetEdge[]} edges @param {number} nodeCount */
    function pruneDeadEnds(edges: OffsetEdge[], nodeCount: number) {
        /** @type {number[][]} */
        const incoming: number[][] = Array.from({ length: nodeCount }, () => []);
        /** @type {number[][]} */
        const outgoing: number[][] = Array.from({ length: nodeCount }, () => []);
        edges.forEach(({ start, end }, i) => {
            required(outgoing[start]).push(i);
            required(incoming[end]).push(i);
        });
        const inCount = incoming.map((items) => items.length);
        const outCount = outgoing.map((items) => items.length);
        const active = edges.map(() => true);
        const queue = inCount.map((_, i) => i).filter((i) => !inCount[i] || !outCount[i]);
        /** @param {number} i */
        function remove(i: number) {
            if (!active[i]) return;
            active[i] = false;
            const { start, end } = required(edges[i]);
            outCount[start] = required(outCount[start]) - 1;
            inCount[end] = required(inCount[end]) - 1;
            if (outCount[start] === 0) queue.push(start);
            if (inCount[end] === 0) queue.push(end);
        }
        // Same fixed point as repeatedly removing sources/sinks, but every
        // edge is removed at most once even along a very long dangling chain.
        for (let cursor = 0; cursor < queue.length; cursor++) {
            const node = required(queue[cursor]);
            if (inCount[node] && outCount[node]) continue;
            for (const i of required(incoming[node])) remove(i);
            for (const i of required(outgoing[node])) remove(i);
        }
        return edges.filter((_, i) => active[i]);
    }

    /** @param {Segment[]} parts @param {boolean} closed */
    function offset_chains(parts: Segment[], closed: boolean) {
        const nodes = new Nodes(TOL * 4);
        /** @type {Map<string, OffsetEdge>} */
        const seen: Map<string, OffsetEdge> = new Map();
        for (const segment of parts) {
            const start = nodes.node(segment.start),
                end = nodes.node(segment.end);
            if (start === end) continue;
            const key = `${start}:${end}:${segment.bulge.toFixed(9)}`;
            const opposite = `${end}:${start}:${(-segment.bulge || 0).toFixed(9)}`;
            if (seen.has(key)) continue;
            if (seen.has(opposite)) {
                seen.delete(opposite); // opposite traversals cancel at a collapsed channel
                continue;
            }
            seen.set(key, { start, end, segment });
        }
        const edges = closed ? pruneDeadEnds([...seen.values()], nodes.points.length) : [...seen.values()];
        /** @type {number[][]} */
        const outgoing: number[][] = nodes.points.map(() => []);
        const incoming = nodes.points.map(() => 0);
        edges.forEach(({ start, end }, i) => {
            required(outgoing[start]).push(i);
            incoming[end] = required(incoming[end]) + 1;
        });
        const visited = new Set();
        /** @type {Contour[]} */
        const result: Contour[] = [];
        /** @param {number} initial */
        function walk(initial: number) {
            const first = required(edges[initial]);
            /** @type {Segment[]} */
            const chain: Segment[] = [];
            const path = new Set([first.start]);
            let current = initial;
            let loop = false;
            while (!visited.has(current)) {
                visited.add(current);
                const { end, segment } = required(edges[current]);
                chain.push(segment);
                if (end === first.start) {
                    loop = true;
                    break;
                }
                if (path.has(end)) break;
                path.add(end);
                const next = required(outgoing[end]).filter((i) => !visited.has(i));
                if (!next.length || (!closed && next.length > 1)) break;
                // For CCW-normalized closed input, follow the boundary with
                // material on its left: clockwise from the incoming reverse.
                const t = segment_tangent(segment, true);
                const back = atan2(-t[1], -t[0]);
                current = minBy(next, (i) => {
                    const v = segment_tangent(required(edges[i]).segment);
                    return mod(back - atan2(v[1], v[0]), TAU);
                });
            }
            if (closed && !loop) return;
            if (!chain.length || (loop && chain.length < 2)) return;
            const contour = fromSegments(simplify_offset_chain(chain, loop), loop);
            if (!loop || contour.orientation !== 'degenerate') result.push(contour);
        }
        if (!closed) {
            edges.forEach(({ start }, i) => {
                if (required(incoming[start]) !== 1 || required(outgoing[start]).length !== 1) walk(i);
            });
        }
        edges.forEach((_, i) => walk(i));
        return result;
    }

    /** @param {IndexedSegments} source @param {boolean} closed */
    function simple_offset_boundary(source: IndexedSegments, closed: boolean) {
        const ss = source.segments;
        for (let i = 0; i < ss.length; i++) {
            const a = required(ss[i]);
            if (dist(a.start, a.end) <= TOL) return false;
            for (const j of source.tree.query(expandedBounds(required(source.bounds[i]), TOL * 4))) {
                if (j <= i) continue;
                const b = required(ss[j]);
                const shared = [] as Coordinates[];
                if (j === i + 1) shared.push(a.end);
                if (closed && i === 0 && j === ss.length - 1) shared.push(a.start);
                if (offset_intersections(a, b).some((p) => !shared.some((q) => near(p, q, TOL * 4)))) return false;
                // Two arcs with the same endpoints can overlap even when
                // their only distinct intersection points are endpoints.
                if (shared.length === 2 && offset_parameter(b, segment_point(a, 0.5)) !== null) return false;
            }
        }
        return true;
    }

    /**
     * Parallel offset of a line/arc contour, with analytic intersection
     * splitting and full-segment clearance checks. Closed inputs must be
     * simple; open inputs may cross if their resulting chains validate.
     * No polygon tessellation. Report when Cut required Round.
     * @param {Contour} contour
     * @param {number} signed
     * @param {string} corner
     * @returns {{ contours: Contour[], usedRoundFallback: boolean }}
     */
    function offset_contour_result(
        contour: Contour,
        signed: number,
        corner: string = 'round',
    ): { contours: Contour[]; usedRoundFallback: boolean } {
        if (!Number.isFinite(signed) || abs(signed) <= TOL) fail('Offset distance must be positive');
        if (corner !== 'round' && corner !== 'cut')
            throw new ContourError(template('Unknown corner mode: {0}', corner));
        const reverse = contour.closed && contour.orientation === 'cw';
        const c = reverse ? contour.reversed() : contour;
        if (reverse) signed = -signed;
        const source = [...c.segments()].filter((s) => dist(s.start, s.end) > TOL);
        if (!source.length || c.orientation === 'degenerate') fail('Offset collapses the contour');
        const sourceIndex = indexedSegments(source);
        if (c.closed && !simple_offset_boundary(sourceIndex, true)) fail('The contour must not intersect itself');

        // Both normal directions and endpoint circles bound the forbidden
        // distance band, including portions near nonadjacent source segments.
        const distance = abs(signed);
        const guards = source.flatMap((s) => {
            const supports = [offset_parallel_segment(s, distance), offset_parallel_segment(s, -distance)].filter(
                (v) => v !== null,
            );
            return [...supports, ...offset_circle(s.start, distance, 1)];
        });
        if (!c.closed) guards.push(...offset_circle(required(source.at(-1)).end, distance, 1));
        /** @param {Segment[]} candidates */
        const solve = (candidates: Segment[]) => {
            const parts = offset_slices(
                candidates.filter((s) => dist(s.start, s.end) > TOL),
                guards,
                sourceIndex,
                signed,
                c.closed,
            );
            return offset_chains(parts, c.closed).filter((part) => {
                const ss = [...part.segments()];
                return (
                    simple_offset_boundary(indexedSegments(ss), part.closed) &&
                    ss.every((s) => hasClearance(s, sourceIndex, distance))
                );
            });
        };
        const round = () => solve(round_offset_candidates(source, signed, c.closed));
        // MiniCAD cuts joins on the surviving round boundaries. A miter can
        // cross a nearby wall, so check it before accepting the conversion.
        if (
            corner === 'cut' &&
            signed > 0 &&
            c.closed &&
            source.every((s) => abs(s.bulge) <= E) &&
            source.some(
                (s, i) => cross(sub(s.end, s.start), sub(required(source[(i + 1) % source.length]).end, s.end)) < 0,
            )
        ) {
            const parts = round();
            if (parts.length) {
                try {
                    const cut = parts.map((part) => {
                        const joined = cut_round_joins(part, c, distance, 1e-5);
                        return fromSegments(simplify_offset_chain([...joined.segments()], true), true);
                    });
                    if (
                        cut.every((part) => {
                            const edges = [...part.segments()];
                            return (
                                part.orientation === 'ccw' &&
                                simple_offset_boundary(indexedSegments(edges), true) &&
                                edges.every((edge) => abs(edge.bulge) <= E && hasClearance(edge, sourceIndex, distance))
                            );
                        })
                    )
                        return {
                            contours: reverse ? cut.map((part) => part.reversed()) : cut,
                            usedRoundFallback: false,
                        };
                } catch (error) {
                    if (!(error instanceof ContourError)) throw error;
                }
            }
        }
        // Fall back to intersecting raw supports. A missing support
        // (e.g. collapsed arc) cannot safely be extended into a cut join.
        const canCut = corner === 'cut' && source.every((s) => offset_parallel_segment(s, signed) !== null);
        let result = corner === 'cut' && canCut ? solve([...raw_cut_offset(c, signed, 'cut').segments()]) : [];
        const usedRoundFallback = corner === 'cut' && !result.length;
        if (!result.length) result = round();
        if (!result.length) fail('Offset collapses the contour');
        return { contours: reverse ? result.map((part) => part.reversed()) : result, usedRoundFallback };
    }

    /** @param {Contour} contour @param {number} signed @param {string} corner */
    function offset_contour(contour: Contour, signed: number, corner: string = 'round') {
        return offset_contour_result(contour, signed, corner).contours;
    }

    /** @param {Segment} s @param {boolean} end */
    const tangent = (s: Segment, end: boolean) => {
        if (abs(s.bulge) <= E && dist(s.start, s.end) <= TOL) return [0, 0];
        return segment_tangent(s, end);
    };
    /** @param {Segment} a @param {Segment} b */
    const tangent_gap = (a: Segment, b: Segment) =>
        Math.acos(Math.max(-1, Math.min(1, dot(tangent(a, true), tangent(b, false)))));
    /**
     * @param {Contour} c
     */
    function trim_offset_loops(c: Contour) {
        const ss = [...c.segments()];
        let i = 0;
        while (i + 2 < ss.length) {
            const a = required(ss[i]),
                m = required(ss[i + 1]),
                b = required(ss[i + 2]);
            if (
                abs(m.bulge) <= E &&
                dist(a.end, m.start) <= TOL &&
                dist(m.end, b.start) <= TOL &&
                tangent_gap(a, m) > 1e-3 &&
                tangent_gap(m, b) > 1e-3
            ) {
                const p = support_intersection(a, b, segment_point(m, 0.5));
                if (p && dist(p, a.end) > TOL) {
                    ss[i] = trim_support(a, a.start, p);
                    ss[i + 2] = trim_support(b, p, b.end);
                    ss.splice(i + 1, 1);
                    continue;
                }
            }
            i++;
        }
        return offset_result(ss, c.closed, true);
    }
    /**
     * @param {Contour} result
     * @param {Contour} source
     * @param {number} distance
     * @param {number} eps
     */
    function cut_round_joins(result: Contour, source: Contour, distance: number, eps: number) {
        const ss = [...result.segments()];
        let i = 0;
        while (i < ss.length) {
            const s = required(ss[i]);
            if (abs(s.bulge) <= E || ss.length < 3 || (!result.closed && (i === 0 || i === ss.length - 1))) {
                i++;
                continue;
            }
            const a = arc_from_bulge(s.start, s.end, s.bulge),
                ps = source.vertices.map((v) => v.slice(0, 2));
            if (
                abs(a.radius - distance) > eps ||
                !ps.some((v) => dist(a.center, v) <= eps) ||
                [s.start, s.end].some((e) => ps.some((v) => dist(e, v) <= eps))
            ) {
                i++;
                continue;
            }
            const before = (i - 1 + ss.length) % ss.length,
                after = (i + 1) % ss.length,
                f = required(ss[before]),
                b = required(ss[after]),
                p = support_intersection(f, b, a.center);
            if (!p) {
                ss[i++] = new Segment(s.start, s.end);
                continue;
            }
            ss[before] = trim_support(f, f.start, p);
            ss[after] = trim_support(b, p, b.end);
            ss.splice(i, 1);
        }
        return offset_result(ss, result.closed);
    }

    return {
        signed_distance,
        raw_cut_offset,
        offset_contour,
        offset_contour_result,
        trim_offset_loops,
        cut_round_joins,
    };
}
