// SPDX-License-Identifier: GPL-3.0-only
import { required } from '../document/required.js';
import { clamp, fail, minBy, type Coordinates } from './common.js';
import { TOL, E, sub, dot, cross, dist, near, line_intersection, JOIN_TOL, abs, hypot } from './planar.js';
import {
    Segment,
    Contour,
    unique,
    segment_point,
    segment_parameter,
    segment_intersections,
    parameter_tolerance,
    segment_slice,
    fromSegments,
} from './segments.js';

export function break_contour(c: Contour, index: number, p: Coordinates) {
    const ss = [...c.segments()],
        s = required(ss[index]),
        t = clamp(segment_parameter(s, p));
    let before, after;
    if (near(segment_point(s, t), s.start, TOL)) {
        before = ss.slice(0, index);
        after = ss.slice(index);
    } else if (near(segment_point(s, t), s.end, TOL)) {
        before = ss.slice(0, index + 1);
        after = ss.slice(index + 1);
    } else {
        before = [...ss.slice(0, index), segment_slice(s, 0, t)];
        after = [segment_slice(s, t, 1), ...ss.slice(index + 1)];
    }
    if (!c.closed && (!before.length || !after.length)) fail('Pick an interior point; this element already ends here');
    return (c.closed ? [[...after, ...before]] : [before, after]).map((r) => fromSegments(r));
}
export function remove_segment_interval(s: Segment, cutters: Segment[], p: Coordinates) {
    const tol = parameter_tolerance(s),
        points = unique(cutters.flatMap((c) => segment_intersections(s, c))),
        ts = points
            .map((p) => segment_parameter(s, p))
            .filter((t) => tol < t && t < 1 - tol)
            .sort((a, b) => a - b);
    if (!ts.length) {
        if (points.some((p) => near(p, s.start, TOL)) && points.some((p) => near(p, s.end, TOL))) return [];
        fail('No intersections inside the segment');
    }
    const click = segment_parameter(s, p);
    if (ts.some((t) => abs(click - t) <= tol)) fail('Click between intersections, not on an intersection');
    const lo = Math.max(0, ...ts.filter((t) => t <= click)),
        hi = Math.min(1, ...ts.filter((t) => t >= click)),
        result = [];
    if (lo > tol) result.push(segment_slice(s, 0, lo));
    if (hi < 1 - tol) result.push(segment_slice(s, hi, 1));
    return result;
}
export function trim_segment_to_segment(first: Segment, second: Segment, keep: Coordinates) {
    const points = segment_intersections(first, second, { extend_lines: true });
    if (!points.length) fail('Selected segments do not intersect');
    const click = segment_parameter(first, keep),
        t = minBy(
            points.map((p) => segment_parameter(first, p)),
            (v) => abs(v - click),
        );
    if (abs(t - click) <= parameter_tolerance(first)) fail('Click the kept side away from the intersection');
    return click < t ? segment_slice(first, 0, t) : segment_slice(first, t, 1);
}
export function replace_contour_segments(c: Contour, replacements: ReadonlyMap<number, Segment[]>) {
    const runs: Segment[][] = [];
    let i = 0;
    for (const s of c.segments()) {
        for (const part of replacements.get(i++) ?? [s]) {
            const run = runs.at(-1);
            const last = run?.at(-1);
            if (run && last && near(last.end, part.start, TOL)) run.push(part);
            else runs.push([part]);
        }
    }
    const lastRun = runs.at(-1);
    const lastPart = lastRun?.at(-1);
    if (
        c.closed &&
        lastRun &&
        lastPart &&
        runs.length > 1 &&
        near(lastPart.end, required(required(runs[0])[0]).start, TOL)
    ) {
        runs.pop();
        runs[0] = [...lastRun, ...required(runs[0])];
    }
    return runs.map((r) => fromSegments(r, c.closed && near(required(r[0]).start, required(r[r.length - 1]).end, TOL)));
}
export function join_open_corner(first: Contour, second: Contour) {
    const candidates: [number, Contour][] = [];
    for (const a of [first, first.reversed()])
        for (const b of [second, second.reversed()]) {
            const l = [...a.segments()],
                r = [...b.segments()],
                s1 = l.at(-1),
                s2 = r[0];
            if (!s1 || !s2) continue;
            if (abs(s1.bulge) > E || abs(s2.bulge) > E) continue;
            if (abs(s1.end[0] - s2.start[0]) > JOIN_TOL && abs(s1.end[1] - s2.start[1]) > JOIN_TOL) continue;
            const c = line_intersection(s1.start, s1.end, s2.start, s2.end);
            if (!c) {
                const v1 = sub(s1.end, s1.start),
                    v2 = sub(s2.end, s2.start),
                    g = sub(s2.start, s1.end);
                if (abs(cross(v1, g)) <= JOIN_TOL * hypot(...v1) && dot(v1, v2) > 0 && dot(v1, g) > 0)
                    candidates.push([hypot(...g), fromSegments([...l, new Segment(s1.end, s2.start), ...r])]);
                continue;
            }
            if (!near(c, s1.end, JOIN_TOL) && !near(c, s2.start, JOIN_TOL)) continue;
            if (segment_parameter(s1, c) < 1 - TOL || segment_parameter(s2, c) > TOL) continue;
            candidates.push([
                dist(s1.end, c) + dist(s2.start, c),
                fromSegments([...l.slice(0, -1), new Segment(s1.start, c), new Segment(c, s2.end), ...r.slice(1)]),
            ]);
        }
    if (!candidates.length) fail('Select one connected chain, or align open straight ends on X or Y before Join');
    return minBy(candidates, (c) => c[0])[1];
}
