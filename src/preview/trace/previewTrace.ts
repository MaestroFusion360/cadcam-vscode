import { t } from '../../core/localization';
import { record } from '../../core/model';

type Point = [number, number, number];

// EGP v2.9.8 resolve_arc uses a 0.01 mm default radial tolerance.
const arcTolerance = 0.01;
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

function toolOrientation(value: unknown): number[] | undefined {
    let flat: number[] | undefined;
    if (Array.isArray(value) && value.length === 9 && value.every(finite)) flat = value as number[];
    else if (
        Array.isArray(value) &&
        value.length === 3 &&
        value.every((row) => Array.isArray(row) && row.length === 3 && row.every(finite))
    )
        flat = (value as number[][]).flat();
    if (!flat || flat.every((item) => item === 0)) return undefined;
    return flat;
}

// Older CLI versions only report x_scale. Require all motions to agree with the reported mode.
export function traceLanguage(report: unknown): 'fanuc_mill' | 'fanuc_turn' | undefined {
    if (!record(report) || !Array.isArray(report.motions)) return undefined;
    const mode = report.language;
    if (!report.motions.length) return mode === 'fanuc_mill' || mode === 'fanuc_turn' ? mode : undefined;
    if (mode !== 'fanuc_mill' && report.motions.every((motion) => record(motion) && motion.x_scale === 0.5))
        return 'fanuc_turn';
    if (mode !== 'fanuc_turn' && report.motions.every((motion) => record(motion) && motion.x_scale === 1))
        return 'fanuc_mill';
    return undefined;
}

function invalidGeometry(): never {
    throw new Error(t('EGP returned invalid trajectory geometry.'));
}

