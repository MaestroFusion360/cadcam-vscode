import type { Toolbar, Measurements } from '../types.js';
import { element, inputField } from '../../shared/core/dom.js';
import { fieldValue } from '../document/units.js';
import { L } from '../i18n.js';
import { CLIPBOARD_MODES } from '../commands/clipboard.js';
import { CREATION_PANEL_MODES } from '../commands/creation.js';

type Flag = 'copy' | 'solid' | 'trim-both' | 'rotate-items' | 'infinite' | 'parallel-both' | 'centerlines';
type Field = {
    labelId?: string;
    minimum?: number;
    id: string;
    label?: string;
    unit?: 'length' | 'angle';
    initial?: number;
    count?: number;
    angle?: number;
    flags?: Partial<Record<Flag, boolean>>;
    defaults?: Record<string, string | number>;
    lengths?: Partial<Record<Parameters<Measurements['setLengthField']>[0], number>>;
};
const fields = {
    draftColor: { id: 'macro-draftColor-field' },
    draftWeight: { id: 'macro-draftWeight-field' },
    draftAngle: { id: 'macro-draftAngle-field' },
    elbowY: { id: 'macro-elbowY-field' },
    elbowX: { id: 'macro-elbowX-field' },
    anchorY: { id: 'macro-anchorY-field' },
    anchorX: { id: 'macro-anchorX-field' },
    verticesInput: { id: 'macro-verticesInput-field' },
    showSizes: { id: 'macro-showSizes-field' },
    chamfer: { id: 'macro-chamfer-field' },
    depth: { id: 'macro-depth-field' },
    drill: { id: 'macro-drill-field' },
    threadLength: { id: 'macro-threadLength-field' },
    representation: { id: 'macro-representation-field' },
    pitch: { id: 'macro-pitch-field' },
    diameter: { id: 'macro-diameter-field' },
    threadKind: { id: 'macro-threadKind-field' },
    captionY: { id: 'macro-captionY-field' },
    captionX: { id: 'macro-captionX-field' },
    tipOffset: { id: 'macro-tipOffset-field' },
    endStroke: { id: 'macro-endStroke-field' },
    reverseView: { id: 'macro-reverseView-field' },
    caption: { id: 'macro-caption-field' },
    connectors: { id: 'macro-connectors-field' },
    broken: { id: 'macro-broken-field' },
    ry: { id: 'macro-ry-field' },
    rx: { id: 'macro-rx-field' },
    outline: { id: 'macro-outline-field' },
    shelfSide: { id: 'macro-shelfSide-field' },
    shelfSize: { id: 'macro-shelfSize-field' },
    tipScale: { id: 'macro-tipScale-field' },
    tipWidth: { id: 'macro-tipWidth-field' },
    tipLength: { id: 'macro-tipLength-field' },
    headStyle: { id: 'macro-headStyle-field' },
    markHeight: { id: 'macro-markHeight-field' },
    mark: { id: 'macro-mark-field' },
    point: { id: 'coordinate-field' },
    axes: { id: 'centerlines-field', flags: { centerlines: false } },
    infinite: { id: 'infinite-field', flags: { infinite: false } },
    length: { id: 'value-field', label: 'Length', unit: 'length', initial: 10 },
    parallel: { id: 'parallel-offset-field', defaults: { 'parallel-offset': '' } },
    both: { id: 'parallel-both-field', flags: { 'parallel-both': false } },
    radius: { id: 'value-field', label: 'Radius', unit: 'length', initial: 10 },
    start: { id: 'angle-field', unit: 'angle', labelId: 'angle-label', label: 'Start angle', angle: 0 },
    sweep: { id: 'sweep-field', defaults: { sweep: 90 } },
    side: { id: 'arc-side-field', defaults: { 'arc-side': 1 } },
    sides: { id: 'count-field', labelId: 'count-label', minimum: 3, label: 'Sides', count: 6 },
    close: { id: 'closePoly' },
    keep: { id: 'copy-field', flags: { copy: false } },
    copy: { id: 'copy-field', flags: { copy: true } },
    angle: { id: 'value-field', label: 'Angle', unit: 'angle', initial: 90 },
    factor: { id: 'value-field', label: 'Factor', initial: 2 },
    trim: { id: 'trim-both-field', flags: { 'trim-both': false } },
    fillet: { id: 'value-field', label: 'Radius', unit: 'length', initial: 3 },
    setback: { id: 'value-field', label: 'Setback', unit: 'length', initial: 3 },
    distance: { id: 'value-field', label: 'Distance', unit: 'length', initial: 3 },
    offsetSide: { id: 'offset-side-field', defaults: { 'offset-side': 'left' } },
    right: { id: 'offset-right-field', lengths: { 'offset-right-distance': 3 } },
    corners: { id: 'offset-corner-field', defaults: { 'offset-corner': 'cut' } },
    rows: { id: 'rows-field', defaults: { rows: 2 } },
    columns: { id: 'count-field', labelId: 'count-label', minimum: 1, label: 'Columns', count: 2 },
    dx: { id: 'spacing-x-field', lengths: { 'spacing-x': 10 } },
    dy: { id: 'spacing-y-field', lengths: { 'spacing-y': 10 } },
    count: { id: 'count-field', labelId: 'count-label', minimum: 2, label: 'Items', count: 6 },
    cx: { id: 'center-x-field', lengths: { 'center-x': 0 } },
    cy: { id: 'center-y-field', lengths: { 'center-y': 0 } },
    revolution: { id: 'sweep-field', defaults: { sweep: 360 } },
    rotate: { id: 'rotate-items-field', flags: { 'rotate-items': true } },
    spacing: { id: 'value-field', label: 'Spacing', unit: 'length', initial: 3 },
    hatchAngle: { id: 'angle-field', unit: 'angle', labelId: 'angle-label', label: 'Angle', angle: 45 },
    solid: { id: 'solid-field', flags: { solid: false } },
    height: { id: 'value-field', label: 'Text height', unit: 'length' },
    projection: { id: 'dimension-projection-field' },
    dimensionKind: { id: 'dimension-kind-field' },
    style: { id: 'dimension-style-fields' },
    options: { id: 'tolerance-setup' },
    measure: { id: 'measure-kind-field', defaults: { 'measure-kind': 'distance' } },
} satisfies Record<string, Field>;
type FieldList = (keyof typeof fields)[];
export const commandFieldElements = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.id]));
/** @type {FieldList} */
const dimension: FieldList = ['dimensionKind', 'point', 'options'];
/** @type {FieldList} */
const axisLine: FieldList = ['point', 'infinite'];
/** @type {FieldList} */
const reference: FieldList = ['point', 'length', 'infinite'];
/** @type {Record<string,FieldList>} */
export const commandFields: Record<string, FieldList> = {
    'Center lines': [],
    Select: [],
    Delete: [],
    Line: axisLine,
    Horizontal: axisLine,
    Vertical: axisLine,
    'Parallel line': [...reference, 'parallel', 'both'],
    'Perpendicular line': reference,
    'Tangent line': reference,
    Polyline: ['point', 'close'],
    Rectangle: ['point'],
    'Rectangle from center': ['point', 'axes'],
    'Regular polygon': ['point', 'sides', 'axes'],
    Circle: ['point', 'axes'],
    'Circle 2 points': ['point', 'axes'],
    'Circle 3 points': ['point', 'axes'],
    'Arc 3 points': ['point'],
    'Arc 2 points + R': ['point', 'radius', 'side'],
    'Arc angles': ['point', 'radius', 'start', 'sweep'],
    Ellipse: ['point'],
    Spline: ['point'],
    Point: ['point'],
    Move: ['point', 'keep'],
    Rotate: ['point', 'angle', 'keep'],
    Scale: ['point', 'factor', 'keep'],
    Mirror: ['point', 'copy'],
    Offset: ['distance', 'copy', 'offsetSide', 'right', 'corners', 'point'],
    Trim: ['trim', 'point'],
    Extend: ['point'],
    'Trim segment': ['point'],
    'Break element': ['point'],
    Join: [],
    Fillet: ['fillet', 'point'],
    Chamfer: ['setback', 'point'],
    'Rectangular Array': ['rows', 'columns', 'dx', 'dy', 'point'],
    'Circular Array': ['cx', 'cy', 'revolution', 'count', 'rotate', 'point'],
    'Surface Finish': ['point'],
    Datum: ['point'],
    'Geometric Tolerance': ['point'],
    Text: ['point'],
    Hatch: ['point'],
    Detail: [
        'headStyle',
        'elbowX',
        'elbowY',
        'draftAngle',
        'draftColor',
        'draftWeight',
        'mark',
        'outline',
        'rx',
        'ry',
        'markHeight',
        'shelfSize',
        'shelfSide',
        'point',
    ],
    View: [
        'draftAngle',
        'draftColor',
        'draftWeight',
        'mark',
        'markHeight',
        'headStyle',
        'tipLength',
        'tipWidth',
        'tipScale',
        'reverseView',
        'point',
    ],
    Section: [
        'verticesInput',
        'draftAngle',
        'draftColor',
        'draftWeight',
        'mark',
        'markHeight',
        'broken',
        'connectors',
        'reverseView',
        'caption',
        'captionX',
        'captionY',
        'endStroke',
        'tipOffset',
        'headStyle',
        'tipLength',
        'tipWidth',
        'tipScale',
        'point',
    ],
    Thread: [
        'draftAngle',
        'threadKind',
        'diameter',
        'pitch',
        'representation',
        'threadLength',
        'drill',
        'depth',
        'chamfer',
        'showSizes',
        'markHeight',
        'point',
    ],
    Position: [
        'anchorX',
        'anchorY',
        'elbowX',
        'elbowY',
        'draftAngle',
        'draftColor',
        'draftWeight',
        'mark',
        'markHeight',
        'headStyle',
        'tipLength',
        'tipWidth',
        'tipScale',
        'shelfSize',
        'shelfSide',
        'point',
    ],
    Leader: ['point'],
    Measure: ['measure', 'point'],
    [CLIPBOARD_MODES.copy]: ['point'],
    [CLIPBOARD_MODES.cut]: ['point'],
    [CLIPBOARD_MODES.paste]: ['point'],
    'Reposition dimension': ['point'],
    Dimension: dimension,
    'Linear dimension': dimension,
    'Aligned dimension': dimension,
    'Horizontal dimension': dimension,
    'Vertical dimension': dimension,
    'Diameter dimension': dimension,
    'Radius dimension': dimension,
    'Angular dimension': dimension,
    'Three-point dimension': dimension,
};

