// Tool silhouettes for the library preview.
//
// Ported unchanged from MiniCAD app/core/cam/milling_tool_geometry.py and
// app/core/cam/turning/tool_geometry.py (GPL-3.0-only,
// Copyright (C) 2025-2026 MaestroFusion360), which in turn adapt the EGP
// PyQt6 tool-library preview. Coordinates are millimetres relative to the
// programmed tool tip.
/* eslint-disable @typescript-eslint/no-explicit-any -- Native MiniCAD tool records are dynamic JSON. */

type Point = [number, number];
type AnySpec = Record<string, any>;

const EPS = 1e-9;

const INSERT_GEOMETRY: Record<'diamond_80' | 'diamond_35', Point> = {
    diamond_80: [80.0, 5.0],
    diamond_35: [35.0, 3.0],
};

const ORIENTATION_SCREEN_ANGLES: Record<number, number> = {
    1: -45.0,
    2: -135.0,
    3: 135.0,
    4: 45.0,
    5: 0.0,
    6: -90.0,
    7: 180.0,
    8: 90.0,
};

function number(value: unknown, fallback = 0): number {
    if (value === undefined || value === null || value === '') return fallback;
    const result = Number(value);
    return Number.isFinite(result) ? result : fallback;
}

function positive(spec: AnySpec | undefined, key: string, fallback = 0): number {
    const value = number(spec?.[key], fallback);
    return value > 0 ? value : fallback;
}

function tipOrientation(spec: AnySpec | undefined, fallback: number): number {
    const value = Number(spec?.tipOrientation ?? fallback);
    return Number.isInteger(value) && value >= 1 && value <= 9 ? value : fallback;
}

function defaultGrooveOrientation(application: string): number {
    return application === 'id' ? 2 : 3;
}

function allowedGrooveOrientations(application: string): number[] {
    if (application === 'od') return [3, 4];
    if (application === 'id') return [1, 2];
    if (application === 'face') return [2, 3];
    return [];
}

function normalizeGrooveOrientation(spec: AnySpec, application: string): number {
    const allowed = allowedGrooveOrientations(application);
    const fallback = defaultGrooveOrientation(application);
    const orientation = tipOrientation(spec, fallback);
    return allowed.includes(orientation) ? orientation : fallback;
}

function rotatePolygon(points: Point[], angleDegrees: number): Point[] {
    const angle = (angleDegrees * Math.PI) / 180;
    const cosine = Math.cos(angle);
    const sine = Math.sin(angle);
    return points.map(([x, z]) => [x * cosine - z * sine, x * sine + z * cosine]);
}

function alignTraceDirection(points: Point[], screenAngleDegrees: number): Point[] {
    const centerX = (Math.min(...points.map(([x]) => x)) + Math.max(...points.map(([x]) => x))) * 0.5;
    const centerZ = (Math.min(...points.map(([, z]) => z)) + Math.max(...points.map(([, z]) => z))) * 0.5;
    if (Math.hypot(centerX, centerZ) <= EPS) return points;
    const traceAngle = (screenAngleDegrees * Math.PI) / 180;
    const targetCenterX = -Math.sin(traceAngle);
    const targetCenterZ = -Math.cos(traceAngle);
    const currentAngle = Math.atan2(centerZ, centerX);
    const targetAngle = Math.atan2(targetCenterZ, targetCenterX);
    return rotatePolygon(points, ((targetAngle - currentAngle) * 180) / Math.PI);
}

function stockInsertPoints(length: number, insertAngle: number, edgeAngle: number, internal: boolean): Point[] {
    const radialSign = internal ? -1.0 : 1.0;
    const mainAngle = (edgeAngle * Math.PI) / 180;
    const otherAngle = ((edgeAngle + insertAngle) * Math.PI) / 180;
    const main: Point = [radialSign * length * Math.cos(mainAngle), length * Math.sin(mainAngle)];
    const other: Point = [radialSign * length * Math.cos(otherAngle), length * Math.sin(otherAngle)];
    return [[0.0, 0.0], main, [main[0] + other[0], main[1] + other[1]], other];
}

