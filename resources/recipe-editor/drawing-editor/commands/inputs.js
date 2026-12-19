// @ts-check
/** @import { CommandSession, EntityGeometry, Measurements } from '../types.js' */

/** @typedef {import('../types.js').DimensionStyle} DimensionStyle */

import { Construction } from '../geometry/construction.js';
import { element, numberField } from '../../js/core/dom.js';
import { dimensionDefaults, dimensionTolerance } from '../geometry/dimension.js';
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
export function createCommandInputs({ measurements, session, entities }) {
    const value = () => (isDimensionless(session.mode) ? numberField('value') : measurements.lengthField('value'));
    const value2 = () => Number(element('value2').value);
    const count = () => Number(element('count').value);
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
    function construct(points, closed = false) {
        if (session.mode === 'Point') return { kind: 'point', p: points[0] };
        return entities.fromSpec(Construction.geometry_spec(session.mode, points, parameters(), closed));
    }

    function dimensionStyle() {
        const defaultLength = (millimetres) => measurements.mmToModel(millimetres);
        const length = (id, fallback, allowZero = false) => {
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

    function setDimensionStyle(style) {
        const source = style ?? {};
        const sourceLength = (value, fallback) => (Number.isFinite(value) && value >= 0 ? value : fallback);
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
            Number.isInteger(source.decimals) && source.decimals >= 0 && source.decimals <= 8
                ? source.decimals
                : dimensionDefaults.decimals,
        );
        element('dimension-trim-zeros').checked = source.trimZeros !== false;
    }

    function dimensionFields() {
        const factor = measurements.factor();
        /** @type {DimensionStyle} */
        const fields = {
            ...dimensionDefaults,
            ...dimensionStyle(),
        };
        if (factor !== 1 || measurements.displayUnit === 'in') {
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
        return fields;
    }

    return {
        construct,
        copyOriginal,
        count,
        dimensionFields,
        dimensionStyle,
        setDimensionStyle,
        value,
        value2,
    };
}
