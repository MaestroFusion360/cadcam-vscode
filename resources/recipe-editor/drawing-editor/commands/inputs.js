// @ts-check
/** @import { CommandSession, EntityGeometry, Measurements } from '../types.js' */

/** @typedef {import('../types.js').DimensionStyle} DimensionStyle */

import { Construction } from '../geometry/construction.js';
import { element, numberField } from '../../js/core/dom.js';
import { dimensionDefaults, dimensionTolerance } from '../geometry/dimension.js';
import { isDimensionless } from '../document/units.js';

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

    function dimensionFields() {
        const factor = measurements.factor();
        /** @type {DimensionStyle} */
        const fields = {
            ...dimensionDefaults,
            height: value(),
            arrowSize: measurements.mmToModel(dimensionDefaults.arrowSize),
            arrowWidth: measurements.mmToModel(dimensionDefaults.arrowWidth),
        };
        if (factor !== 1 || measurements.displayUnit === 'in') {
            fields.annotation = { dimlfac: factor };
            if (measurements.displayUnit === 'in')
                Object.assign(fields.annotation, { unit: 'in', tolerance_decimals: 6 });
        }
        if (session.dimensionOptions) {
            const { format, upper, lower } = session.dimensionOptions;
            fields.tolerance = dimensionTolerance(format, upper * factor, lower * factor);
        }
        return fields;
    }

    return {
        construct,
        copyOriginal,
        count,
        dimensionFields,
        value,
        value2,
    };
}