function filletParameters(
    beforeUnit: Point,
    afterUnit: Point,
    beforeLength: number,
    afterLength: number,
    radius: number,
): {
    cornerAngle: number;
    effectiveRadius: number;
    bisector: Point;
    bisectorLength: number;
    tangent: number;
} {
    const cornerAngle = Math.acos(
        Math.max(-1.0, Math.min(1.0, beforeUnit[0] * afterUnit[0] + beforeUnit[1] * afterUnit[1])),
    );
    let tangent = radius / Math.max(Math.tan(cornerAngle * 0.5), EPS);
    tangent = Math.min(tangent, beforeLength * 0.45, afterLength * 0.45);
    const effectiveRadius = tangent * Math.tan(cornerAngle * 0.5);
    const bisector: Point = [beforeUnit[0] + afterUnit[0], beforeUnit[1] + afterUnit[1]];
    const bisectorLength = Math.hypot(bisector[0], bisector[1]);
    return { cornerAngle, effectiveRadius, bisector, bisectorLength, tangent };
}

function roundedPolygon(points: Point[], radius: number, segments = 8): Point[] {
    if (radius <= EPS || points.length < 3) return points;
    let area = 0;
    for (let index = 0; index < points.length; index += 1) {
        const [x0, z0] = points[index];
        const [x1, z1] = points[(index + 1) % points.length];
        area += x0 * z1 - x1 * z0;
    }
    const direction = area > 0 ? 1 : -1;
    const rounded: Point[] = [];
    for (let index = 0; index < points.length; index += 1) {
        const point = points[index];
        const previous = points[(index - 1 + points.length) % points.length];
        const following = points[(index + 1) % points.length];
        const before: Point = [previous[0] - point[0], previous[1] - point[1]];
        const after: Point = [following[0] - point[0], following[1] - point[1]];
        const cross = before[0] * after[1] - before[1] * after[0];
        const beforeLength = Math.hypot(before[0], before[1]);
        const afterLength = Math.hypot(after[0], after[1]);
        if (cross * direction >= -EPS || beforeLength <= EPS || afterLength <= EPS) {
            rounded.push(point);
            continue;
        }
        const beforeUnit: Point = [before[0] / beforeLength, before[1] / beforeLength];
        const afterUnit: Point = [after[0] / afterLength, after[1] / afterLength];
        const { cornerAngle, effectiveRadius, bisector, bisectorLength, tangent } = filletParameters(
            beforeUnit,
            afterUnit,
            beforeLength,
            afterLength,
            radius,
        );
        if (bisectorLength <= EPS) {
            rounded.push(point);
            continue;
        }
        const centerDistance = effectiveRadius / Math.max(Math.sin(cornerAngle * 0.5), EPS);
        const center: Point = [
            point[0] + (bisector[0] / bisectorLength) * centerDistance,
            point[1] + (bisector[1] / bisectorLength) * centerDistance,
        ];
        const tangentBefore: Point = [point[0] + beforeUnit[0] * tangent, point[1] + beforeUnit[1] * tangent];
        const tangentAfter: Point = [point[0] + afterUnit[0] * tangent, point[1] + afterUnit[1] * tangent];
        const start = Math.atan2(tangentBefore[1] - center[1], tangentBefore[0] - center[0]);
        let end = Math.atan2(tangentAfter[1] - center[1], tangentAfter[0] - center[0]);
        if (direction > 0) {
            while (end <= start) end += 2 * Math.PI;
        } else {
            while (end >= start) end -= 2 * Math.PI;
        }
        let angles: number[] = [];
        for (let step = 0; step <= segments; step += 1) angles.push(start + ((end - start) * step) / segments);
        const low = Math.min(start, end);
        const high = Math.max(start, end);
        for (let quarterTurn = -8; quarterTurn <= 8; quarterTurn += 1) {
            const angle = quarterTurn * Math.PI * 0.5;
            if (low + EPS < angle && angle < high - EPS && angles.every((a) => Math.abs(angle - a) > EPS))
                angles.push(angle);
        }
        angles = [...new Set(angles)].sort((a, b) => a - b);
        if (end < start) angles.reverse();
        for (const angle of angles) {
            rounded.push([
                center[0] + effectiveRadius * Math.cos(angle),
                center[1] + effectiveRadius * Math.sin(angle),
            ]);
        }
    }
    return rounded;
}

