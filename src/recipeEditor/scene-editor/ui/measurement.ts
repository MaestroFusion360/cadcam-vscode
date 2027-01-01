import { element } from '../../shared/core/dom.js';

type Values = Record<string, unknown>;
type Hole = { subtype?: string; diameter?: number; depth?: number; through?: boolean; totalDepth?: number };
export type MeasurementResult = { measurement?: Values; properties?: Values; holes?: Hole[] };

const comparison = [
    ['distance', 'Distance', 'mm'],
    ['normal_distance', 'Normal distance', 'mm'],
    ['center_distance', 'Center distance', 'mm'],
    ['angle', 'Angle', '°'],
    ['supplementary_angle', 'Supplementary angle', '°'],
    ['delta', 'Δ X / Y / Z', 'mm'],
];
const properties = [
    ['area', 'Area', 'mm²'],
    ['length', 'Length', 'mm'],
    ['diameter', 'Diameter', 'mm'],
    ['radius', 'Radius', 'mm'],
    ['major_diameter', 'Major diameter', 'mm'],
    ['minor_diameter', 'Minor diameter', 'mm'],
    ['major_radius', 'Major radius', 'mm'],
    ['minor_radius', 'Minor radius', 'mm'],
    ['semi_angle', 'Half angle', '°'],
    ['normal', 'Normal', ''],
    ['direction', 'Direction', ''],
    ['axis', 'Axis', ''],
    ['axis_origin', 'Axis origin', 'mm'],
    ['center', 'Center point', 'mm'],
    ['apex', 'Apex', 'mm'],
    ['point', 'Point', 'mm'],
];

/** @param {MeasurementResult} result @param {import('../types.js').SceneAction} action @param {import('../../types.js').Label} L */
export function showMeasurement(
    result: MeasurementResult,
    action: import('../types.js').SceneAction,
    L: import('../../types.js').Label,
) {
    const container = element('measurement-values');
    container.replaceChildren();
    const numbers = new Intl.NumberFormat(document.documentElement.lang || 'en', {
        maximumSignificantDigits: 10,
        useGrouping: false,
    });
    /** @param {number} n */
    const format = (n: number) => numbers.format(n === 0 ? 0 : n);
    /** @param {Values} values @param {string[][]} fields */
    function rows(values: Values, fields: string[][]) {
        const list = document.createElement('dl');
        for (const [key, label, unit] of fields) {
            const value = values[key];
            const text =
                typeof value === 'number' && Number.isFinite(value)
                    ? format(value)
                    : Array.isArray(value) && value.length === 3 && value.every(Number.isFinite)
                      ? value.map(format).join('  ·  ')
                      : '';
            if (!text) continue;
            const name = document.createElement('dt');
            name.textContent = key === 'delta' ? label : L(label);
            const data = document.createElement('dd');
            data.textContent = text + (unit === '°' ? unit : unit ? ' ' + L(unit) : '');
            list.append(name, data);
        }
        if (list.childElementCount) container.append(list);
    }
    const pair = result.measurement;
    if (pair) rows(pair, comparison);
    for (const key of ['first', 'second'] as const) {
        const reference = action[key];
        if (!reference) continue;
        const title = document.createElement('h3');
        title.textContent = [
            reference.object,
            L(reference.kind === 'face' ? 'Face' : 'Edge') + ' ' + reference.index,
        ].join(' · ');
        container.append(title);
        const values = pair?.[key + '_properties'] ?? result.properties;
        rows(
            { ...(values && typeof values === 'object' ? values : {}), ...(pair && { point: pair[key] }) },
            properties,
        );
    }
    for (const hole of result.holes ?? []) {
        const title = document.createElement('h3');
        const kind =
            hole.subtype === 'through'
                ? L('Through hole')
                : hole.subtype === 'stepped'
                  ? L('Stepped hole')
                  : hole.subtype
                    ? L('Blind')
                    : '';
        title.textContent = L('Hole') + (kind ? ' · ' + kind : '');
        container.append(title);
        rows({ diameter: hole.diameter, depth: hole.depth }, [
            ['diameter', 'Diameter', 'mm'],
            ['depth', 'Hole depth', 'mm'],
        ]);
    }
    const dialog = element('measurement-dialog');
    // Non-modal: the first pick shows its properties, while the canvas stays
    // available for choosing a second face/edge for distance measurement.
    if (!dialog.open) dialog.show();
}
