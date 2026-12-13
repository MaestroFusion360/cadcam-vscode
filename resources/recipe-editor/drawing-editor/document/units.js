import { leaderDefaults } from '../geometry/leader.js';

export const DISPLAY_MILLIMETERS = { mm: 1, in: 25.4 };

// DXF $INSUNITS codes mapped to millimetres, as used by MiniCAD.
const DXF_MILLIMETERS = {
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

export const formatNumber = (value) => Number(value.toFixed(5)).toString();

export const fieldValue = (value) => Number(value.toPrecision(14));

const modelMillimeters = (dxfUnits) => DXF_MILLIMETERS[dxfUnits] ?? 1;

export const displayFactor = (dxfUnits, displayUnit) => modelMillimeters(dxfUnits) / DISPLAY_MILLIMETERS[displayUnit];

export const mmToModel = (value, dxfUnits) => value / modelMillimeters(dxfUnits);

export const lengthText = (value, dxfUnits, displayUnit, power = 1) =>
    formatNumber(value * displayFactor(dxfUnits, displayUnit) ** power);

export const isDisplayUnit = (unit) => Object.hasOwn(DISPLAY_MILLIMETERS, unit);

export const isDimensionless = (mode) => ['Rotate', 'Scale'].includes(mode);

export const dimensionFactor = (entity) => Number(entity?.annotation?.dimlfac) || 1;

export function leaderSizes(dxfUnits) {
    return {
        ...leaderDefaults,
        height: mmToModel(leaderDefaults.height, dxfUnits),
        arrowLength: mmToModel(leaderDefaults.arrowLength, dxfUnits),
        arrowWidth: mmToModel(leaderDefaults.arrowWidth, dxfUnits),
    };
}