function tipFilletCenter(points: Point[], radius: number): Point {
    const point = points[0];
    const previous = points[points.length - 1];
    const following = points[1];
    const before: Point = [previous[0] - point[0], previous[1] - point[1]];
    const after: Point = [following[0] - point[0], following[1] - point[1]];
    const beforeLength = Math.hypot(before[0], before[1]);
    const afterLength = Math.hypot(after[0], after[1]);
    const beforeUnit: Point = [before[0] / beforeLength, before[1] / beforeLength];
    const afterUnit: Point = [after[0] / afterLength, after[1] / afterLength];
    const { cornerAngle, effectiveRadius, bisector, bisectorLength } = filletParameters(
        beforeUnit,
        afterUnit,
        beforeLength,
        afterLength,
        radius,
    );
    const centerDistance = effectiveRadius / Math.max(Math.sin(cornerAngle * 0.5), EPS);
    return [
        point[0] + (bisector[0] / bisectorLength) * centerDistance,
        point[1] + (bisector[1] / bisectorLength) * centerDistance,
    ];
}

const MIRRORED_DIAMOND_35_ORIENTATIONS = new Set(['id:1', 'od:4']);
const DIAMOND_35_CARDINAL_ANGLES: Record<number, number> = { 6: 90.0, 7: 180.0, 8: 270.0 };

function canonicalInsertPolygon(spec: AnySpec, toolType: 'diamond_80' | 'diamond_35', internal: boolean): Point[] {
    const [insertAngle, edgeAngle] = INSERT_GEOMETRY[toolType];
    const nose = positive(spec, 'noseRadius');
    const defaultLength = toolType === 'diamond_35' ? 16.0 : 12.0;
    let length = positive(spec, 'insertLength', defaultLength);
    if (nose > EPS) {
        const minimumLength = nose / Math.max(Math.tan((insertAngle * 0.5 * Math.PI) / 180), EPS) / 0.45;
        length = Math.max(length, minimumLength);
    }
    const orientation = tipOrientation(spec, internal ? 2 : 3);
    const axial = toolType === 'diamond_35' && orientation in DIAMOND_35_CARDINAL_ANGLES;
    const points = stockInsertPoints(length, insertAngle, edgeAngle, internal);
    // Align the sharp diagonal before the virtual corner offset can skew the axis.
    const sharp = axial ? alignTraceDirection(points, 180.0) : points;
    if (nose <= EPS) return sharp;
    const rounded = roundedPolygon(sharp, nose);
    const noseCenter = tipFilletCenter(sharp, nose);
    const targetCenter = [axial ? 0 : internal ? -nose : nose, nose];
    const shiftX = targetCenter[0] - noseCenter[0];
    const shiftZ = targetCenter[1] - noseCenter[1];
    return rounded.map(([x, z]) => [x + shiftX, z + shiftZ]);
}

function orientInsertPolygon(
    canonical: Point[],
    toolType: string,
    application: string,
    orientation: number,
    expectedOrientation: number,
): Point[] {
    if (orientation === expectedOrientation) return canonical;
    if (orientation === 9) {
        const centerX = (Math.min(...canonical.map(([x]) => x)) + Math.max(...canonical.map(([x]) => x))) * 0.5;
        const centerZ = (Math.min(...canonical.map(([, z]) => z)) + Math.max(...canonical.map(([, z]) => z))) * 0.5;
        return canonical.map(([x, z]): Point => [x - centerX, z - centerZ]);
    }
    if (toolType === 'diamond_35') {
        if (MIRRORED_DIAMOND_35_ORIENTATIONS.has(`${application}:${orientation}`)) {
            return canonical.map(([x, z]): Point => [x, -z]).reverse();
        }
        if (orientation in DIAMOND_35_CARDINAL_ANGLES) {
            return rotatePolygon(canonical, 180.0 - DIAMOND_35_CARDINAL_ANGLES[orientation]);
        }
    }
    const rotation = ORIENTATION_SCREEN_ANGLES[orientation] - ORIENTATION_SCREEN_ANGLES[expectedOrientation];
    return rotatePolygon(canonical, rotation);
}

