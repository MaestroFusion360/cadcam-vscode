import type { CommandSession, EntityGeometry, Measurements } from '../types.js';

type DimensionStyle = import('../types.js').DimensionStyle;

import { lookupFit } from '../geometry/fits.js';
import { defaultDrawingFont } from '../geometry/font-programs.js';
import { LINE_MODES } from './catalog.js';
import { Geometry as G } from '../geometry/geometry.js';
import { Construction } from '../geometry/construction.js';
import { element, numberField } from '../../shared/core/dom.js';
import { dimensionDefaults, dimensionTolerance } from '../geometry/dimension.js';
import { parseCoordinate } from '../document/coordinate.js';
import { isDimensionless } from '../document/units.js';
import { L } from '../i18n.js';

// Reads command parameters from the parameter panel. Other command modules use
// this object instead of reaching into the DOM themselves.
/**
 * @param {object} deps
 * @param {Measurements} deps.measurements
 * @param {CommandSession} deps.session
 * @param {EntityGeometry} deps.entities
 */
export function createCommandInputs({
    measurements,
    session,
    entities,
}: {
    measurements: Measurements;
    session: CommandSession;
    entities: EntityGeometry;
}) {
    const value = () => (isDimensionless(session.mode) ? numberField('value') : measurements.lengthField('value'));
    const value2 = () => Number(element('value2').value);
    const count = () => Number(element('count').value);
    const infinite = () => LINE_MODES.includes(session.mode) && element('infinite').checked;
    function parallelOptions() {
        const field = element('parallel-offset');
        const offset =
            field.value === '' && !field.validity?.badInput ? undefined : measurements.lengthField('parallel-offset');
        if (offset !== undefined && (!Number.isFinite(offset) || offset <= 0))
            throw Error(L('Offset distance must be positive'));
        return { offset, both: element('parallel-both').checked };
    }
    /** @param {import('../../types.js').Point2} a @param {import('../../types.js').Point2} b
     * @returns {import('../types.js').Shape} */
    function line(a: import('../../types.js').Point2, b: import('../../types.js').Point2): import('../types.js').Shape {
        if (infinite()) return { kind: 'xline', p: a, direction: G.unit(G.sub(b, a)) };
        return entities.segmentEntity(new G.Segment(a, b));
    }
    const copyOriginal = () => element('copy').checked;

    function parameters() {
        return new Construction.ConstructionParameters({
            value: value(),
            start_angle: value2(),
            sweep: Number(element('sweep').value),
            count: count(),
            side: Number(element('arc-side').value),
        });
    }

    /**
     * @param {import("../../types.js").Point2[]} points
     * @returns {import("../types.js").Shape}
     */
    function construct(points: import('../../types.js').Point2[], closed = false): import('../types.js').Shape {
        if (session.mode === 'Point') return { kind: 'point', p: points[0] };
        const spec = Construction.geometry_spec(session.mode, points, parameters(), closed);
        if (spec[0] === 'LINE') return line(...spec[1]);
        return entities.fromSpec(spec);
    }

    /** Representative geometry shown in the creation properties until the pointer supplies one. */
    function defaultCreation() {
        const point = measurements.mmToModel(10);
        /** @type {Record<string, import("../../types.js").Point2[]>} */
        const defaults: Record<string, import('../../types.js').Point2[]> = {
            Line: [
                [0, 0],
                [point, 0],
            ],
            Horizontal: [
                [0, 0],
                [point, 0],
            ],
            Vertical: [
                [0, 0],
                [0, point],
            ],
            Rectangle: [
                [0, 0],
                [point, point],
            ],
            'Rectangle from center': [
                [0, 0],
                [point, point],
            ],
            Circle: [
                [0, 0],
                [point, 0],
            ],
            'Circle 2 points': [
                [0, 0],
                [point, 0],
            ],
            'Circle 3 points': [
                [0, 0],
                [point, 0],
                [0, point],
            ],
            'Arc 3 points': [
                [0, 0],
                [point, 0],
                [0, point],
            ],
            'Arc 2 points + R': [
                [0, 0],
                [point, 0],
            ],
            'Arc angles': [[0, 0]],
            Ellipse: [
                [0, 0],
                [point, 0],
                [0, point / 2],
            ],
            Point: [[0, 0]],
        };
        const points = defaults[session.mode];
        return points ? construct(points) : undefined;
    }

    function dimensionStyle() {
        /** @param {number} millimetres */
        const defaultLength = (millimetres: number) => measurements.mmToModel(millimetres);
        /** @param {Parameters<Measurements["lengthField"]>[0]} id @param {number} fallback */
        const length = (id: Parameters<Measurements['lengthField']>[0], fallback: number, allowZero = false) => {
            const raw = String(element(id)?.value ?? '').trim();
            if (!raw) return fallback;
            const parsed = measurements.lengthField(id);
            if (!Number.isFinite(parsed) || parsed < 0 || (!allowZero && parsed === 0))
                throw Error(L('Use a positive dimension style value'));
            return parsed;
        };
        const rawDecimals = String(element('dimension-decimals')?.value ?? '').trim();
        const decimals = rawDecimals === '' ? dimensionDefaults.decimals : Number(rawDecimals);
        if (!Number.isInteger(decimals) || decimals < 0 || decimals > 8) throw Error(L('Use 0 to 8 decimal places'));
        const height = value();
        const arrowSize = length('dimension-arrow-size', defaultLength(dimensionDefaults.arrowSize));
        let arrowWidth = length('dimension-arrow-width', defaultLength(dimensionDefaults.arrowWidth));
        if (Math.abs(arrowWidth - arrowSize / 3) < 1e-12) arrowWidth = arrowSize / 3;
        const extensionOffset = length(
            'dimension-extension-offset',
            (Number.isFinite(height) ? height : defaultLength(dimensionDefaults.height)) * 0.25,
            true,
        );
        const extensionOvershoot = length(
            'dimension-extension-overshoot',
            (Number.isFinite(height) ? height : defaultLength(dimensionDefaults.height)) * 0.5,
            true,
        );
        const textGap = length(
            'dimension-text-gap',
            (Number.isFinite(height) ? height : defaultLength(dimensionDefaults.height)) * 0.25,
            true,
        );
        return {
            height,
            arrowSize,
            arrowWidth,
            extensionOffset,
            extensionOvershoot,
            textGap,
            decimals,
            trimZeros: element('dimension-trim-zeros')?.checked !== false,
        };
    }

    /** @param {Partial<DimensionStyle> | undefined} style */
    function setDimensionStyle(style: Partial<DimensionStyle> | undefined) {
        const source = style ?? {};
        /** @param {number | undefined} value @param {number} fallback */
        const sourceLength = (value: number | undefined, fallback: number) =>
            value !== undefined && Number.isFinite(value) && value >= 0 ? value : fallback;
        const height = sourceLength(source.height, measurements.mmToModel(dimensionDefaults.height));
        const arrowSize = sourceLength(source.arrowSize, measurements.mmToModel(dimensionDefaults.arrowSize));
        measurements.setLengthField('value', height);
        measurements.setLengthField('dimension-arrow-size', arrowSize);
        measurements.setLengthField('dimension-arrow-width', sourceLength(source.arrowWidth, arrowSize / 3));
        measurements.setLengthField('dimension-extension-offset', sourceLength(source.extensionOffset, height * 0.25));
        measurements.setLengthField(
            'dimension-extension-overshoot',
            sourceLength(source.extensionOvershoot, height * 0.5),
        );
        measurements.setLengthField('dimension-text-gap', sourceLength(source.textGap, height * 0.25));
        element('dimension-decimals').value = String(
            source.decimals !== undefined &&
                Number.isInteger(source.decimals) &&
                source.decimals >= 0 &&
                source.decimals <= 8
                ? source.decimals
                : dimensionDefaults.decimals,
        );
        element('dimension-trim-zeros').checked = source.trimZeros !== false;
    }

    /** @param {number} [measured] @param {string} [dim] */
    function dimensionFields(measured: number | undefined = undefined, dim: string = '') {
        const angular = dim === 'angular';
        const factor = angular ? 1 : (session.dimensionOptions?.annotation?.dimlfac ?? measurements.factor());
        /** @type {DimensionStyle} */
        const fields: DimensionStyle = {
            ...dimensionDefaults,
            ...dimensionStyle(),
        };
        if (!angular && (factor !== 1 || measurements.displayUnit === 'in')) {
            fields.annotation = { dimlfac: factor };
            if (measurements.displayUnit === 'in')
                Object.assign(fields.annotation, { unit: 'in', tolerance_decimals: 6 });
        }
        if (session.dimensionOptions) {
            const { format, upper, lower, override, annotation } = session.dimensionOptions;
            if (override) fields.override = override;
            if (annotation) fields.annotation = { ...fields.annotation, ...annotation };
            fields.tolerance = dimensionTolerance(format, upper * factor, lower * factor);
        }
        if (angular) {
            fields.annotation = {
                ...fields.annotation,
                dimlfac: 1,
                unit: '\u00b0',
                symbol: '',
                fit: '',
                show_fit: false,
            };
        } else if (dim === 'diameter' || dim === 'radius') {
            fields.annotation = {
                ...fields.annotation,
                symbol: fields.annotation?.symbol_explicit ? fields.annotation.symbol : dim === 'radius' ? 'R' : '%%c',
            };
        }
        if (
            measured !== undefined &&
            fields.annotation?.fit &&
            fields.annotation.automatic !== false &&
            !fields.annotation.numeric_override &&
            fields.tolerance &&
            fields.tolerance.format !== 'none'
        ) {
            const fit = lookupFit(measured / measurements.mmToModel(1), fields.annotation.fit);
            if (!fit) throw Error(L('Select a size between 0 and 500 mm for a fit'));
            fields.tolerance = dimensionTolerance(
                fields.tolerance.format,
                measurements.mmToModel(fit.upper) * factor,
                measurements.mmToModel(fit.lower) * factor,
            );
        }
        if (measured !== undefined && fields.tolerance && fields.tolerance.format !== 'none') {
            const a = fields.annotation;
            const nominal = a?.numeric_override
                ? Number(fields.override)
                : a?.automatic === false
                  ? Number(a.nominal)
                  : measured * factor;
            if (nominal + fields.tolerance.lower < 0) throw Error(L('The lower limit must not be negative'));
        }
        const font = defaultDrawingFont();
        if (font) fields.annotation = { ...fields.annotation, gostFont: font };
        return fields;
    }

    /** @param {import('../../types.js').Point2} point @returns {import('../../types.js').Point2} */
    function dimensionLocation(point: import('../../types.js').Point2): import('../../types.js').Point2 {
        const x = element('coordinate').value.trim(),
            y = element('coordinate-y').value.trim();
        if (!x && !y) return point;
        const pair = parseCoordinate(y ? x + ',' + y : x);
        if (pair) {
            const p = G.mul(pair.point, 1 / measurements.factor());
            return pair.relative ? G.add(session.points.at(-1) ?? [0, 0], p) : p;
        }
        const px = x ? Number(x) / measurements.factor() : point[0],
            py = y ? Number(y) / measurements.factor() : point[1];
        if (!Number.isFinite(px + py)) throw Error(L('Use X,Y or @dX,dY'));
        return [px, py];
    }
    return {
        dimensionLocation,
        infinite,
        parallelOptions,
        line,
        construct,
        defaultCreation,
        copyOriginal,
        count,
        dimensionFields,
        dimensionStyle,
        setDimensionStyle,
        value,
        value2,
    };
}
