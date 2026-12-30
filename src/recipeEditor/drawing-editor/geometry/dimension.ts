import { required } from '../document/required.js';
import { L } from '../i18n.js';
import { Geometry as G } from './geometry.js';
import { annotationData } from '../document/annotation-data.js';
import { encodeMText } from './text.js';
import { inscriptionWidth } from './text-metrics.js';

import type { Point2 } from '../../types.js';
import type { DimensionShape, DimensionStyle } from '../types.js';

// MiniCAD app/ui/settings/annotation_defaults.py and app/ui/operations/dimensions.py.
export const dimensionDefaults = {
    height: 5,
    arrowSize: 2.5,
    arrowWidth: 2.5 / 3,
    decimals: 2,
    trimZeros: true,
};

/**
 * Resolve style values without changing the measured geometry. Missing or
 * malformed optional values fall back to the classic height-relative offsets.
 *
 * @param {Partial<import("../types.js").DimensionStyle>} [entity]
 */
export function dimensionStyleValues(entity: Partial<import('../types.js').DimensionStyle> = {}) {
    const height = Number(entity.height) > 0 ? Number(entity.height) : dimensionDefaults.height;
    const arrowSize = Number(entity.arrowSize) > 0 ? Number(entity.arrowSize) : dimensionDefaults.arrowSize;
    const arrowWidth = Number(entity.arrowWidth) > 0 ? Number(entity.arrowWidth) : arrowSize / 3;
    /** @param {number | undefined} value @param {number} fallback */
    const offset = (value: number | undefined, fallback: number) =>
        value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
    const decimals =
        entity.decimals !== undefined &&
        Number.isInteger(entity.decimals) &&
        entity.decimals >= 0 &&
        entity.decimals <= 8
            ? entity.decimals
            : dimensionDefaults.decimals;
    return {
        height,
        arrowSize,
        arrowWidth,
        extensionOffset: offset(entity.extensionOffset, height * 0.25),
        extensionOvershoot: offset(entity.extensionOvershoot, height * 0.5),
        textGap: offset(entity.textGap, height * 0.25),
        decimals,
        trimZeros: entity.trimZeros !== false,
    };
}

/**
 * @param {string} format
 * @param {number} [upper]
 * @param {number} [lower]
 * @returns {import("../types.js").DimensionTolerance}
 */
export function dimensionTolerance(
    format: string,
    upper?: number,
    lower?: number,
): import('../types.js').DimensionTolerance {
    if (format === 'none') return { format, upper: 0, lower: 0 };
    if (format === 'symmetric' && upper !== undefined) lower = -upper;
    if (
        upper === undefined ||
        lower === undefined ||
        !['symmetric', 'deviations', 'limits'].includes(format) ||
        !Number.isFinite(upper) ||
        !Number.isFinite(lower) ||
        upper < lower ||
        (format === 'symmetric' && upper < 0)
    )
        throw Error(L('Enter valid limits with the upper deviation greater than or equal to the lower deviation'));
    return { format, upper: upper || 0, lower: lower || 0 };
}

/**
 * @param {import("../types.js").DxfTag[]} tags
 * @param {(code: number) => string | undefined} value
 * @returns {Extract<import("../types.js").Shape, {kind: "dimension"}> | undefined}
 */