function insertPolygon(spec: AnySpec, toolType: string, application: string): Point[] {
    const internal = application === 'id';
    const expectedOrientation = internal ? 2 : 3;
    const orientation = tipOrientation(spec, expectedOrientation);
    const canonical = canonicalInsertPolygon(spec, toolType as 'diamond_80' | 'diamond_35', internal);
    return orientInsertPolygon(canonical, toolType, application, orientation, expectedOrientation);
}

function grooveSidePolygon(spec: AnySpec, application: string, scale: number): Point[] {
    const width = positive(spec, 'width');
    if (width <= EPS) return [];
    const length = positive(spec, 'insertLength', Math.max(scale, width * 2.0));
    const direction = application === 'id' ? -1.0 : 1.0;
    const orientation = normalizeGrooveOrientation(spec, application);
    const [z0, z1] = orientation === 2 || orientation === 3 ? [0.0, width] : [-width, 0.0];
    const sharp: Point[] = [
        [0.0, z0],
        [direction * length, z0],
        [direction * length, z1],
        [0.0, z1],
    ];
    return roundedPolygon(sharp, positive(spec, 'noseRadius'));
}

function grooveFacePolygon(spec: AnySpec, stockDiameter: number, scale: number): Point[] {
    const width = positive(spec, 'width', Math.max(1.0, stockDiameter * 0.03));
    const length = Math.max(scale * 1.5, width * 2.0);
    const orientation = normalizeGrooveOrientation(spec, 'face');
    const [x0, x1] = orientation === 2 ? [0.0, width] : [-width, 0.0];
    const sharp: Point[] = [
        [x0, 0.0],
        [x1, 0.0],
        [x1, length],
        [x0, length],
    ];
    return roundedPolygon(sharp, positive(spec, 'noseRadius'));
}

function egpGeometry(insert: AnySpec): AnySpec {
    const shape = insert.shape;
    const application = insert.application;
    const record: AnySpec = {
        type: shape,
        applications: [application],
        tipOrientation: insert.orientation,
        description: `${shape} ${String(application).toUpperCase()}`,
    };
    if (shape === 'groove') {
        record.width = insert.groove_width;
        record.noseRadius = insert.nose_radius;
        if (application === 'face') record.grooveCuttingPlane = 'face';
    } else if (shape === 'thread') {
        record.insertLength = insert.insert_length;
        record.threadAngle = 60.0;
        record.threadTipWidth = 0.8;
        record.threadCornerRadius = insert.nose_radius;
    } else {
        record.noseRadius = insert.nose_radius;
        record.insertLength = insert.insert_length;
    }
    return record;
}

function threadToolPolygon(insert: AnySpec): Point[] {
    const outline: Point[] = [
        [-5.988444250162592, 7.782667345353854],
        [-5.383444250162592, 7.782667345353854],
        [-4.475944250162592, 9.354503453222609],
        [-3.568444250162592, 7.782667345353854],
        [-1.514954479321786, 7.782667345353854],
        [9.85264040680213, 1.236832699836573],
        [9.470428539098464, 0.76785606056072],
        [10.37792853909846, -0.803980047308037],
        [8.562928539098461, -0.803980047308037],
        [7.805734941718353, -2.402771400863096],
        [-3.575322347252479, -8.973627890312962],
        [-3.905706518019108, -8.501790395373456],
        [-5.974691030248929, -8.501790395373456],
        [-5.039681468907276, -6.882306329567029],
        [-5.988444250162592, -5.527332654646147],
    ];
    const [x0, y0] = outline[2];
    const scale = number(insert.insert_length, 12) / 12;
    const sign = insert.application === 'id' ? -1 : 1;
    return outline.map(([x, y]): Point => [sign * (y0 - y) * scale, (x - x0) * scale]);
}

/**
 * Return the EGP footprint relative to the programmed tool tip as [radius, z]
 * millimetres.
 */
