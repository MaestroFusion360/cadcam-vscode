// @ts-check
/** @import { Toolbar } from '../types.js' */
import { element } from '../../js/core/dom.js';
import { L } from '../i18n.js';

const dimensionModes = [
    'Dimension',
    'Horizontal dimension',
    'Vertical dimension',
    'Diameter dimension',
    'Radius dimension',
    'Angular dimension',
    'Three-point dimension',
];
const PARAMETER_MODES = {
    'value-field': [
        'Rotate',
        'Scale',
        'Fillet',
        'Chamfer',
        'Hatch',
        'Offset',
        'Arc angles',
        'Arc 2 points + R',
        'Tangent line',
        'Parallel line',
        'Perpendicular line',
        ...dimensionModes,
    ],
    'angle-field': ['Hatch', 'Arc angles'],
    'sweep-field': ['Arc angles', 'Circular Array'],
    'count-field': ['Rectangular Array', 'Circular Array', 'Regular polygon'],
    'rows-field': ['Rectangular Array'],
    'spacing-x-field': ['Rectangular Array'],
    'spacing-y-field': ['Rectangular Array'],
    'center-x-field': ['Circular Array'],
    'center-y-field': ['Circular Array'],
    'measure-kind-field': ['Measure'],
    'arc-side-field': ['Arc 2 points + R'],
    'offset-corner-field': ['Offset'],
    'copy-field': ['Move', 'Rotate', 'Scale', 'Mirror', 'Offset'],
    'solid-field': ['Hatch'],
    'trim-both-field': ['Trim'],
    'rotate-items-field': ['Circular Array'],
    closePoly: ['Polyline'],
    'dimension-style-fields': dimensionModes,
    'tolerance-setup': dimensionModes,
    apply: ['Polyline', 'Spline', 'Join', 'Rotate', 'Scale', 'Rectangular Array', 'Circular Array'],
};

// Keeps the command parameter panel in sync with the active command.
/**
 * @param {object} deps
 * @param {Toolbar} deps.toolbar
 */
export function createToolPanel({ toolbar }) {
    /** @param {string} mode */
    function sync(mode) {
        toolbar.setActiveMode(mode);
        const indicator = element('mode');
        if (indicator) indicator.textContent = L(mode);
        else element('coordinate-field').hidden = mode === 'Select';
        for (const [id, modes] of Object.entries(PARAMETER_MODES)) element(id).hidden = !modes.includes(mode);
        element('count-label').textContent = L(
            mode === 'Rectangular Array' ? 'Columns' : mode === 'Regular polygon' ? 'Sides' : 'Count',
        );
        element('count').min = mode === 'Regular polygon' ? '3' : mode === 'Rectangular Array' ? '1' : '2';
        element('valueLabel').textContent = L(
            mode === 'Scale'
                ? 'Factor'
                : mode === 'Rotate'
                  ? 'Angle'
                  : mode === 'Fillet'
                    ? 'Radius'
                    : mode === 'Chamfer'
                      ? 'Distance'
                      : mode.includes('dimension') || mode === 'Dimension'
                        ? 'Text height'
                        : mode === 'Hatch'
                          ? 'Spacing'
                          : mode === 'Offset'
                            ? 'Distance'
                            : mode === 'Arc angles' || mode === 'Arc 2 points + R'
                              ? 'Radius'
                              : 'Length',
        );
    }

    return { sync };
}