export function linearDimensionFromDxf(
    tags: import('../types.js').DxfTag[],
    value: (code: number) => string | undefined,
): Extract<import('../types.js').Shape, { kind: 'dimension' }> | undefined {
    const flag = Number(value(70)) & 127;
    const rotation = G.mod(Number(value(50) ?? 0), 180);
    const radial = flag === 35 || flag === 36;
    const angular = flag === 37;
    if ((!radial && !angular && flag !== 32 && flag !== 33) || (flag === 32 && rotation !== 0 && rotation !== 90))
        return;
    const data = annotationData(tags);
    const native = data?.kind === 'dimension' ? data.parameters : undefined;
    if (!native && value(3)?.trim().toUpperCase() !== 'STANDARD') return;
    const override = tags.findIndex(([code, text]) => code === 1000 && text.trim() === 'DSTYLE');
    if (override < 0) return;
    /** @type {Map<number, number>} */
    const options: Map<number, number> = new Map();
    for (let i = override + 2; i < tags.length && required(tags[i])[0] === 1070; i += 2) {
        options.set(Number(required(tags[i])[1]), Number(required(tags[i + 1])[1]));
    }
    if (!native && [...options.keys()].some((code) => ![140, 41, 42, 44, 147, 271, 78].includes(code))) return;
    const height = options.get(140);
    const arrowSize = options.get(41);
    const decimals = options.get(271);
    if (
        height === undefined ||
        arrowSize === undefined ||
        decimals === undefined ||
        !(height > 0) ||
        !(arrowSize > 0) ||
        !(decimals >= 0 && decimals <= 8 && Number.isInteger(decimals))
    )
        return;
    const dimzin = options.get(78);
    if (dimzin !== undefined && (!Number.isInteger(dimzin) || dimzin < 0)) return;
    /** @param {number} code @param {number} fallback */
    const option = (code: number, fallback: number) => {
        const raw = options.get(code);
        if (raw === undefined) return fallback;
        if (!Number.isFinite(raw) || raw < 0) throw Error(L('Invalid dimension style'));
        return raw;
    };
    /** @param {string} key @param {number} fallback */
    const nativeValue = (key: string, fallback: number) => {
        const source = native?.[key];
        if (source === undefined || source === null || source === '') return fallback;
        const raw = Number(source);
        return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
    };
    const extensionOffset = native
        ? nativeValue('extension_offset', option(42, height * 0.25))
        : option(42, height * 0.25);
    const extensionOvershoot = native
        ? nativeValue('extension_overshoot', option(44, height * 0.5))
        : option(44, height * 0.5);
    const textGap = native ? nativeValue('text_gap', option(147, height * 0.25)) : option(147, height * 0.25);
    const trimZeros =
        native && typeof native.trim_zeros === 'boolean'
            ? native.trim_zeros
            : dimzin === undefined
              ? true
              : Boolean(dimzin & 8);
    /**
     * @param {number} code
     * @returns {import("../../types.js").Point2}
     */
    const point = (code: number): import('../../types.js').Point2 => [Number(value(code)), Number(value(code + 10))];
    const b = point(radial ? 15 : 14);
    const a = flag === 35 ? G.mul(G.add(point(10), b), 0.5) : point(radial ? 10 : 13);
    // Older webview exports put a point in MiniCAD's arrow placement field.
    const location = native?.radial_location ?? native?.placement;
    /** @type {import('../../types.js').Point2} */
    const p: import('../../types.js').Point2 =
        radial && Array.isArray(location) && location.length === 2
            ? [Number(location[0]), Number(location[1])]
            : point(radial ? 11 : 10);
    const center = angular ? point(15) : undefined;
    if (
        center &&
        (!center.every(Number.isFinite) ||
            G.dist(center, p) <= G.TOL ||
            G.dist(center, a) <= G.TOL ||
            G.dist(center, b) <= G.TOL)
    )
        return;
    if (radial && G.dist(a, p) <= G.TOL) return;
    if (![...a, ...b, ...p].every(Number.isFinite) || G.dist(a, b) <= G.TOL) return;
    const label = native ? native.override : value(1);
    const textPosition = point(11);
    const nativeAngle = Number(value(53) ?? rotation);
    const movedText = native?.move_text === true || Boolean(Number(value(70)) & 128);
    return {
        kind: 'dimension',
        a,
        b,
        p,
        height,
        arrowSize,
        arrowWidth: Number(native?.arrow_width) || arrowSize / 3,
        extensionOffset,
        extensionOvershoot,
        textGap,
        decimals,
        trimZeros,
        ...(center
            ? { center, dim: 'angular' as const }
            : {
                  dim:
                      flag === 35
                          ? 'diameter'
                          : flag === 36
                            ? 'radius'
                            : flag === 33
                              ? 'aligned'
                              : rotation === 90
                                ? 'vertical'
                                : 'horizontal',
              }),
        ...(label && label !== '<>' ? { override: label } : {}),
        ...(native
            ? {
                  annotation: {
                      ...native,
                      placement: typeof native.placement === 'string' ? native.placement : 'auto',
                      ...(angular && native.unit === undefined ? { unit: '\u00b0' } : {}),
                  },
                  tolerance: dimensionTolerance(
                      native.format ?? 'none',
                      Number(native.upper ?? 0),
                      Number(native.lower ?? 0),
                  ),
                  ...(textPosition.every(Number.isFinite) &&
                  (movedText || (!radial && !angular && native.layout_version !== 2))
                      ? { textPosition, textAngle: G.radians(nativeAngle) }
                      : {}),
              }
            : {}),
    };
}

