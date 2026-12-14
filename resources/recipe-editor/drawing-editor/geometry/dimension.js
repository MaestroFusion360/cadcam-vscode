// @ts-check
import { L } from '../i18n.js';
import { Geometry as G } from './geometry.js';
import { annotationData } from '../document/annotation-data.js';
import { encodeMText } from './text.js';

// MiniCAD app/ui/settings/annotation_defaults.py and app/ui/operations/dimensions.py.
export const dimensionDefaults = { height: 5, arrowSize: 1.25, arrowWidth: 1.25 / 3, decimals: 2 };

/**
 * @param {string} format
 * @param {number} [upper]
 * @param {number} [lower]
 * @returns {import("../types.js").DimensionTolerance}
 */
export function dimensionTolerance(format, upper, lower) {
    if (format === 'none') return { format, upper: 0, lower: 0 };
    if (format === 'symmetric') lower = -upper;
    if (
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
export function linearDimensionFromDxf(tags, value) {
    const flag = Number(value(70)) & 127;
    const rotation = G.mod(Number(value(50) ?? 0), 180);
    if ((flag !== 32 && flag !== 33) || (flag === 32 && rotation !== 0 && rotation !== 90)) return;
    const data = annotationData(tags);
    const native = data?.kind === 'dimension' ? data.parameters : undefined;
    if (!native && value(3)?.trim().toUpperCase() !== 'STANDARD') return;
    const override = tags.findIndex(([code, text]) => code === 1000 && text.trim() === 'DSTYLE');
    if (override < 0) return;
    const options = new Map();
    for (let i = override + 2; i < tags.length && tags[i][0] === 1070; i += 2) {
        options.set(Number(tags[i][1]), Number(tags[i + 1][1]));
    }
    if (!native && [...options.keys()].some((code) => ![140, 41, 42, 44, 147, 271, 78].includes(code))) return;
    const height = options.get(140);
    const arrowSize = options.get(41);
    const decimals = options.get(271);
    if (!(height > 0) || !(arrowSize > 0) || !(decimals >= 0 && decimals <= 8 && Number.isInteger(decimals))) return;
    if (
        !native &&
        (options.get(42) !== height * 0.25 ||
            options.get(44) !== height * 0.5 ||
            options.get(147) !== height * 0.25 ||
            options.get(78) !== 8)
    )
        return;
    /**
     * @param {number} code
     * @returns {import("../../types.js").Point2}
     */
    const point = (code) => [Number(value(code)), Number(value(code + 10))];
    const a = point(13);
    const b = point(14);
    const p = point(10);
    if (![...a, ...b, ...p].every(Number.isFinite) || G.dist(a, b) <= G.TOL) return;
    const label = native ? native.override : value(1);
    const textPosition = native && point(11);
    const nativeAngle = Number(value(53) ?? rotation);
    return {
        kind: 'dimension',
        a,
        b,
        p,
        height,
        arrowSize,
        arrowWidth: Number(native?.arrow_width) || arrowSize / 3,
        decimals,
        dim: flag === 33 ? 'aligned' : rotation === 90 ? 'vertical' : 'horizontal',
        ...(label && label !== '<>' ? { override: label } : {}),
        ...(native
            ? {
                  annotation: native,
                  tolerance: dimensionTolerance(
                      native.format ?? 'none',
                      Number(native.upper ?? 0),
                      Number(native.lower ?? 0),
                  ),
                  ...(textPosition.every(Number.isFinite) ? { textPosition, textAngle: G.radians(nativeAngle) } : {}),
              }
            : {}),
    };
}

const symbols = (value) =>
    String(value ?? '').replace(
        /%%[cdp]/gi,
        (code) =>
            ({
                '%%c': '\u2300',
                '%%d': '\u00b0',
                '%%p': '\u00b1',
            })[code.toLowerCase()],
    );
const numberText = (value, decimals) => Number(value.toFixed(decimals)).toString();

export function dimensionLabel(entity, measured) {
    const source = entity.annotation ?? {};
    const nominal =
        source.numeric_override && Number.isFinite(Number(entity.override)) && entity.override
            ? Number(entity.override)
            : measured * (Number(source.dimlfac) || 1);
    const decimals = entity.decimals ?? dimensionDefaults.decimals;
    const symbol = symbols(source.symbol);
    const fit = source.show_fit && source.fit ? ' ' + source.fit : '';
    let body =
        symbol +
        symbols(entity.override?.replaceAll('<>', numberText(nominal, decimals)) || numberText(nominal, decimals)) +
        fit;
    const { format, upper, lower } = entity.tolerance ?? dimensionTolerance('none');
    const precision = Math.max(decimals, Number(source.tolerance_decimals) || 4);
    const scale = Number(source.tolerance_scale) || 0.7;
    let top = '',
        bottom = '';
    if (format === 'symmetric' && upper) body += ' \u00b1' + numberText(upper, precision);
    if (format === 'deviations') {
        const signed = (value) => (value ? (value > 0 ? '+' : '') + numberText(value, precision) : '');
        top = signed(upper);
        bottom = signed(lower);
    }
    if (format === 'limits') {
        [top, bottom] = [upper, lower].map((delta) => symbol + numberText(nominal + delta, precision));
        body = '';
    }
    const before = symbols(source.before ?? source.prefix) + (source.parentheses ? '(' : '');
    const after = [format === 'limits' ? fit.trim() : '', symbols(source.unit), symbols(source.after ?? source.suffix)]
        .filter(Boolean)
        .join(' ');
    const end = (after ? ' ' + after : '') + (source.parentheses ? ')' : '');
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

export function dimensionParts(entity) {
    const { add, sub, mul, dot } = G;
    const { a, b, p, dim } = entity;
    const { height, arrowSize, arrowWidth } = { ...dimensionDefaults, ...entity };
    const axis = dim === 'horizontal' ? [1, 0] : dim === 'vertical' ? [0, 1] : G.unit(sub(b, a));
    const normal = [-axis[1], axis[0]];
    const d = dot(sub(p, a), normal);
    const a1 = add(a, mul(normal, d));
    const bOffset = d - dot(sub(b, a), normal);
    const b1 = add(b, mul(normal, bOffset));
    const measured = dot(sub(b1, a1), axis);
    const direction = mul(axis, Math.sign(measured) || 1);
    const gap = height * 0.25;
    const extension = (start, end, offset) => {
        const side = Math.sign(offset) || 1;
        return [add(start, mul(normal, side * gap)), add(end, mul(normal, side * height * 0.5))];
    };
    const arrow = (tip, sign) => {
        const base = add(tip, mul(direction, sign * arrowSize));
        const halfWidth = mul(normal, arrowWidth / 2);
        return [tip, add(base, halfWidth), sub(base, halfWidth)];
    };
    const rotation = Math.atan2(axis[1], axis[0]);
    const textAngle =
        rotation > Math.PI / 2 ? rotation - Math.PI : rotation <= -Math.PI / 2 ? rotation + Math.PI : rotation;
    const textSide = rotation !== textAngle ? -1 : 1;
    return {
        rotation,
        position: a1,
        midpoint: mul(add(a1, b1), 0.5),
        measured: Math.abs(measured),
        lines: [extension(a, a1, d), extension(b, b1, bOffset), [a1, b1]],
        arrows: [arrow(a1, 1), arrow(b1, -1)],
        text: {
            kind: 'text',
            p: entity.textPosition ?? add(mul(add(a1, b1), 0.5), mul(normal, gap * textSide)),
            ...dimensionLabel(entity, Math.abs(measured)),
            height,
            angle: entity.textAngle ?? textAngle,
            align: 'center',
            ...(entity.textPosition ? { attachment: 5 } : {}),
        },
    };
}
