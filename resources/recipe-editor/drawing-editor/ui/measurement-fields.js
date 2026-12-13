import { element, numberField } from '../../js/core/dom.js';
import { L } from '../i18n.js';
import { parseCoordinate } from '../document/coordinate.js';
import {
    DISPLAY_MILLIMETERS,
    displayFactor,
    fieldValue,
    isDisplayUnit,
    isDimensionless,
    leaderSizes as buildLeaderSizes,
    lengthText as formatLength,
    mmToModel as toModel,
} from '../document/units.js';

const LENGTH_FIELD_IDS = [
    'gridStep',
    'spacing-x',
    'spacing-y',
    'center-x',
    'center-y',
    'text-height',
    'leader-length',
    'leader-width',
    'tolerance-upper',
    'tolerance-lower',
];

// Converts between the document's model units and the unit shown in the
// editor fields. The model document itself always stays in DXF units.
export function createMeasurementFields({ store, getMode, onUnitChanged = () => {} }) {
    let displayUnit = 'mm';

    const dxfUnits = () => store.document.units;
    const factor = () => displayFactor(dxfUnits(), displayUnit);
    const lengthField = (id) => numberField(id) / factor();
    const setLengthField = (id, value) => {
        element(id).value = fieldValue(value * factor());
    };
    const mmToModel = (value) => toModel(value, dxfUnits());
    const lengthText = (value, power = 1) => formatLength(value, dxfUnits(), displayUnit, power);
    const leaderSizes = () => buildLeaderSizes(dxfUnits());

    function updateCoordinates([x, y]) {
        element('coords').textContent = `X ${lengthText(x)}   Y ${lengthText(y)} ${displayUnit}`;
    }

    function updateLengthLabels() {
        for (const label of document.querySelectorAll('[data-length-label]'))
            label.textContent = `${L(label.dataset.lengthLabel)} (${displayUnit})`;
    }

    function setDisplayUnit(unit) {
        if (!isDisplayUnit(unit) || unit === displayUnit) return;
        const ratio = DISPLAY_MILLIMETERS[displayUnit] / DISPLAY_MILLIMETERS[unit];
        const fields = [...LENGTH_FIELD_IDS];
        if (!isDimensionless(getMode())) fields.push('value');
        for (const id of fields) {
            const value = numberField(id);
            if (Number.isFinite(value)) element(id).value = fieldValue(value * ratio);
            if (element(id).min) element(id).min = fieldValue(Number(element(id).min) * ratio);
        }
        const coordinate = element('coordinate');
        const draft = parseCoordinate(coordinate.value);
        if (draft)
            coordinate.value =
                (draft.relative ? '@' : '') + draft.point.map((value) => fieldValue(value * ratio)).join(',');
        displayUnit = unit;
        updateLengthLabels();
        element('unit-status').textContent = L('Local geometry') + ' · ' + displayUnit;
        onUnitChanged();
    }

    updateLengthLabels();
    element('unit-status').textContent = L('Local geometry') + ' · ' + displayUnit;

    return {
        factor,
        get displayUnit() {
            return displayUnit;
        },
        leaderSizes,
        lengthField,
        lengthText,
        mmToModel,
        setDisplayUnit,
        setLengthField,
        updateCoordinates,
    };
}