const dxfSymbols = new Map([
    ['%%c', '\u2300'],
    ['%%d', '\u00b0'],
    ['%%p', '\u00b1'],
]);
/** @param {unknown} value */
const symbols = (value: unknown) =>
    String(value ?? '').replace(/%%[cdp]/gi, (code) => dxfSymbols.get(code.toLowerCase()) ?? code);
/** @param {number} value @param {number} decimals */
const numberText = (value: number, decimals: number, trimZeros = true) => {
    const text = value.toFixed(decimals);
    return trimZeros ? Number(text).toString() : text;
};

/** @param {Partial<DimensionStyle>} entity @param {number} measured */
export function dimensionLabel(entity: Partial<DimensionStyle>, measured: number) {
    const source = entity.annotation ?? {};
    const nominal =
        source.numeric_override && Number.isFinite(Number(entity.override)) && entity.override
            ? Number(entity.override)
            : source.automatic === false && Number(source.nominal) > 0
              ? Number(source.nominal)
              : measured * (Number(source.dimlfac) || 1);
    const { decimals, trimZeros } = dimensionStyleValues(entity);
    const symbol = symbols(source.symbol);
    const fit = source.show_fit !== false && source.fit ? ' ' + source.fit : '';
    let body =
        symbol +
        symbols(
            (!source.numeric_override && entity.override?.replaceAll('<>', numberText(nominal, decimals, trimZeros))) ||
                numberText(nominal, decimals, trimZeros),
        ) +
        fit;
    const { format, upper, lower } = entity.tolerance ?? dimensionTolerance('none');
    const precision = Math.max(decimals, Number(source.tolerance_decimals) || 4);
    const scale = Number(source.tolerance_scale) || 0.7;
    let top = '',
        bottom = '';
    if (format === 'symmetric' && upper) body += ' \u00b1' + numberText(upper, precision, trimZeros);
    if (format === 'deviations') {
        /** @param {number} value */
        const signed = (value: number) =>
            Number(value.toFixed(precision)) ? (value > 0 ? '+' : '') + numberText(value, precision, trimZeros) : '';
        top = signed(upper);
        bottom = signed(lower);
    }
    if (format === 'limits') {
        top = symbol + numberText(nominal + upper, decimals, trimZeros);
        bottom = symbol + numberText(nominal + lower, decimals, trimZeros);
        body = '';
    }
    const wrap = source.parentheses && !(body.startsWith('(') && body.endsWith(')'));
    const before = (wrap ? '(' : '') + symbols(source.before ?? source.prefix);
    const after = [
        format === 'limits' ? fit.trim() : '',
        body.endsWith('\u00b0') && source.unit === '\u00b0' ? '' : symbols(source.unit),
        symbols(source.after ?? source.suffix_text ?? (source.unit ? '' : source.suffix)),
    ]
        .filter(Boolean)
        .join(' ');
    const end = (after && !/^[\u00b0\u2032\u2033]/.test(after) ? ' ' : '') + after + (wrap ? ')' : '');
    const below = symbols(source.below).replace(/\\P/g, '\n');
    const stack = top || bottom ? { top, bottom, scale, end } : undefined;
    const text = before + body + (stack ? '' : end);
    const raw =
        '\\A1;' +
        encodeMText(before + body) +
        (stack ? '{\\H' + scale + 'x;\\S' + encodeMText(top || ' ') + '^ ' + encodeMText(bottom || ' ') + ';}' : '') +
        encodeMText(end);
    return {
        text: text + (below ? '\n' + below : ''),
        stack,
        rawText: (source.underline ? '\\L' + raw + '\\l' : raw) + (below ? '\\P' + encodeMText(below) : ''),
    };
}

