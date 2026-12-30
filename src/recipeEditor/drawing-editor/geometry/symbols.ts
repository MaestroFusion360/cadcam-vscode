import { draftGeometry } from './drafting.js';
import type { GdtDatum, SurfaceFinishType, SymbolFamily, SymbolPrimitive, SymbolShape } from '../types.js';
import type { Point2 } from '../../types.js';
// Surface, datum and geometric-tolerance symbol geometry. Ported from MiniCAD
// app/core/symbols.py, app/core/symbol_catalog.py and app/dxf/annotations/symbols.py.
import { L } from '../i18n.js';
import { required } from '../document/required.js';
import { Geometry as G } from './geometry.js';
import { rotate } from '../../shared/core/math.js';
import { defaultDrawingFont } from './font-programs.js';
import { inscriptionLineWidth } from './text-metrics.js';

const { add, mul, radians } = G;
const SQRT3 = Math.sqrt(3);

/** @type {Record<string, string>} */
export const GDT_IDS: Record<string, string> = {
    Straightness: 'straightness',
    Flatness: 'flatness',
    Circularity: 'circularity',
    Cylindricity: 'cylindricity',
    'Longitudinal section profile': 'longitudinal_section_profile',
    'Line profile': 'line_profile',
    'Surface profile': 'surface_profile',
    Parallelism: 'parallelism',
    Perpendicularity: 'perpendicularity',
    Angularity: 'angularity',
    Position: 'position',
    Coaxiality: 'coaxiality',
    Symmetry: 'symmetry',
    Runout: 'runout',
    'Total runout': 'total_runout',
};
export const GDT_TYPES = Object.keys(GDT_IDS);
export const DATUM_FREE_GDT_TYPES = new Set([
    'Straightness',
    'Flatness',
    'Circularity',
    'Cylindricity',
    'Longitudinal section profile',
]);
export const SURFACE_TYPES = ['Basic', 'Removal required', 'Removal prohibited'];
const TOLERANCE_PREFIXES = ['', '\u2300', 'T', 'T/2', 'R'];
const BASE_HEIGHT = 3.5;

/**
 * @param {unknown} value
 * @returns {number}
 */
export function decimalValue(value: unknown): number {
    const text = String(value ?? '')
        .trim()
        .replace(',', '.');
    const number = Number(text);
    if (!text || !Number.isFinite(number)) throw Error(L('Enter a valid number'));
    return number;
}

/**
 * MiniCAD stores GDT datum cells either as three {label, modifier} objects or
 * as the legacy comma-separated string. Datum-free tolerances ignore datums.
 * @param {{ gdt_type?: string, datums?: unknown }} parameters
 * @returns {GdtDatum[]}
 */