export function turningToolPolygon(insert: AnySpec | undefined, stockDiameter = 50.0): Point[] {
    if (!insert) return [];
    const shape = String(insert.shape);
    if (shape === 'drill') {
        const r = number(insert.drill_diameter) / 2;
        const tip = r / Math.tan((59 * Math.PI) / 180);
        const length = number(insert.insert_length);
        return [
            [0.0, 0.0],
            [r, tip],
            [r, length],
            [-r, length],
            [-r, tip],
        ];
    }
    if (shape === 'thread') return threadToolPolygon(insert);
    if (shape === 'diamond_80' || shape === 'diamond_35') {
        return insertPolygon(egpGeometry(insert), shape, insert.application);
    }
    const scale = Math.max(3.0, Math.min(12.0, stockDiameter * 0.08));
    const spec = egpGeometry(insert);
    if (insert.application === 'face') return grooveFacePolygon(spec, stockDiameter, scale);
    return grooveSidePolygon(spec, insert.application, scale);
}

function ballToolProfile(length: number, radius: number): Point[] {
    const profile: Point[] = [];
    for (let step = 0; step <= 12; step += 1) {
        const z = (Math.min(length, radius) * step) / 12.0;
        profile.push([z, Math.sqrt(Math.max(0.0, radius ** 2 - (z - radius) ** 2))]);
    }
    if (length > radius) profile.push([length, radius]);
    return profile;
}

function taperBallToolProfile(geometry: AnySpec, length: number, radius: number): Point[] {
    const angle = (number(geometry.taperAngle, 6) * Math.PI) / 180;
    const tangentAngle = Math.PI * 0.5 - angle;
    const sphereEndZ = radius * (1.0 - Math.cos(tangentAngle));
    const sphereEnd = Math.min(length, sphereEndZ);
    const profile: Point[] = [];
    for (let step = 0; step <= 16; step += 1) {
        const z = (sphereEnd * step) / 16;
        profile.push([z, Math.sqrt(Math.max(0.0, radius * radius - (z - radius) ** 2))]);
    }
    if (length > sphereEndZ) {
        const coneRadius = radius * Math.sin(tangentAngle);
        const coneHeight = length - sphereEndZ;
        for (let step = 1; step <= 12; step += 1) {
            profile.push([
                sphereEndZ + (coneHeight * step) / 12.0,
                coneRadius + ((coneHeight * step) / 12.0) * Math.tan(angle),
            ]);
        }
    }
    return profile;
}

function bullToolProfile(length: number, radius: number, cornerRadius: number): Point[] {
    const baseRadius = radius - cornerRadius;
    const profile: Point[] = [];
    for (let step = 0; step <= 12; step += 1) {
        const z = (Math.min(length, cornerRadius) * step) / 12.0;
        profile.push([z, baseRadius + Math.sqrt(Math.max(0.0, cornerRadius ** 2 - (cornerRadius - z) ** 2))]);
    }
    if (length > cornerRadius) profile.push([length, radius]);
    return profile;
}

function axialToolProfile(geometry: AnySpec, toolType: string, length: number, radius: number): Point[] {
    if (toolType === 'drill') {
        const halfAngle = (number(geometry.tipAngle, 118) * 0.5 * Math.PI) / 180;
        const coneHeight = Math.min(length, radius / Math.max(Math.tan(halfAngle), 1.0e-9));
        return [
            [0.0, 0.0],
            [coneHeight, radius],
            [length, radius],
        ];
    }
    if (toolType === 'tap') {
        return [
            [0.0, radius],
            [length, radius],
        ];
    }
    const tipRadius = number(geometry.tipDiameter) * 0.5;
    const halfAngle = (number(geometry.chamferAngle, 90) * 0.5 * Math.PI) / 180;
    let coneHeight = (radius - tipRadius) / Math.max(Math.tan(halfAngle), 1.0e-9);
    coneHeight = Math.min(Math.max(coneHeight, 0.0), length);
    return [
        [0.0, tipRadius],
        [coneHeight, radius],
        [length, radius],
    ];
}