function arcPoints(start: Point, end: Point, arc: unknown, orientation: unknown): Point[] {
    if (
        !record(arc) ||
        !point(arc.center) ||
        !finite(arc.radius) ||
        arc.radius <= 0 ||
        !finite(arc.sweep) ||
        arc.sweep <= 0 ||
        !finite(arc.plane) ||
        !planeNormals.has(arc.plane) ||
        typeof arc.clockwise !== 'boolean' ||
        (arc.normal != null && !point(arc.normal))
    ) {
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
    const normalLength = Math.hypot(...normal);
    if (!finite(normalLength) || Math.abs(normalLength - 1) > 1e-9) return invalidGeometry();
    normal = [normal[0] / normalLength, normal[1] / normalLength, normal[2] / normalLength];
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
    const endOffset = subtract(end, center);
    const axialEnd = dot(endOffset, normal);
    const endRadial: Point = [
        endOffset[0] - normal[0] * axialEnd,
        endOffset[1] - normal[1] * axialEnd,
        endOffset[2] - normal[2] * axialEnd,
    ];
    const startRadius = Math.hypot(...radial);
    const endRadius = Math.hypot(...endRadial);
    if (
        !finite(startRadius) ||
        !finite(endRadius) ||
        startRadius <= 0 ||
        endRadius <= 0 ||
        Math.abs(startRadius - arc.radius) > arcTolerance ||
        Math.abs(endRadius - arc.radius) > arcTolerance
    ) {
        return invalidGeometry();
    }
    function radialAt(angle: number): Point {
        const a = Math.cos(angle);
        const b = direction * Math.sin(angle);
        return [radial[0] * a + tangent[0] * b, radial[1] * a + tangent[1] * b, radial[2] * a + tangent[2] * b];
    }
    // Both endpoints may differ from the declared radius by the native tolerance.
    // Check the swept endpoint too, rather than silently inserting a closing chord.
    const swept = radialAt(sweep);
    if (!point(swept) || Math.hypot(...subtract(swept, endRadial)) > 2 * arcTolerance) return invalidGeometry();
    // Bound the chord error of the sampled circle (separate from native endpoint
    // tolerance). Keep the angular cap for small circles and reject oversized arcs.
    const step = Math.min(Math.PI / 60, 4 * Math.asin(Math.sqrt(Math.min(1, arcTolerance / startRadius / 2))));
    const segments = Math.max(2, Math.ceil(sweep / step));
    if (!Number.isSafeInteger(segments) || segments > 16384) {
        throw new Error(t('EGP returned a trajectory that is too large.'));
    }
    const points = [start];
    for (let index = 1; index < segments; index++) {
        const ratio = index / segments;
        const axial = axialStart + travel * ratio;
        const r = radialAt(sweep * ratio);
        const sample: Point = [
            center[0] + r[0] + normal[0] * axial,
            center[1] + r[1] + normal[1] * axial,
            center[2] + r[2] + normal[2] * axial,
        ];
        if (!point(sample)) return invalidGeometry();
        points.push(sample);
    }
    points.push(end);
    return points;
}

// Each segment contributes two XYZ points. Fixed-size pages avoid growing boxed arrays.
class TraceVertices {
    private static readonly pageSize = 6 * 4096;
    private readonly pages: Float64Array[] = [];
    length = 0;
    append(start: Point, end: Point) {
        const offset = this.length % TraceVertices.pageSize;
        if (!offset) this.pages.push(new Float64Array(TraceVertices.pageSize));
        const page = this.pages[this.pages.length - 1];
        page.set(start, offset);
        page.set(end, offset + 3);
        this.length += 6;
    }
    finish() {
        const data = new Float64Array(this.length);
        for (const [index, page] of this.pages.entries()) {
            const offset = index * TraceVertices.pageSize;
            data.set(page.subarray(0, this.length - offset), offset);
        }
        this.pages.length = 0;
        return data.buffer;
    }
}

export function previewTrace(report: unknown, turning?: boolean) {
    if (!record(report) || !Array.isArray(report.motions)) {
        throw new Error(t('EGP did not return a motion trace.'));
    }
    const maxVertices = 4_000_000;
    const maxMotions = 1_000_000;
    if (report.motions.length > maxMotions) {
        throw new Error(t('EGP returned a trajectory that is too large.'));
    }
    const language = traceLanguage(report);
    if (report.motions.length && (!language || (turning !== undefined && turning !== (language === 'fanuc_turn')))) {
        return invalidGeometry();
    }
    const cutting = new TraceVertices();
    const rapid = new TraceVertices();
    const progress = new Uint32Array((report.motions.length + 1) * 2);
    const lines = new Uint32Array(report.motions.length);
    const toolIndices = new Uint32Array(report.motions.length);
    // Per-motion I, J, K and modal feed. Missing values are NaN.
    const motionValues = new Float64Array(report.motions.length * 4);
    const tools = [''];
    const toolIds = new Map<string, number>();
    let toolOrientations: Float32Array<ArrayBuffer> | undefined;
    let motionIndex = 0;
    const findings = [report.diagnostics, report.review].flatMap((items) => (Array.isArray(items) ? items : []));
    const diagnosticEntries = findings
        .filter(record)
        .flatMap(({ line, message }) =>
            typeof message === 'string'
                ? [{ line: finite(line) && Number.isSafeInteger(line) && line > 0 ? line : undefined, message }]
                : [],
        );
    const diagnostics = diagnosticEntries.map(({ line, message }) =>
        line ? t('Line {0}: {1}', String(line), message) : message,
    );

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
        const scale = language === 'fanuc_turn' ? 0.5 : 1;
        const start = [motion.start_x, motion.start_y, motion.start_z] as Point;
        const end = [motion.end_x, motion.end_y, motion.end_z] as Point;
        start[0] *= scale;
        end[0] *= scale;
        const isArc = motion.move === 2 || motion.move === 3;
        if (isArc !== Boolean(motion.arc)) return invalidGeometry();
        const machinePoints = isArc ? arcPoints(start, end, motion.arc, motion.orientation) : [start, end];
        const points = turning ? machinePoints.map(([x, y, z]): Point => [z, x, y]) : machinePoints;
        const added = (points.length - 1) * 2;
        if ((cutting.length + rapid.length) / 3 + added > maxVertices) {
            throw new Error(t('EGP returned a trajectory that is too large.'));
        }
        const vertices = motion.move === 0 ? rapid : cutting;
        for (let index = 1; index < points.length; index++) {
            vertices.append(points[index - 1], points[index]);
        }
        if (
            finite(motion.source_block) &&
            Number.isSafeInteger(motion.source_block) &&
            motion.source_block >= 0 &&
            motion.source_block < 0xffffffff
        ) {
            lines[motionIndex] = motion.source_block + 1;
        }
        if (typeof motion.tool === 'string' && motion.tool.length <= 128 && motion.tool.trim()) {
            let id = toolIds.get(motion.tool);
            if (id === undefined) {
                id = tools.length;
                toolIds.set(motion.tool, id);
                tools.push(motion.tool);
            }
            toolIndices[motionIndex] = id;
        }
        const orientation = toolOrientation(motion.tool_orientation);
        if (orientation) {
            toolOrientations ??= new Float32Array(report.motions.length * 9);
            toolOrientations.set(orientation, motionIndex * 9);
        }
        const { j } = motion;
        let { i, k } = motion;
        if (language === 'fanuc_turn' && record(motion.arc) && motion.arc.plane === 18 && point(motion.arc.center)) {
            // Match EGP main_window_plot._lathe_arc_offsets: the readout uses
            // diameter-scaled relative I; resolved arc geometry stays in physical radii.
            i = (motion.arc.center[0] - start[0]) / scale;
            k = motion.arc.center[2] - start[2];
        }
        const valueOffset = motionIndex * 4;
        motionValues[valueOffset] = isArc && finite(i) ? i : NaN;
        motionValues[valueOffset + 1] = isArc && finite(j) ? j : NaN;
        motionValues[valueOffset + 2] = isArc && finite(k) ? k : NaN;
        motionValues[valueOffset + 3] = finite(motion.feed) ? motion.feed : NaN;
        motionIndex++;
        progress[motionIndex * 2] = rapid.length / 3;
        progress[motionIndex * 2 + 1] = cutting.length / 3;
    }
    return {
        cutting: cutting.finish(),
        rapid: rapid.finish(),
        progress: progress.buffer,
        lines: lines.buffer,
        tools,
        toolIndices: toolIndices.buffer,
        ...(toolOrientations ? { toolOrientations: toolOrientations.buffer } : {}),
        motionValues: motionValues.buffer,
        turningAxes: turning === true,
        diagnostics,
        diagnosticEntries,
        complete: report.ok !== false && report.complete !== false,
    };
}