/** @param {number} rotation */
function readableAngle(rotation: number) {
    return rotation > Math.PI / 2 ? rotation - Math.PI : rotation <= -Math.PI / 2 ? rotation + Math.PI : rotation;
}

/** @param {DimensionShape} entity */
function curvedParts(entity: DimensionShape) {
    const { add, sub, mul, dist, unit } = G;
    const { a, b, p, dim } = entity;
    const { height, arrowSize, arrowWidth, extensionOffset, extensionOvershoot, textGap } =
        dimensionStyleValues(entity);
    /** @param {Point2} tip @param {Point2} direction */
    function arrow(tip: Point2, direction: Point2) {
        const base = add(tip, mul(direction, arrowSize));
        const half = mul([-direction[1], direction[0]], arrowWidth / 2);
        return [tip, add(base, half), sub(base, half)];
    }
    const lines = [],
        arrows = [];
    let position, measured, arc;
    if (dim === 'angular') {
        const center = entity.center;
        const radius = dist(center, p);
        const first = unit(sub(a, center)),
            second = unit(sub(b, center));
        const sweep = G.mod(Math.atan2(G.cross(first, second), G.dot(first, second)), G.TAU);
        measured = G.degrees(sweep);
        const start = Math.atan2(first[1], first[0]);
        position = p;
        arc = { center, radius, start, sweep };
        /** @type {[Point2, Point2, number][]} */
        const rays: [Point2, Point2, number][] = [
            [a, first, 1],
            [b, second, -1],
        ];
        for (const [point, ray, sign] of rays) {
            const tip = add(center, mul(ray, radius));
            const side = radius >= dist(point, center) ? 1 : -1;
            const line = [add(point, mul(ray, side * extensionOffset)), add(tip, mul(ray, side * extensionOvershoot))];
            if (dist(required(line[0]), required(line[1])) > G.TOL) lines.push(line);
            arrows.push(arrow(tip, mul([-ray[1], ray[0]], sign)));
        }
    } else {
        const diameter = dim === 'diameter';
        const direction = unit(sub(b, a));
        const outside = dist(p, a) > dist(b, a);
        measured = dist(a, b) * (diameter ? 2 : 1);
        position = diameter ? sub(a, sub(b, a)) : a;
        lines.push([position, b]);
        arrows.push(arrow(b, mul(direction, outside && !diameter ? 1 : -1)));
        if (diameter) arrows.push(arrow(position, direction));
    }
    const label = dimensionLabel(entity, measured);
    const direction = arc ? unit(sub(p, arc.center)) : unit(sub(b, a));
    const axis = arc ? ([-direction[1], direction[0]] as Point2) : direction;
    const angle = readableAngle(Math.atan2(axis[1], axis[0]));
    const normal = [-Math.sin(angle), Math.cos(angle)];
    const anchor = arc ? p : add(a, mul(direction, G.dot(sub(p, a), direction)));
    const midpoint = entity.textPosition ?? add(anchor, mul(normal, textGap));
    return {
        position,
        midpoint,
        measured,
        rotation: 0,
        lines,
        arrows,
        arc,
        text: {
            kind: 'text' as const,
            gostFont: entity.annotation?.gostFont,
            p: midpoint,
            ...label,
            height,
            angle,
            align: 'center',
            ...(entity.textPosition ? { attachment: 5 } : label.text.includes('\n') ? {} : { attachment: 8 }),
        },
    };
}

