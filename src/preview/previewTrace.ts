import { t } from '../localization';
import { record } from '../model';

type Point = [number, number, number];

const planeNormals = new Map<number, Point>([
    [17, [0, 0, 1]],
    [18, [0, 1, 0]],
    [19, [1, 0, 0]],
]);

function finite(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

function point(value: unknown): value is Point {
    return Array.isArray(value) && value.length === 3 && value.every(finite);
}

function dot(a: Point, b: Point) {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross(a: Point, b: Point): Point {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function subtract(a: Point, b: Point): Point {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

// EGP v2.9.8: kernel/api/trace_geometry.py stamps every resolved motion with
// x_scale=0.5 for fanuc_turn and 1.0 for fanuc_mill. The CLI trace JSON has no
// top-level machine language. Require unanimous, explicit motion metadata.
export function traceLanguage(report: unknown): 'fanuc_mill' | 'fanuc_turn' | undefined {
    if (!record(report) || !Array.isArray(report.motions) || !report.motions.length) return undefined;
    if (report.motions.every((motion) => record(motion) && motion.x_scale === 0.5)) return 'fanuc_turn';
    if (report.motions.every((motion) => record(motion) && motion.x_scale === 1)) return 'fanuc_mill';
    return undefined;
}

function invalidGeometry(): never {
    throw new Error(t('EGP returned invalid trajectory geometry.'));
}

function arcPoints(start: Point, end: Point, arc: unknown, orientation: unknown): Point[] {
    if (!record(arc) || !point(arc.center) || !finite(arc.sweep) || arc.sweep <= 0 || !finite(arc.plane)) {
        return invalidGeometry();
    }
    const explicit = point(arc.normal);
    let normal = explicit ? (arc.normal as Point) : planeNormals.get(arc.plane);
    if (!normal) {
        return invalidGeometry();
    }
    if (!explicit && orientation != null) {
        if (!Array.isArray(orientation) || orientation.length !== 3 || !orientation.every(point)) {
            return invalidGeometry();
        }
        normal = [dot(orientation[0], normal), dot(orientation[1], normal), dot(orientation[2], normal)];
    }
    // EGP v2.9.8 kernel/geometry/arcs.py resolves center in physical radial XYZ.
    // Only the programmed start/end X require x_scale; never scale the center twice.
    const center = arc.center;
    const offset = subtract(start, center);
    const axialStart = dot(offset, normal);
    const radial: Point = [
        offset[0] - normal[0] * axialStart,
        offset[1] - normal[1] * axialStart,
        offset[2] - normal[2] * axialStart,
    ];
    const tangent = cross(normal, radial);
    const travel = dot(subtract(end, start), normal);
    // EGP records clockwise in plane coordinates. X × Z is −Y, opposite our G18 normal.
    const direction = Boolean(arc.clockwise) !== (arc.plane === 18) ? -1 : 1;
    const sweep = arc.sweep;
    const segments = Math.min(16384, Math.max(2, Math.ceil(sweep / (Math.PI / 60))));
    const points = [start];
    for (let index = 1; index < segments; index++) {
        const ratio = index / segments;
        const angle = sweep * ratio;
        const axial = axialStart + travel * ratio;
        const a = Math.cos(angle);
        const b = direction * Math.sin(angle);
        points.push([
            center[0] + radial[0] * a + tangent[0] * b + normal[0] * axial,
            center[1] + radial[1] * a + tangent[1] * b + normal[1] * axial,
            center[2] + radial[2] * a + tangent[2] * b + normal[2] * axial,
        ]);
    }
    points.push(end);
    return points;
}

export function previewTrace(report: unknown, turning = false) {
    if (!record(report) || !Array.isArray(report.motions)) {
        throw new Error(t('EGP did not return a motion trace.'));
    }
    const maxVertices = 4_000_000;
    const maxMotions = 1_000_000;
    if (report.motions.length > maxMotions) {
        throw new Error(t('EGP returned a trajectory that is too large.'));
    }
    const cutting: number[] = [];
    const rapid: number[] = [];
    const progress = new Uint32Array((report.motions.length + 1) * 2);
    let motionIndex = 0;
    const diagnosticEntries = Array.isArray(report.diagnostics)
        ? report.diagnostics
              .filter(record)
              .flatMap(({ line, message }) =>
                  typeof message === 'string'
                      ? [{ line: finite(line) && Number.isSafeInteger(line) && line > 0 ? line : undefined, message }]
                      : [],
              )
        : [];
    const diagnostics = Array.isArray(report.diagnostics)
        ? report.diagnostics
              .filter(record)
              .flatMap(({ line, message }) =>
                  typeof message === 'string'
                      ? [finite(line) ? t('Line {0}: {1}', String(line), message) : message]
                      : [],
              )
        : [];

    for (const motion of report.motions) {
        if (
            !record(motion) ||
            typeof motion.move !== 'number' ||
            ![0, 1, 2, 3].includes(motion.move) ||
            !point([motion.start_x, motion.start_y, motion.start_z]) ||
            !point([motion.end_x, motion.end_y, motion.end_z])
        ) {
            return invalidGeometry();
        }
        const scale = finite(motion.x_scale) ? motion.x_scale : 1;
        const start = [motion.start_x, motion.start_y, motion.start_z] as Point;
        const end = [motion.end_x, motion.end_y, motion.end_z] as Point;
        start[0] *= scale;
        end[0] *= scale;
        const isArc = motion.move === 2 || motion.move === 3;
        if (isArc !== Boolean(motion.arc)) return invalidGeometry();
        const machinePoints = isArc ? arcPoints(start, end, motion.arc, motion.orientation) : [start, end];
        const points = turning ? machinePoints.map(([x, y, z]) => [z, x, y]) : machinePoints;
        const added = (points.length - 1) * 2;
        if ((cutting.length + rapid.length) / 3 + added > maxVertices) {
            throw new Error(t('EGP returned a trajectory that is too large.'));
        }
        const vertices = motion.move === 0 ? rapid : cutting;
        for (let index = 1; index < points.length; index++) {
            vertices.push(...points[index - 1], ...points[index]);
        }
        motionIndex++;
        progress[motionIndex * 2] = rapid.length / 3;
        progress[motionIndex * 2 + 1] = cutting.length / 3;
    }
    return {
        cutting: new Float64Array(cutting).buffer,
        rapid: new Float64Array(rapid).buffer,
        progress: progress.buffer,
        diagnostics,
        diagnosticEntries,
        complete: report.ok !== false && report.complete !== false,
    };
}
