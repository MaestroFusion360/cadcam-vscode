import { EllipseCurve, MathUtils } from 'three';

/** @typedef {[number, number, number]} Point3 */
/** @typedef {[number, number]} Point2 */

/**
 * @typedef {object} CamParameterFields
 * @property {string} [kind]
 * @property {string} [comment]
 * @property {number} [safe]
 * @property {number} [retract]
 * @property {number} [peck_depth]
 */

/**
 * @typedef {object} CamParameters
 * @property {number} [safe]
 * @property {number} [retract]
 * @property {number} [peck_depth]
 * @property {string} [kind]
 * @property {string} [comment]
 * @property {CamParameterFields} [common]
 * @property {CamParameterFields} [specific]
 */

/**
 * @typedef {object} CamMotion
 * @property {string} code
 * @property {number[]} end
 * @property {number} [plane]
 * @property {number[]} [center]
 */

/**
 * @typedef {object} CamToolpathCache
 * @property {CamMotion[]} [motions]
 */

/**
 * @typedef {object} CamResultCache
 * @property {CamToolpathCache} [toolpath]
 */

/**
 * @typedef {object} CamOperation
 * @property {string} [id]
 * @property {number} [sheet]
 * @property {boolean} [calculation_current]
 * @property {string} [machine]
 * @property {number[]} [origin]
 * @property {CamParameters} parameters
 * @property {CamResultCache} [result_cache]
 */

/**
 * @typedef {import('../../../types/protocol/preview.js').CamSetup} CamSetup
 */

/**
 * @typedef {object} CamProject
 * @property {CamSetup} [setup]
 * @property {CamOperation[]} [operations]
 * @property {import('../../../types/protocol/preview.js').CamTool[]} [tools]
 */

/** @type {Map<number, Point3>} */
const arcPlanes = new Map([
    [17, [0, 1, 2]],
    [18, [0, 2, 1]],
    [19, [1, 2, 0]],
]);
const drillingCycles = new Set(['G81', 'G82', 'G83', 'G84']);
const fullCircle = 2 * Math.PI;

/**
 * @param {unknown} value
 * @param {number} size
 * @returns {value is number[]}
 */
function coordinates(value, size) {
    return Array.isArray(value) && value.length === size && value.every(Number.isFinite);
}

/**
 * @param {number[]} start
 * @param {number[]} end
 * @param {CamMotion} motion
 * @param {(start: number[], end: number[]) => void} append
 */
function appendArc(start, end, { center, plane = 17, code }, append) {
    const axes = arcPlanes.get(plane);
    if (!coordinates(center, 2) || !axes) throw new Error('Invalid CAM arc');
    const [u, v, axial] = axes;
    const radius = Math.hypot(start[u] - center[0], start[v] - center[1]);
    if (!Number.isFinite(radius) || radius <= 0) throw new Error('Invalid CAM arc radius');
    const endRadius = Math.hypot(end[u] - center[0], end[v] - center[1]);
    if (!Number.isFinite(endRadius) || Math.abs(endRadius - radius) > Math.max(1e-6, radius * 1e-4)) {
        throw new Error('CAM arc start and end radii do not match');
    }
    const first = Math.atan2(start[v] - center[1], start[u] - center[0]);
    const last = Math.atan2(end[v] - center[1], end[u] - center[0]);
    // The native MiniCAD G18 plane has reversed handedness in XZ coordinates.
    const clockwise = (code === 'G2') !== (plane === 18);
    const direction = clockwise ? -1 : 1;
    const sweep = MathUtils.euclideanModulo((last - first) * direction, fullCircle) || fullCircle;
    const step = Math.min(Math.PI / 36, 4 * Math.asin(Math.sqrt(Math.min(1, 0.02 / (2 * radius)))));
    const count = Math.ceil(sweep / step);
    if (!Number.isFinite(count) || count > 8192) throw new Error('CAM arc exceeds preview accuracy resource limit');
    const curve = new EllipseCurve(center[0], center[1], radius, radius, first, first + sweep * direction, clockwise);
    let before = start;
    for (let index = 1; index < count; index++) {
        const ratio = index / count;
        const { x, y } = curve.getPoint(ratio);
        const point = [0, 0, 0];
        point[u] = x;
        point[v] = y;
        point[axial] = MathUtils.lerp(start[axial], end[axial], ratio);
        append(before, point);
        before = point;
    }
    append(before, end);
}

/**
 * @param {number[] | undefined} before
 * @param {CamMotion} motion
 * @param {CamParameters} parameters
 * @param {(start: number[], end: number[]) => void} rapid
 * @param {(start: number[], end: number[]) => void} feed
 * @returns {number[]}
 */
function appendDrilling(before, { end, code }, parameters, rapid, feed) {
    const [x, y, bottom] = end;
    const safeZ = before?.[2] ?? parameters.common?.safe ?? parameters.safe;
    const retractZ = parameters.specific?.retract ?? parameters.retract;
    if (safeZ === undefined || retractZ === undefined || !Number.isFinite(safeZ) || !Number.isFinite(retractZ)) {
        throw new Error('Invalid CAM drilling heights');
    }
    const safe = [x, y, safeZ];
    const retract = [x, y, retractZ];
    if (before) rapid(before, safe);
    rapid(safe, retract);
    if (code === 'G83') {
        const depth = parameters.specific?.peck_depth ?? parameters.peck_depth;
        if (depth === undefined) throw new Error('Invalid CAM peck count');
        const count = Math.ceil((retractZ - bottom) / depth);
        if (!(depth > 0) || !Number.isFinite(count) || count > 10000) throw new Error('Invalid CAM peck count');
        for (let index = 1; index <= count; index++) {
            const point = [x, y, Math.max(bottom, retractZ - index * depth)];
            feed(retract, point);
            rapid(point, retract);
        }
        rapid(retract, safe);
    } else {
        feed(retract, end);
        if (code === 'G84') {
            feed(end, retract);
            rapid(retract, safe);
        } else {
            rapid(end, safe);
        }
    }
    return safe;
}

