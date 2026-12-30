import { leaderDefaults } from '../geometry/leader.js';

export const DISPLAY_MILLIMETERS = { mm: 1, in: 25.4 };

// DXF $INSUNITS codes mapped to millimetres, as used by MiniCAD.
/** @type {Readonly<Record<number, number>>} */
const DXF_MILLIMETERS: Readonly<Record<number, number>> = {
    1: 25.4,
    2: 304.8,
    3: 1609344,
    4: 1,
    5: 10,
    6: 1000,
    7: 1000000,
    8: 0.0000254,
    9: 0.0254,
    10: 914.4,
    13: 0.001,
    14: 100,
    15: 10000,
    16: 100000,
};

/**
 * @param {number} value
 */
export const formatNumber = (value: number) => Number(value.toFixed(5)).toString();

/**
 * @param {number} value
 */
export const fieldValue = (value: number) => Number(value.toPrecision(14));

/**
 * @param {number} dxfUnits
 */
const modelMillimeters = (dxfUnits: number) => DXF_MILLIMETERS[dxfUnits] ?? 1;

/**
 * @param {number} dxfUnits
 * @param {keyof typeof DISPLAY_MILLIMETERS} displayUnit
 */
export const displayFactor = (dxfUnits: number, displayUnit: keyof typeof DISPLAY_MILLIMETERS) =>
    modelMillimeters(dxfUnits) / DISPLAY_MILLIMETERS[displayUnit];

/**
 * @param {number} value
 * @param {number} dxfUnits
 */
export const mmToModel = (value: number, dxfUnits: number) => value / modelMillimeters(dxfUnits);

/**
 * @param {number} value
 * @param {number} dxfUnits
 * @param {keyof typeof DISPLAY_MILLIMETERS} displayUnit
 */
export const lengthText = (value: number, dxfUnits: number, displayUnit: keyof typeof DISPLAY_MILLIMETERS, power = 1) =>
    formatNumber(value * displayFactor(dxfUnits, displayUnit) ** power);

/**
 * @param {string} unit
 * @returns {unit is keyof typeof DISPLAY_MILLIMETERS}
 */
export const isDisplayUnit = (unit: string): unit is keyof typeof DISPLAY_MILLIMETERS =>
    Object.hasOwn(DISPLAY_MILLIMETERS, unit);

/**
 * @param {string} mode
 */
export const isDimensionless = (mode: string) => ['Rotate', 'Scale'].includes(mode);

/**
 * @param {{annotation?: import("../types.js").Annotation}} [entity]
 */
export const dimensionFactor = (entity?: { annotation?: import('../types.js').Annotation }) =>
    Number(entity?.annotation?.dimlfac) || 1;

/**
 * @param {number} dxfUnits
 */
export function leaderSizes(dxfUnits: number) {
    return {
        ...leaderDefaults,
        height: mmToModel(leaderDefaults.height, dxfUnits),
        arrowLength: mmToModel(leaderDefaults.arrowLength, dxfUnits),
        arrowWidth: mmToModel(leaderDefaults.arrowWidth, dxfUnits),
    };
}