function steppedToolProfile(
    geometry: AnySpec,
    toolType: string,
    length: number,
    diameter: number,
    radius: number,
): Point[] {
    const cuttingHeight = number(geometry.cuttingHeight, length);
    const shankRadius = number(geometry.shankDiameter, diameter) * 0.5;
    if (toolType === 'face_mill') {
        const edge = Math.min(Math.max(diameter * 0.04, 0.25), radius * 0.25, cuttingHeight);
        const faceRadius = Math.max(0.0, radius - edge);
        return [
            [0.0, faceRadius],
            [edge, radius],
            [cuttingHeight, radius],
            [cuttingHeight, shankRadius],
            [length, shankRadius],
        ];
    }
    return [
        [0.0, radius],
        [cuttingHeight, radius],
        [cuttingHeight, shankRadius],
        [length, shankRadius],
    ];
}

function cuttingToolProfile(geometry: AnySpec): Point[] {
    const toolType = String(geometry.type);
    const diameter = number(geometry.diameter);
    const length = number(geometry.length);
    const cornerRadius = number(geometry.cornerRadius);
    const radius = diameter * 0.5;
    if (toolType === 'thread_mill') {
        const root = number(geometry.threadRootDiameter, diameter * 0.8) / 2;
        const flank = (radius - root) * Math.tan((number(geometry.threadAngle, 60) * 0.5 * Math.PI) / 180);
        const crest = number(geometry.threadTipWidth, 0.1);
        return [
            [0, root],
            [flank, radius],
            [flank + crest, radius],
            [2 * flank + crest, root],
            [length, root],
        ];
    }
    if (toolType === 'drill' || toolType === 'tap' || toolType === 'chamfer_mill') {
        return axialToolProfile(geometry, toolType, length, radius);
    }
    if (toolType === 'face_mill' || toolType === 'slot_mill') {
        return steppedToolProfile(geometry, toolType, length, diameter, radius);
    }
    if (toolType === 'mill_ball') return ballToolProfile(length, radius);
    if (toolType === 'taper_ball_mill') return taperBallToolProfile(geometry, length, radius);
    if (toolType === 'mill_bull' && cornerRadius > 0.0) return bullToolProfile(length, radius, cornerRadius);
    return [
        [0.0, radius],
        [length, radius],
    ];
}

/**
 * Return [z, radius] samples in millimetres relative to the programmed tip.
 * Matches MiniCAD CamTool + milling_tool_profile() exactly.
 */
export function millingToolProfile(tool: AnySpec | undefined): Point[] {
    const type = String(tool?.type ?? 'mill_flat');
    const diameter = number(tool?.diameter, 10);
    const fluteLength = number(tool?.flute_length, 30);
    const bodyLength = number(tool?.body_length, 0);
    const shankDefault = type === 'face_mill' || type === 'slot_mill' ? diameter * 0.6 : diameter;
    const defaultShank =
        tool?.shank_diameter === undefined || tool?.shank_diameter === null || tool?.shank_diameter === ''
            ? shankDefault
            : number(tool.shank_diameter, shankDefault);
    const cornerRadius =
        type === 'mill_ball' ? number(tool?.corner_radius) || diameter / 2 : number(tool?.corner_radius, 0);
    const geometry = {
        type,
        diameter,
        shankDiameter: defaultShank,
        cornerRadius: type === 'mill_ball' || type === 'mill_bull' ? cornerRadius : 0,
        length: fluteLength,
        cuttingHeight: fluteLength,
        tipDiameter: number(tool?.tip_diameter, 0),
        chamferAngle: number(tool?.tool_angle, 90),
        tipAngle: number(tool?.tip_angle, 118),
        taperAngle: number(tool?.taper_angle, 6),
        threadRootDiameter: number(tool?.thread_root_diameter, diameter * 0.8),
        threadAngle: number(tool?.thread_angle, 60),
        threadTipWidth: number(tool?.thread_tip_width, 0.1),
    };
    const profile = cuttingToolProfile(geometry);
    if (bodyLength > 0) {
        const shank = defaultShank / 2;
        profile.push([fluteLength, shank], [number(tool?.length, fluteLength + bodyLength), shank]);
    }
    return profile;
}
