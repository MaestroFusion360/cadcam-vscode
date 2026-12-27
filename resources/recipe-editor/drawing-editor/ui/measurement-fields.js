// @ts-check
/** @import { DrawingStore } from '../types.js' */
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

const LENGTH_FIELD_IDS = /** @type {const} */ ([
    'offset-right-distance',
    'parallel-offset',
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
    'dimension-arrow-size',
    'dimension-arrow-width',
    'dimension-extension-offset',
    'dimension-extension-overshoot',
    'dimension-text-gap',
    'macro-elbowX',
    'macro-elbowY',
    'macro-anchorX',
    'macro-anchorY',
    'macro-markHeight',
    'macro-rx',
    'macro-ry',
    'macro-tipLength',
    'macro-tipWidth',
    'macro-shelfSize',
    'macro-captionX',
    'macro-captionY',
    'macro-threadLength',
    'macro-drill',
    'macro-depth',
    'macro-chamfer',
    'symbol-height',
]);

/** @typedef {(typeof LENGTH_FIELD_IDS)[number] | 'value'} LengthFieldId */

// Converts between the document's model units and the unit shown in the
// editor fields. The model document itself always stays in DXF units.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {() => string} deps.getMode
 * @param {() => void} deps.onUnitChanged
 */
export function createMeasurementFields({ store, getMode, onUnitChanged = () => {} }) {
    /** @type {keyof typeof DISPLAY_MILLIMETERS} */
    let displayUnit = 'mm';

    const dxfUnits = () => store.document.units ?? 0;
    const factor = () => displayFactor(dxfUnits(), displayUnit);
    /** @param {LengthFieldId} id */
    const lengthField = (id) => numberField(id) / factor();
    /**
     * @param {LengthFieldId} id
     * @param {number} value
     */
    const setLengthField = (id, value) => {
        element(id).value = String(fieldValue(value * factor()));
    };
    /** @param {number} value */
    const mmToModel = (value) => toModel(value, dxfUnits());
    /**
     * @param {number} value
     * @param {number} [power]
     */
    const lengthText = (value, power = 1) => formatLength(value, dxfUnits(), displayUnit, power);
    const leaderSizes = () => buildLeaderSizes(dxfUnits());

    /** @param {import("../../types.js").Point2} point */
    function updateCoordinates([x, y]) {
        element('coords').textContent = `X ${lengthText(x)}   Y ${lengthText(y)} ${displayUnit}`;
    }

    function updateLengthLabels() {
        for (const unit of document.querySelectorAll('[data-command-unit]')) unit.textContent = displayUnit;
        for (const label of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-length-label]'))) {
            const key = label.dataset.lengthLabel;
            if (key) label.textContent = `${L(key)} (${displayUnit})`;
        }
    }

    /**
     * @param {string} unit
     */
    function setDisplayUnit(unit) {
        if (!isDisplayUnit(unit) || unit === displayUnit) return;
        const ratio = DISPLAY_MILLIMETERS[displayUnit] / DISPLAY_MILLIMETERS[unit];
        /** @type {(typeof LENGTH_FIELD_IDS[number] | 'value')[]} */
        const fields = [...LENGTH_FIELD_IDS];
        if (!isDimensionless(getMode())) fields.push('value');
        for (const id of fields) {
            const value = numberField(id);
            if (Number.isFinite(value)) element(id).value = String(fieldValue(value * ratio));
            if (element(id).min) element(id).min = String(fieldValue(Number(element(id).min) * ratio));
        }
        const coordinate = element('coordinate');
        const draft = parseCoordinate(coordinate.value);
        if (draft)
            coordinate.value =
                (draft.relative ? '@' : '') + draft.point.map((value) => fieldValue(value * ratio)).join(',');
        else {
            const prefix = coordinate.value.startsWith('@') ? '@' : '';
            const x = coordinate.value.slice(prefix.length).trim();
            if (x && Number.isFinite(Number(x))) coordinate.value = prefix + fieldValue(Number(x) * ratio);
        }
        const y = numberField('coordinate-y');
        if (Number.isFinite(y)) element('coordinate-y').value = String(fieldValue(y * ratio));
        displayUnit = unit;
        updateLengthLabels();
        onUnitChanged();
    }

    updateLengthLabels();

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