/** @param {DimensionShape} entity */
function baseParts(entity: DimensionShape) {
    if (['radius', 'diameter', 'angular'].includes(entity.dim)) return curvedParts(entity);
    const { add, sub, mul, dot } = G;
    const { a, b, p, dim } = entity;
    const { height, arrowSize, arrowWidth, extensionOffset, extensionOvershoot, textGap } =
        dimensionStyleValues(entity);
    /** @type {import('../../types.js').Point2} */
    const axis: import('../../types.js').Point2 =
        dim === 'horizontal' ? [1, 0] : dim === 'vertical' ? [0, 1] : G.unit(sub(b, a));
    const normal = [-axis[1], axis[0]];
    const d = dot(sub(p, a), normal);
    const a1 = add(a, mul(normal, d));
    const bOffset = d - dot(sub(b, a), normal);
    const b1 = add(b, mul(normal, bOffset));
    const measured = dot(sub(b1, a1), axis);
    const direction = mul(axis, Math.sign(measured) || 1);
    /** @param {Point2} start @param {Point2} end @param {number} offset */
    const extension = (start: Point2, end: Point2, offset: number) => {
        const side = Math.sign(offset) || 1;
        return [add(start, mul(normal, side * extensionOffset)), add(end, mul(normal, side * extensionOvershoot))];
    };
    /** @param {Point2} tip @param {number} sign */
    const arrow = (tip: Point2, sign: number) => {
        const base = add(tip, mul(direction, sign * arrowSize));
        const halfWidth = mul(normal, arrowWidth / 2);
        return [tip, add(base, halfWidth), sub(base, halfWidth)];
    };
    const rotation = Math.atan2(axis[1], axis[0]);
    const textAngle = readableAngle(rotation);
    const textSide = rotation !== textAngle ? -1 : 1;
    return {
        rotation,
        position: a1,
        midpoint: mul(add(a1, b1), 0.5),
        measured: Math.abs(measured),
        lines: [extension(a, a1, d), extension(b, b1, bOffset), [a1, b1]],
        arrows: [arrow(a1, 1), arrow(b1, -1)],
        text: {
            kind: 'text' as const,
            gostFont: entity.annotation?.gostFont,
            p: entity.textPosition ?? add(mul(add(a1, b1), 0.5), mul(normal, textGap * textSide)),
            ...dimensionLabel(entity, Math.abs(measured)),
            height,
            angle: entity.textAngle ?? textAngle,
            align: 'center',
            ...(entity.textPosition ? { attachment: 5 } : {}),
        },
    };
}

type DimensionParts = ReturnType<typeof baseParts> & { shelfElbow?: Point2 };

/** Apply presentation once for the canvas, hit testing and the DXF graphics block.
 * @param {DimensionShape} entity
 * @returns {DimensionParts}
 */