/** @param {{toolbar:Toolbar, measurements:Measurements, onSync?: () => void}} deps */
export function createToolPanel({
    toolbar,
    measurements,
    onSync = () => {},
}: {
    toolbar: Toolbar;
    measurements: Measurements;
    onSync?: () => void;
}) {
    const panel = element('command-parameters');
    panel.hidden = false;
    const ids = new Set(Object.values(fields).map((field) => field.id));
    const flags = ['copy', 'solid', 'trim-both', 'rotate-items', 'infinite', 'parallel-both', 'centerlines'] as const;
    /** @type {Map<string,boolean>} */
    const remembered: Map<string, boolean> = new Map();
    let active = '';
    /** @type {FieldList} */
    let order: FieldList = [];
    /** @param {string} id */
    const key = (id: string) => 'cadcam.drawing.options.' + active + '.' + id;
    for (const id of flags) {
        const control = element(id);
        control.addEventListener('change', () => {
            dependencies();
            const checked = Boolean(control.checked);
            remembered.set(key(id), checked);
            try {
                globalThis.localStorage?.setItem(key(id), String(checked));
            } catch {
                /* Session values remain available. */
            }
        });
    }

    /** @param {Field} field */
    function reset(field: Field) {
        for (const id of flags) {
            const initial = field.flags?.[id];
            if (initial === undefined) continue;
            const control = element(id);
            let checked = remembered.get(key(id));
            if (checked === undefined)
                try {
                    const stored = globalThis.localStorage?.getItem(key(id));
                    if (stored === 'true' || stored === 'false') checked = stored === 'true';
                } catch {
                    /* Webview storage can be disabled. */
                }
            control.checked = checked ?? initial;
        }
        for (const [id, value] of Object.entries(field.defaults ?? {})) inputField(id).value = String(value);
        const lengths = field.lengths ?? {};
        for (const id of Object.keys(lengths) as (keyof typeof lengths)[]) {
            const mm = lengths[id];
            if (mm !== undefined) measurements.setLengthField(id, measurements.mmToModel(mm));
        }
        if (field.initial !== undefined) {
            if (field.unit === 'length') measurements.setLengthField('value', measurements.mmToModel(field.initial));
            else element('value').value = String(field.initial);
        }
        if (field.angle !== undefined) element('value2').value = String(field.angle);
        if (field.count !== undefined) {
            element('count').value = String(field.count);
            element('count').min = String(field.minimum);
        }
    }
    function updateLabels() {
        for (const name of order) {
            /** @type {Field} */
            const field: Field = fields[name];
            if (!field.label) continue;
            const units = { length: measurements.displayUnit, angle: '°' };
            element(field.labelId ?? 'valueLabel').textContent = L(field.label);
            if (field.id === 'value-field') element('value-unit').textContent = field.unit ? units[field.unit] : '';
        }
    }
    /** @type {Record<string,string>} */
    const origins: Record<string, string> = {
        Line: 'Start',
        Horizontal: 'Start',
        Vertical: 'Start',
        Rectangle: 'Corner',
        Circle: 'Center',
        'Rectangle from center': 'Center',
        'Regular polygon': 'Center',
        'Arc angles': 'Center',
        Rotate: 'Pivot',
        Scale: 'Pivot',
        Polyline: 'Vertex',
        Point: 'Point',
    };
    /** @param {import('../../types.js').Point2} point */
    function showOrigin(point: import('../../types.js').Point2) {
        if (origins[active] !== 'Start') return;
        const scale = measurements.factor();
        element('coordinate').value = String(fieldValue(point[0] * scale));
        element('coordinate-y').value = String(fieldValue(point[1] * scale));
    }
    let previous = '';
    /** @param {number} count */
    function updateCoordinates(count: number) {
        if (!order.includes('point')) return;
        let prefix = origins[active] ?? '';
        if (count && prefix === 'Start') prefix = 'End';
        else if (count && prefix !== 'Vertex') prefix = '';
        const label = prefix ? L(prefix) + ' ' : '';
        if (previous === label) return;
        if (prefix === 'End') {
            element('coordinate').value = '';
            element('coordinate-y').value = '';
        }
        previous = label;
        element('coordinate-x-label').textContent = label + 'X';
        element('coordinate-y-label').textContent = label + 'Y';
    }
    function dependencies() {
        if (order.includes('ry')) element('macro-ry-field').hidden = element('macro-outline').value !== 'oval';
        if (order.includes('drill')) {
            element('macro-drill-field').hidden = element('macro-threadKind').value === 'external';
            element('macro-depth-field').hidden = element('macro-threadKind').value !== 'blind';
        }
        if (order.includes('captionX'))
            for (const id of ['macro-captionX-field', 'macro-captionY-field'])
                element(id).hidden = !element('macro-caption').checked;
        if (order.includes('length')) element('value-field').hidden = element('infinite').checked;
        element('offset-right-field').hidden = !order.includes('right') || element('offset-side').value !== 'both';
    }

    for (const id of ['macro-outline', 'macro-threadKind', 'macro-caption'])
        element(id).addEventListener('change', dependencies);
    element('offset-side').addEventListener('change', dependencies);
    /** @param {string} mode */
    function sync(mode: string) {
        toolbar.setActiveMode(mode);
        element('mode').textContent = mode === 'Section' ? L('Section designation') : L(mode);
        const creationPanel = CREATION_PANEL_MODES.has(mode);
        panel.hidden = creationPanel;
        if (panel.style) panel.style.display = creationPanel ? 'none' : '';
        if (active !== mode) {
            active = mode;
            element('infinite').checked = false;
            order = commandFields[mode] ?? [];
            if (order.includes('dimensionKind')) {
                (element('dimension-kind') as HTMLSelectElement).value = mode;
                if (mode !== 'Dimension') element('dimension-projection').value = 'auto';
            }
            element('coordinate').value = '';
            element('coordinate-y').value = '';
            for (const id of ids) element(id).hidden = true;
            for (const name of order) {
                /** @type {Field} */
                const field: Field = fields[name];
                const node = element(field.id);
                reset(field);
                node.hidden = false;
                panel.append(node);
            }
            for (const id of ['apply', 'command-cancel']) {
                const button = element(id);
                button.hidden = mode === 'Select';
                panel.append(button);
            }
        }
        dependencies();
        updateLabels();
        onSync();
    }
    return { sync, updateLabels, updateCoordinates, showOrigin };
}