// Convert MiniCAD's saved motion records to display segments. Coordinates and
// cycle geometry come from the project cache, never from machine program text.
/**
 * @param {CamProject} project
 * @returns {{ rapid: ArrayBuffer; cutting: ArrayBuffer; progress: ArrayBuffer; complete: boolean; diagnostics: string[]; operations: {id:string; name:string; kind:string; sheet:number; state:string; start:number; end:number; parameters:CamParameters}[] }}
 */
export function cncToolpath(project) {
    const operations = project?.operations;
    if (!Array.isArray(operations)) throw new Error('Invalid CAM operations');
    /** @type {number[]} */
    const rapid = [];
    /** @type {number[]} */
    const cutting = [];
    const progress = [0, 0];
    let complete = true;
    /** @type {string[]} */
    const diagnostics = [];
    /** @type {ReturnType<typeof cncToolpath>['operations']} */
    const operationRows = [];
    const recordMove = () => {
        const rapidCount = rapid.length / 3;
        const cuttingCount = cutting.length / 3;
        if (rapidCount !== progress.at(-2) || cuttingCount !== progress.at(-1)) {
            progress.push(rapidCount, cuttingCount);
        }
    };
    for (const [operationIndex, operation] of operations.entries()) {
        const start = progress.length / 2 - 1;
        const row = {
            id: String(operation?.id ?? operationIndex + 1),
            name:
                operation?.parameters?.comment ??
                operation?.parameters?.common?.comment ??
                `Operation ${operationIndex + 1}`,
            kind: operation?.parameters?.kind ?? operation?.parameters?.common?.kind ?? '',
            sheet: operation?.sheet ?? 0,
            state: 'current',
            start,
            end: start,
            parameters: operation?.parameters ?? {},
        };
        if ((operation.machine ?? project.setup?.machine) === 'turning' && !row.kind.startsWith('turn_'))
            row.kind = 'turn_' + row.kind;
        operationRows.push(row);
        const motions = operation?.result_cache?.toolpath?.motions;
        if (!Array.isArray(motions) || operation.calculation_current === false) {
            complete = false;
            row.state = operation?.calculation_current === false ? 'stale' : 'missing';
            continue;
        }
        const checkpoint = [rapid.length, cutting.length, progress.length];
        try {
            const turning = (operation.machine ?? project.setup?.machine) === 'turning';
            const origin = operation.origin ?? [0, 0];
            if (!coordinates(origin, 2)) throw new Error('Invalid CAM operation origin');
            // MiniCAD draws the turning section in the canvas XY plane as (Z, radius).
            /** @type {(point: number[]) => number[]} */
            const display = turning
                ? ([x, y, z]) => [z + origin[0], x + origin[1], y]
                : ([x, y, z]) => [x + origin[0], y + origin[1], z];
            /** @type {(segments: number[]) => (start: number[], end: number[]) => void} */
            const append = (segments) => (start, end) => {
                if (start.every((value, index) => value === end[index])) return;
                if ((cutting.length + rapid.length) / 3 >= 4_000_000) throw new Error('CAM preview vertex limit');
                segments.push(...display(start), ...display(end));
            };
            const moveRapid = append(rapid);
            const moveFeed = append(cutting);
            /** @type {number[] | undefined} */
            let before;
            for (const motion of motions) {
                if (
                    !coordinates(motion?.end, 3) ||
                    (!['G0', 'G1', 'G2', 'G3'].includes(motion.code) && !drillingCycles.has(motion.code))
                )
                    throw new Error('Invalid or unsupported CAM motion');
                if (drillingCycles.has(motion.code)) {
                    // A cached cycle is not a resolved machine trajectory.
                    complete = false;
                    before = appendDrilling(
                        before,
                        motion,
                        operation.parameters,
                        (start, end) => {
                            moveRapid(start, end);
                            recordMove();
                        },
                        (start, end) => {
                            moveFeed(start, end);
                            recordMove();
                        },
                    );
                    continue;
                }
                if (before) {
                    if (motion.code === 'G2' || motion.code === 'G3') appendArc(before, motion.end, motion, moveFeed);
                    else (motion.code === 'G0' ? moveRapid : moveFeed)(before, motion.end);
                }
                recordMove();
                before = motion.end;
            }
        } catch (error) {
            rapid.length = checkpoint[0];
            cutting.length = checkpoint[1];
            progress.length = checkpoint[2];
            complete = false;
            row.state = 'unsupported';
            diagnostics.push(
                `CAM operation ${operationIndex + 1}: ${error instanceof Error ? error.message : String(error)}`,
            );
        }
        row.end = progress.length / 2 - 1;
    }
    return {
        operations: operationRows,
        rapid: Float64Array.from(rapid).buffer,
        cutting: Float64Array.from(cutting).buffer,
        progress: Uint32Array.from(progress).buffer,
        complete,
        diagnostics,
    };
}