export function dimensionParts(entity: DimensionShape): DimensionParts {
    const parts = baseParts(entity) as DimensionParts;
    const options = entity.annotation;
    const { height, textGap, arrowSize } = dimensionStyleValues(entity);
    const { add, sub, mul, dist, unit } = G;
    const shelfDirection = options?.shelf_direction;
    const radial = entity.dim === 'diameter' || entity.dim === 'radius';
    const angular = entity.dim === 'angular';
    if (options?.dimension_lines === false) {
        if (radial) parts.lines.length = 0;
        else if (!angular) parts.lines.pop();
        if ('arc' in parts) parts.arc = undefined;
        parts.arrows.length = 0;
    }
    if (!radial && options?.extension_lines === false) parts.lines.splice(0, 2);
    const width = inscriptionWidth(parts.text) + 2 * textGap;
    const available = angular && 'arc' in parts && parts.arc ? parts.arc.radius * parts.arc.sweep : parts.measured;
    const requiredSpan = radial ? Math.hypot(width + 2 * arrowSize, 2 * (height + textGap)) : width + 2 * arrowSize;
    const outside = options?.placement === 'outside' || (options?.placement !== 'inside' && available < requiredSpan);
    for (const arrow of parts.arrows) {
        const tip = required(arrow[0]),
            left = required(arrow[1]),
            right = required(arrow[2]);
        const tail = sub(mul(add(left, right), 0.5), tip);
        const invert = radial ? outside !== G.dot(tail, sub(tip, entity.a)) > 0 : outside;
        if (invert) {
            arrow[1] = sub(mul(tip, 2), left);
            arrow[2] = sub(mul(tip, 2), right);
        }
        if (outside && !shelfDirection && angular) parts.lines.push([tip, add(tip, mul(tail, invert ? -1.5 : 1.5))]);
    }
    if (!shelfDirection && options?.dimension_lines !== false) {
        const axis = [Math.cos(parts.text.angle), Math.sin(parts.text.angle)] as Point2;
        if (!angular) {
            const lineIndex = radial ? 0 : options?.extension_lines === false ? 0 : 2;
            const line = parts.lines[lineIndex];
            if (line) {
                const origin = required(line[0]);
                const last = required(line[1]);
                if (
                    radial &&
                    outside &&
                    !entity.textPosition &&
                    G.dist(entity.p, entity.a) < G.dist(entity.b, entity.a)
                ) {
                    const direction = unit(sub(entity.b, entity.a));
                    const normal = [-axis[1], axis[0]];
                    parts.text.p = add(add(entity.b, mul(direction, width / 2 + arrowSize)), mul(normal, textGap));
                }
                if (!radial && outside && !entity.textPosition) {
                    const direction = unit(sub(last, origin));
                    parts.text.p = add(
                        parts.text.p,
                        sub(add(last, mul(direction, width / 2 + arrowSize)), parts.midpoint),
                    );
                }
                const offset = G.dot(sub(parts.text.p, origin), axis);
                const end = G.dot(sub(last, origin), axis);
                const arrowEnds = outside
                    ? parts.arrows.flatMap((arrow) => {
                          const tip = required(arrow[0]);
                          const tail = mul(add(required(arrow[1]), required(arrow[2])), 0.5);
                          return [G.dot(sub(add(tip, mul(sub(tail, tip), 1.5)), origin), axis)];
                      })
                    : [];
                line[0] = add(origin, mul(axis, Math.min(0, end, offset - width / 2, ...arrowEnds)));
                line[1] = add(origin, mul(axis, Math.max(0, end, offset + width / 2, ...arrowEnds)));
            }
        } else if ('arc' in parts && parts.arc) {
            const arc = parts.arc;
            if (outside) {
                const endAngle = arc.start + arc.sweep;
                const end = add(arc.center, [arc.radius * Math.cos(endAngle), arc.radius * Math.sin(endAngle)]);
                const tangent = [-Math.sin(endAngle), Math.cos(endAngle)] as Point2;
                parts.text.angle = readableAngle(Math.atan2(tangent[1], tangent[0]));
                const normal = [-Math.sin(parts.text.angle), Math.cos(parts.text.angle)] as Point2;
                const start = add(end, mul(tangent, arrowSize));
                const finish = add(start, mul(tangent, width));
                parts.lines.push([end, finish]);
                parts.text.p = add(mul(add(start, finish), 0.5), mul(normal, textGap));
            } else {
                const angle = Math.atan2(entity.p[1] - arc.center[1], entity.p[0] - arc.center[0]);
                const middle = arc.start + arc.sweep / 2;
                const offset = G.mod(angle - middle + Math.PI, G.TAU) - Math.PI;
                const half = Math.atan2(width / 2, arc.radius);
                const first = Math.min(-arc.sweep / 2, offset - half);
                const last = Math.max(arc.sweep / 2, offset + half);
                arc.start = middle + first;
                arc.sweep = Math.min(G.TAU, last - first);
            }
        }
    }
    const direction = shelfDirection;
    if (direction) {
        const horizontal = direction === 'left' || direction === 'right';
        /** @type {Point2} */
        const axis: Point2 = [
            direction === 'left' ? -1 : direction === 'right' ? 1 : 0,
            direction === 'down' ? -1 : direction === 'up' ? 1 : 0,
        ];
        /** @type {Point2} */
        let anchor: Point2;
        if (radial) anchor = entity.b;
        else if (entity.dim === 'angular') {
            const center = entity.center;
            anchor = add(center, mul(unit(sub(parts.text.p, center)), dist(center, entity.p)));
        } else anchor = parts.midpoint;
        const elbow = options.shelf_elbow ?? add(anchor, add(mul(axis, 2 * height), mul([axis[1], -axis[0]], height)));
        const end = add(elbow, mul(axis, width));
        parts.lines.push([anchor, elbow], [elbow, end]);
        parts.text.angle = horizontal ? 0 : Math.PI / 2;
        parts.text.p = add(mul(add(elbow, end), 0.5), horizontal ? [0, textGap] : [-textGap, 0]);
        parts.text.attachment = 8;
        parts.shelfElbow = elbow;
    }
    return parts;
}