export function gdtDatums(parameters: { gdt_type?: string; datums?: unknown }): GdtDatum[] {
    if (DATUM_FREE_GDT_TYPES.has(parameters.gdt_type ?? '')) return [];
    const raw = parameters.datums;
    const values = typeof raw === 'string' ? raw.split(',') : Array.isArray(raw) ? raw : [];
    /** @type {GdtDatum[]} */
    const result: GdtDatum[] = [];
    for (const value of values) {
        const label = String(
            typeof value === 'object' && value && 'label' in value ? value.label : (value ?? ''),
        ).trim();
        const modifier = typeof value === 'object' && value && 'modifier' in value ? String(value.modifier ?? '') : '';
        if (!label) {
            if (modifier) throw Error(L('A datum modifier requires a datum letter'));
            continue;
        }
        if (!/^\p{Lu}{1,3}$/u.test(label)) throw Error(L('Use uppercase datum letters separated by commas'));
        if (!['', 'M', 'L'].includes(modifier)) throw Error(L('Unsupported material modifier'));
        result.push({ label, modifier });
    }
    if (result.length > 3) throw Error(L('Use no more than three datum references'));
    return result;
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {Point2} a
 * @param {Point2} b
 * @param {number} h
 */
function line(out: SymbolPrimitive[], a: Point2, b: Point2, h: number) {
    out.push({ type: 'line', a: [a[0] * h, a[1] * h], b: [b[0] * h, b[1] * h] });
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {Point2} center
 * @param {number} radius
 * @param {number} h
 */
function circle(out: SymbolPrimitive[], center: Point2, radius: number, h: number) {
    out.push({ type: 'circle', center: [center[0] * h, center[1] * h], radius: radius * h });
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {Point2} center
 * @param {number} radius
 * @param {number} start
 * @param {number} end
 * @param {number} h
 */
function arc(out: SymbolPrimitive[], center: Point2, radius: number, start: number, end: number, h: number) {
    out.push({
        type: 'arc',
        center: [center[0] * h, center[1] * h],
        radius: radius * h,
        start: radians(start),
        sweep: radians(end - start),
    });
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {Point2} a
 * @param {Point2} b
 * @param {Point2} c
 * @param {number} h
 */
function triangle(out: SymbolPrimitive[], a: Point2, b: Point2, c: Point2, h: number) {
    out.push({
        type: 'triangle',
        points: [
            [a[0] * h, a[1] * h],
            [b[0] * h, b[1] * h],
            [c[0] * h, c[1] * h],
        ],
    });
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {Point2} point
 * @param {string} text
 * @param {number} h
 * @param {number} rotation
 * @param {boolean} [middle]
 */
function text(
    out: SymbolPrimitive[],
    point: Point2,
    text: string,
    h: number,
    rotation: number = 0,
    middle: boolean = false,
) {
    if (!text) return;
    out.push({
        type: 'text',
        p: [point[0] * h, point[1] * h],
        text,
        height: h,
        angle: rotation,
        align: middle ? 'center' : 'left',
        ...(middle ? { attachment: 5 } : {}),
    });
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {Point2} center
 * @param {string} value
 * @param {number} h
 */
function middleText(out: SymbolPrimitive[], center: Point2, value: string, h: number) {
    text(out, center, value, h, 0, true);
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {number} x
 * @param {number} y
 * @param {number} width
 * @param {number} height
 * @param {number} h
 */
function box(out: SymbolPrimitive[], x: number, y: number, width: number, height: number, h: number) {
    const corners = [
        [x, y],
        [x + width, y],
        [x + width, y + height],
        [x, y + height],
    ] as Point2[];
    for (let index = 0; index < corners.length; index += 1)
        line(out, required(corners[index]), required(corners[(index + 1) % corners.length]), h);
}

/**
 * GOST 2.309 surface-finish sign in local units. The left tip sits at the origin.
 * @param {SymbolPrimitive[]} out
 * @param {string} mode
 * @param {number} scale
 * @param {number} originX
 * @param {number} originY
 */
function roughnessSign(out: SymbolPrimitive[], mode: string, scale: number, originX: number, originY: number) {
    const sign = 1.4 / 3;
    const a = [-sign / SQRT3, sign] as Point2;
    const b = [sign * SQRT3, 1.4] as Point2;
    /** @param {Point2} point @returns {Point2} */
    const at = (point: Point2): Point2 => [originX + point[0] * scale, originY + point[1] * scale];
    out.push({ type: 'line', a: at(a), b: at([0, 0]) });
    out.push({ type: 'line', a: at([0, 0]), b: at(b) });
    if (mode === 'Removal required') out.push({ type: 'line', a: at(a), b: at([sign / SQRT3, sign]) });
    if (mode === 'Removal prohibited')
        out.push({ type: 'circle', center: at([0, sign * 0.7]), radius: sign * 0.35 * scale });
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {string} symbol
 * @param {number} h
 */
function gdtSymbol(out: SymbolPrimitive[], symbol: string, h: number) {
    /** @param {Point2} a @param {Point2} b */
    const l = (a: Point2, b: Point2) => line(out, a, b, h);
    /** @param {Point2} center @param {number} radius */
    const c = (center: Point2, radius: number) => circle(out, center, radius, h);
    /** @param {Point2} center @param {number} radius @param {number} start @param {number} end */
    const a = (center: Point2, radius: number, start: number, end: number) => arc(out, center, radius, start, end, h);
    if (symbol === 'Straightness') {
        l([0.4, 1], [2, 1]);
    } else if (symbol === 'Longitudinal section profile') {
        l([0.4, 0.65], [2, 0.65]);
        l([0.4, 1.35], [2, 1.35]);
    } else if (symbol === 'Flatness') {
        const shift = 0.7 / SQRT3;
        const corners = [
            [0.4, 0.65],
            [2 - shift, 0.65],
            [2, 1.35],
            [0.4 + shift, 1.35],
        ] as Point2[];
        for (let index = 0; index < corners.length; index += 1)
            l(required(corners[index]), required(corners[(index + 1) % corners.length]));
    } else if (['Circularity', 'Coaxiality', 'Position', 'Cylindricity'].includes(symbol)) {
        c([1.2, 1], symbol === 'Cylindricity' ? 0.35 : 0.5);
        if (symbol === 'Coaxiality') c([1.2, 1], 0.35);
        if (symbol === 'Position') {
            l([0.4, 1], [2, 1]);
            l([1.2, 0.2], [1.2, 1.8]);
        }
        if (symbol === 'Cylindricity') {
            for (const side of [-1, 1]) {
                const x = 1.2 + (side * 0.35 * SQRT3) / 2;
                const y = 1 - side * 0.175;
                const dx = 0.625 / SQRT3;
                const dy = 0.625;
                l([x - dx, y - dy], [x + dx, y + dy]);
            }
        }
    } else if (['Line profile', 'Surface profile'].includes(symbol)) {
        a([1.2, 0.5], 1, 0, 180);
        if (symbol === 'Surface profile') l([0.2, 0.5], [2.2, 0.5]);
    } else if (symbol === 'Parallelism') {
        for (const x of [0.4, 1.3]) l([x, 0.4], [x + 0.7, 0.4 + 0.7 * SQRT3]);
    } else if (symbol === 'Perpendicularity') {
        l([0.4, 0.5], [2, 0.5]);
        l([1.2, 0.5], [1.2, 1.5]);
    } else if (symbol === 'Angularity') {
        l([0.4, 0.5], [2, 0.5]);
        l([0.4, 0.5], [2, 0.5 + 1.6 / SQRT3]);
    } else if (symbol === 'Symmetry') {
        for (const [y, w] of [
            [0.65, 0.6],
            [1, 0.8],
            [1.35, 0.6],
        ] as [number, number][])
            l([1.2 - w, y], [1.2 + w, y]);
    } else {
        for (const shift of symbol === 'Total runout' ? [0, 0.5] : [0]) {
            const tip = [1.45 + shift, 1.5] as Point2;
            l([0.35 + shift, 0.4], tip);
            triangle(out, tip, [tip[0] - 0.4, tip[1] - 0.15], [tip[0] - 0.15, tip[1] - 0.4], h);
        }
        if (symbol === 'Total runout') l([0.35, 0.4], [0.85, 0.4]);
    }
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {Point2} origin
 * @param {number} h
 */
function diameterSign(out: SymbolPrimitive[], origin: Point2, h: number) {
    circle(out, [origin[0] + 0.5, origin[1] + 0.5], 0.5, h);
    line(out, [origin[0] + 0.1, origin[1] - 0.1], [origin[0] + 0.9, origin[1] + 1.1], h);
}

/**
 * @param {SymbolPrimitive[]} out
 * @param {import('../types.js').SurfaceSymbolShape} entity
 * @param {number} h
 */
function surfaceGeometry(out: SymbolPrimitive[], entity: import('../types.js').SurfaceSymbolShape, h: number) {
    const mode = entity.surface_type;
    if (!SURFACE_TYPES.includes(mode)) throw Error(L('Unknown surface finish type'));
    const value = String(entity.value ?? '').trim();
    if (!value || decimalValue(value) <= 0) throw Error(L('Enter a positive surface parameter value'));
    const parameter = String(entity.parameter ?? '').trim();
    roughnessSign(out, mode, h, 0, 0);
    const sign = 1.4 / 3;
    const longTop = [sign * SQRT3, 1.4] as Point2;
    const width = Math.max(2, 0.8 * (parameter + value).length);
    const appendix = entity.parenthesized_sign ? 1.6 : 0;
    const shelfEnd = longTop[0] + width + appendix;
    line(out, longTop, [shelfEnd, longTop[1]], h);
    const font = defaultDrawingFont();
    const label = parameter + ' ' + value;
    const labelHeight = Math.min(h, ((width - 0.3) * h) / Math.max(inscriptionLineWidth(label, h, font), 1e-9));
    out.push({
        type: 'text',
        p: [(longTop[0] + width / 2) * h, 0.7 * h],
        text: label,
        height: labelHeight,
        angle: 0,
        align: 'center',
        attachment: 5,
    });
    const extra = String(entity.extra ?? '').trim();
    if (extra) {
        const extraHeight = Math.min(
            h * 0.3,
            ((width + appendix - 0.3) * h) / Math.max(inscriptionLineWidth(extra, 1, font), 1e-9),
        );
        out.push({
            type: 'text',
            p: [((longTop[0] + shelfEnd) * h) / 2, 1.75 * h],
            text: extra,
            height: extraHeight,
            angle: 0,
            align: 'center',
            attachment: 5,
        });
    }
    if (appendix) {
        const x = longTop[0] + width;
        arc(out, [x + 0.45, 0.7], 0.52, 110, 250, h);
        arc(out, [x + 1.05, 0.7], 0.52, -70, 70, h);
        roughnessSign(out, 'Basic', h * (4 / 7), (x + 0.65) * h, 0.25 * h);
    }
}

/** @param {SymbolPrimitive[]} out @param {import('../types.js').DatumSymbolShape} entity @param {number} h @param {number} rotation */
function datumGeometry(
    out: SymbolPrimitive[],
    entity: import('../types.js').DatumSymbolShape,
    h: number,
    rotation: number,
) {
    const label = String(entity.datum ?? '').trim();
    if (!/^\p{Lu}{1,3}$/u.test(label)) throw Error(L('Use one to three uppercase datum letters'));
    triangle(out, [-1 / SQRT3, 0], [1 / SQRT3, 0], [0, 1], h);
    line(out, [0, 1], [0, 2], h);
    const width = Math.max(2, 0.8 * label.length + 1);
    box(out, -width / 2, 2, width, width, h);
    text(out, [0, 2 + width / 2], label, h, -rotation, true);
}

/** @param {SymbolPrimitive[]} out @param {import('../types.js').GdtSymbolShape} entity @param {number} h */
function gdtGeometry(out: SymbolPrimitive[], entity: import('../types.js').GdtSymbolShape, h: number) {
    const symbol = entity.gdt_type;
    if (!Object.hasOwn(GDT_IDS, symbol)) throw Error(L('Unknown geometric tolerance'));
    const value = String(entity.tolerance ?? '').trim();
    if (decimalValue(value) <= 0) throw Error(L('Tolerance must be positive'));
    const datums = gdtDatums(entity);
    const modifier = entity.modifier ?? '';
    if (!['', 'M', 'L'].includes(modifier)) throw Error(L('Unsupported material modifier'));
    const prefix = entity.tolerance_prefix ?? (entity.diameter ? '\u2300' : '');
    if (!TOLERANCE_PREFIXES.includes(prefix)) throw Error(L('Unsupported tolerance prefix'));
    const prefixWidth =
        (
            {
                '': 0,
                '\u2300': 1.5,
                T: 0.9,
                'T/2': 2.6,
                R: 0.9,
            } as Record<string, number>
        )[prefix] ?? 0;
    const font = defaultDrawingFont();
    const contents = [value, ...datums.map((datum) => datum.label)];
    const modifiers = [modifier, ...datums.map((datum) => datum.modifier)];
    box(out, 0, 0, 2.4, 2, h);
    let x = 2.4;
    for (let index = 0; index < contents.length; index += 1) {
        const content = contents[index] ?? '';
        const cellModifier = modifiers[index] ?? '';
        const offset = index === 0 ? prefixWidth : 0;
        const width = Math.max(
            2.4,
            Math.max(content.length * 0.8, inscriptionLineWidth(content, 1, font)) +
                1 +
                offset +
                (cellModifier ? 1.5 : 0),
        );
        box(out, x, 0, width, 2, h);
        if (index === 0 && prefix === '\u2300') diameterSign(out, [x + 0.4, 0.5], h);
        else if (index === 0 && prefix) text(out, [x + 0.5, 0.5], prefix, h);
        text(out, [x + 0.5 + offset, 0.5], content, h);
        if (cellModifier) {
            const center = [x + width - 1.7, 0.5] as Point2;
            circle(out, [center[0] + 0.8, center[1] + 0.5], 0.8, h);
            middleText(out, [center[0] + 0.8, center[1] + 0.5], cellModifier, h);
        }
        x += width;
    }
    gdtSymbol(out, symbol, h);
}

/**
 * Local symbol geometry, in drawing units of the INSERT block. The datum label
 * is counter-rotated so it stays horizontal after the block is inserted.
 * @param {SymbolShape} entity
 * @returns {SymbolPrimitive[]}
 */
export function symbolLocalPrimitives(entity: SymbolShape): SymbolPrimitive[] {
    const gostFont = defaultDrawingFont();
    if (entity.family === 'macro')
        return draftGeometry(entity).map((primitive) =>
            primitive.type === 'text' ? { ...primitive, gostFont } : primitive,
        );
    const h = Number(entity.height);
    if (!Number.isFinite(h) || h <= 0) throw Error(L('Text height must be positive'));
    const rotation = Number.isFinite(entity.angle) ? Number(entity.angle) : 0;
    /** @type {SymbolPrimitive[]} */
    const out: SymbolPrimitive[] = [];
    if (entity.family === 'surface') surfaceGeometry(out, entity, h);
    else if (entity.family === 'datum') datumGeometry(out, entity, h, rotation);
    else if (entity.family === 'gdt') gdtGeometry(out, entity, h);
    else throw Error(L('Unsupported annotation family'));
    return out.map((primitive) => (primitive.type === 'text' ? { ...primitive, gostFont } : primitive));
}

/**
 * @param {SymbolPrimitive} primitive
 * @param {Point2} position
 * @param {number} angle
 * @param {number} scale
 * @returns {SymbolPrimitive}
 */
function place(primitive: SymbolPrimitive, position: Point2, angle: number, scale: number): SymbolPrimitive {
    /** @param {readonly number[]} point @returns {Point2} */
    const project = (point: readonly number[]): Point2 => add(position, rotate(mul(point, scale), angle));
    if (primitive.type === 'ellipse')
        return {
            ...primitive,
            center: project(primitive.center),
            rx: primitive.rx * scale,
            ry: primitive.ry * scale,
            angle: primitive.angle + angle,
        };
    if (primitive.type === 'line') return { ...primitive, a: project(primitive.a), b: project(primitive.b) };
    if (primitive.type === 'circle')
        return { ...primitive, center: project(primitive.center), radius: primitive.radius * scale };
    if (primitive.type === 'arc')
        return {
            ...primitive,
            center: project(primitive.center),
            radius: primitive.radius * scale,
            start: primitive.start + angle,
        };
    if (primitive.type === 'triangle')
        return {
            ...primitive,
            points: [project(primitive.points[0]), project(primitive.points[1]), project(primitive.points[2])],
        };
    return {
        ...primitive,
        p: project(primitive.p),
        angle: primitive.angle + angle,
        height: primitive.height * scale,
    };
}

/**
 * World-space symbol geometry, for the editable canvas, selection and bounds.
 * @param {SymbolShape} entity
 * @returns {SymbolPrimitive[]}
 */
export function symbolDrawing(entity: SymbolShape): SymbolPrimitive[] {
    const scale = Number(entity.scale);
    if (!(scale > 0 && Number.isFinite(scale))) throw Error(L('Symbol scale must be positive'));
    const angle = Number.isFinite(entity.angle) ? Number(entity.angle) : 0;
    return symbolLocalPrimitives(entity).map((primitive) => place(primitive, entity.p, angle, scale));
}

/**
 * Native MiniCAD MINICAD_ANNOTATION parameters for a symbol INSERT.
 * @param {SymbolShape} entity
 * @returns {Record<string, unknown>}
 */
export function symbolNativeParameters(entity: SymbolShape): Record<string, unknown> {
    const base = {
        x: entity.p[0],
        y: entity.p[1],
        rotation: G.degrees(Number.isFinite(entity.angle) ? Number(entity.angle) : 0),
        scale: entity.scale,
        height: entity.height,
    };
    if (entity.family === 'macro' && entity.parameters.tool === 'thread') return { ...entity.parameters, ...base };
    if (entity.family === 'macro')
        return {
            ...entity.parameters,
            ...base,
            layout_transform: [((base.rotation % 360) + 360) % 360, entity.scale, entity.scale, entity.scale],
        };
    if (entity.family === 'surface')
        return {
            ...base,
            surface_type: entity.surface_type,
            parameter: entity.parameter,
            value: entity.value,
            extra: entity.extra ?? '',
            parenthesized_sign: Boolean(entity.parenthesized_sign),
        };
    if (entity.family === 'datum') return { ...base, datum: entity.datum };
    return {
        ...base,
        gdt_type: entity.gdt_type,
        tolerance: entity.tolerance,
        datums: entity.datums,
        modifier: entity.modifier ?? '',
        tolerance_prefix: entity.tolerance_prefix ?? (entity.diameter ? '\u2300' : ''),
        diameter: (entity.tolerance_prefix ?? '') === '\u2300' || Boolean(entity.diameter),
    };
}

/**
 * @param {unknown} value
 * @param {number} fallback
 */
function numberOr(value: unknown, fallback: number) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric : fallback;
}

/**
 * Convert XDATA and the INSERT placement into an editable symbol. Returns
 * undefined for unsupported/legacy variants so the original DXF stays intact.
 * @param {string} kind
 * @param {Record<string, unknown>} parameters
 * @param {{ p: Point2, angle: number, scale: number }} placement
 * @returns {SymbolShape | undefined}
 */
export function symbolFromDxf(
    kind: string,
    parameters: Record<string, unknown>,
    placement: { p: Point2; angle: number; scale: number },
): SymbolShape | undefined {
    if (kind === 'macro') {
        const shape = {
            kind: 'symbol',
            family: 'macro',
            ...placement,
            height: Number(parameters.height ?? 3.5),
            parameters: {
                label: parameters.tool === 'position' ? '1' : 'A',
                arrow_length: 3,
                arrow_width: 1,
                arrow_scale: 1,
                length: 20,
                head: parameters.tool === 'detail' ? 'none' : 'filled',
                ...parameters,
            },
        } as import('../types.js').DraftSymbol;
        try {
            validateSymbol(shape);
            return shape;
        } catch {
            return;
        }
    }
    if (!['surface', 'datum', 'gdt'].includes(kind)) return;
    if (parameters.leader || parameters.unspecified_roughness) return;
    const p = placement.p;
    if (![p[0], p[1], placement.angle, placement.scale].every(Number.isFinite) || !(placement.scale > 0)) return;
    const height = numberOr(parameters.height, BASE_HEIGHT);
    if (!(height > 0)) return;
    const common = { kind: 'symbol', p, angle: placement.angle, scale: placement.scale, height };
    if (kind === 'surface') {
        const allowed = new Set([
            'x',
            'y',
            'rotation',
            'scale',
            'height',
            'surface_type',
            'parameter',
            'value',
            'extra',
            'parenthesized_sign',
        ]);
        if (Object.keys(parameters).some((key) => !allowed.has(key))) return;
        const surfaceType = String(parameters.surface_type ?? 'Basic');
        if (!SURFACE_TYPES.includes(surfaceType)) return;
        const shape = {
            ...common,
            family: 'surface',
            surface_type: surfaceType as SurfaceFinishType,
            parameter: String(parameters.parameter ?? 'Ra'),
            value: String(parameters.value ?? '1.6'),
            extra: String(parameters.extra ?? ''),
            parenthesized_sign: Boolean(parameters.parenthesized_sign),
        } as import('../types.js').SurfaceSymbolShape;
        try {
            symbolLocalPrimitives(shape);
        } catch {
            return;
        }
        return shape;
    }
    if (kind === 'datum') {
        const allowed = new Set(['x', 'y', 'rotation', 'scale', 'height', 'datum']);
        if (Object.keys(parameters).some((key) => !allowed.has(key))) return;
        const shape = {
            ...common,
            family: 'datum',
            datum: String(parameters.datum ?? 'A'),
        } as import('../types.js').DatumSymbolShape;
        try {
            symbolLocalPrimitives(shape);
        } catch {
            return;
        }
        return shape;
    }
    const allowed = new Set([
        'x',
        'y',
        'rotation',
        'scale',
        'height',
        'gdt_type',
        'tolerance',
        'datums',
        'modifier',
        'tolerance_prefix',
        'diameter',
    ]);
    if (Object.keys(parameters).some((key) => !allowed.has(key))) return;
    const prefix = String(parameters.tolerance_prefix ?? (parameters.diameter ? '\u2300' : ''));
    const shape = {
        ...common,
        family: 'gdt',
        gdt_type: String(parameters.gdt_type ?? 'Perpendicularity'),
        tolerance: String(parameters.tolerance ?? '0.02'),
        datums: gdtDatums({
            gdt_type: String(parameters.gdt_type ?? 'Perpendicularity'),
            datums: parameters.datums,
        }),
        modifier: String(parameters.modifier ?? ''),
        tolerance_prefix: prefix,
        diameter: prefix === '\u2300',
    } as import('../types.js').GdtSymbolShape;
    try {
        symbolLocalPrimitives(shape);
    } catch {
        return;
    }
    return shape;
}

/**
 * Defaults used by the drawing toolbar, matching MiniCAD's annotation defaults.
 * @param {SymbolFamily} family
 * @param {Point2} p
 * @param {number} height
 * @returns {SymbolShape}
 */
export function symbolDefaults(family: SymbolFamily, p: Point2, height: number): SymbolShape {
    const common = { kind: 'symbol' as const, p, angle: 0, scale: 1, height };
    if (family === 'surface')
        return {
            ...common,
            family,
            surface_type: 'Basic',
            parameter: 'Ra',
            value: '1.6',
            extra: '',
            parenthesized_sign: false,
        };
    if (family === 'datum') return { ...common, family, datum: 'A' };
    return {
        ...common,
        family,
        gdt_type: 'Perpendicularity',
        tolerance: '0.02',
        datums: [{ label: 'A', modifier: '' }],
        modifier: '',
        tolerance_prefix: '',
        diameter: false,
    };
}

/**
 * True when the primitive contributes drawable line work (used for hit paths).
 * @param {SymbolPrimitive} primitive
 */
export function primitivePath(primitive: SymbolPrimitive) {
    if (primitive.type === 'ellipse')
        return Array.from({ length: 65 }, (_, i) =>
            add(
                primitive.center,
                rotate(
                    [Math.cos((i * G.TAU) / 64) * primitive.rx, Math.sin((i * G.TAU) / 64) * primitive.ry],
                    primitive.angle,
                ),
            ),
        );
    if (primitive.type === 'line') return [primitive.a, primitive.b];
    if (primitive.type === 'triangle') return [...primitive.points, primitive.points[0]];
    if (primitive.type === 'circle' || primitive.type === 'arc') {
        const count = primitive.type === 'circle' ? 65 : Math.max(8, Math.ceil(Math.abs(primitive.sweep) * 24));
        const start = primitive.type === 'arc' ? primitive.start : 0;
        const sweep = primitive.type === 'arc' ? primitive.sweep : G.TAU;
        return Array.from({ length: count }, (_, index) => {
            const angle = start + (sweep * index) / (count - 1);
            return add(primitive.center, [Math.cos(angle) * primitive.radius, Math.sin(angle) * primitive.radius]);
        });
    }
    return undefined;
}

/**
 * Error when an annotation cannot be represented as DXF. Keeps a uniform API
 * for callers that validate imported symbols.
 * @param {SymbolShape} entity
 */
export function validateSymbol(entity: SymbolShape) {
    if (
        entity.family !== 'surface' &&
        entity.family !== 'datum' &&
        entity.family !== 'gdt' &&
        entity.family !== 'macro'
    )
        throw Error(L('Unsupported annotation family'));
    symbolLocalPrimitives(entity);
    const scale = Number(entity.scale);
    if (!(scale > 0 && Number.isFinite(scale))) throw Error(L('Symbol scale must be positive'));
    if (![...entity.p, entity.angle].every(Number.isFinite)) throw Error(L('Invalid annotation position'));
    if (entity.family === 'surface' && !SURFACE_TYPES.includes(entity.surface_type))
        throw Error(L('Unknown surface finish type'));
    if (entity.family === 'datum' && !/^\p{Lu}{1,3}$/u.test(entity.datum))
        throw Error(L('Use one to three uppercase datum letters'));
    if (entity.family === 'gdt') {
        if (!Object.hasOwn(GDT_IDS, entity.gdt_type)) throw Error(L('Unknown geometric tolerance'));
        if (!['', 'M', 'L'].includes(entity.modifier ?? '')) throw Error(L('Unsupported material modifier'));
        if (!TOLERANCE_PREFIXES.includes(entity.tolerance_prefix ?? (entity.diameter ? '\u2300' : '')))
            throw Error(L('Unsupported tolerance prefix'));
        for (const datum of entity.datums) {
            if (!/^\p{Lu}{1,3}$/u.test(datum.label) || !['', 'M', 'L'].includes(datum.modifier))
                throw Error(L('Use uppercase datum letters separated by commas'));
        }
    }
}
