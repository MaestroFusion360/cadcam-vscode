import type { FieldRenderer, SceneAction } from '../types.js';
import catalog from '../../shared/data/threads.json' with { type: 'json' };

type ThreadPreset = { diameter: number; pitch: number; drill: number; label: string };
type HoleKind = 'simple' | 'chamfer' | 'counterbore' | 'countersink';

// Snapshot of MiniCAD app/resources/standards/threads.json. Alternate
// pitches without a drill are deliberately excluded, just as in holes_panel.
export const threads = catalog.threads.flatMap(({ diameter_mm: diameter, main, fine, fine2, superfine }) =>
    [main, fine, fine2, superfine].flatMap((variant) =>
        variant?.hole_mm
            ? [
                  {
                      diameter,
                      pitch: variant.pitch_mm,
                      drill: variant.hole_mm,
                      label: `M${diameter} × ${variant.pitch_mm}`,
                  },
              ]
            : [],
    ),
);

/** @type {Record<HoleKind, readonly string[]>} */
const extraFields: Record<HoleKind, readonly string[]> = {
    simple: [],
    chamfer: ['chamfer_width', 'chamfer_angle'],
    counterbore: ['head_diameter', 'head_depth'],
    countersink: ['head_diameter', 'head_angle'],
};

/**
 * @param {string} kind
 * @returns {kind is HoleKind}
 */
function isHoleKind(kind: string): kind is HoleKind {
    return Object.hasOwn(extraFields, kind);
}

/**
 * @param {unknown} value
 * @returns {value is { diameter: number, pitch: number }}
 */
function isThreadReference(value: unknown): value is { diameter: number; pitch: number } {
    return (
        typeof value === 'object' &&
        value !== null &&
        'diameter' in value &&
        typeof value.diameter === 'number' &&
        'pitch' in value &&
        typeof value.pitch === 'number'
    );
}

/**
 * @param {HTMLElement} section
 * @param {SceneAction} action
 * @param {(key:string,value:unknown)=>void} change
 * @param {import('../../../../src/catalog/opCatalogTypes.js').OperationDef} definition
 * @param {FieldRenderer} fields
 * @param {import('../../types.js').Label} L
 */
export function renderHolePanel(
    section: HTMLElement,
    action: SceneAction,
    change: (key: string, value: unknown) => void,
    definition: import('../../../../src/catalog/opCatalogTypes.js').OperationDef,
    fields: FieldRenderer,
    L: import('../../types.js').Label,
) {
    const specs = new Map(definition.fields.map((field) => [field.key, field]));
    /**
     * @param {string} key
     */
    function input(key: string) {
        const spec = specs.get(key) ?? { key, label: key, kind: 'text', required: false };
        return fields.renderField(spec, action[key], (value) => change(key, value));
    }
    /**
     * @param {string} key
     * @param {string} label
     * @param {readonly (readonly string[])[]} options
     * @param {string} current
     * @param {(value: string) => void} update
     * @returns {HTMLDivElement}
     */
    function choice(
        key: string,
        label: string,
        options: readonly (readonly string[])[],
        current: string,
        update: (value: string) => void,
    ): HTMLDivElement {
        const field = fields.fieldRow(L(label), false);
        const select = fields.choiceInput(options, current, update);
        select.id = 'hole-' + key;
        field.label.htmlFor = select.id;
        field.row.append(field.label, select);
        section.append(field.row);
        return field.row;
    }
    function slot() {
        const node = document.createElement('div');
        node.className = 'scene-fields';
        section.append(node);
        return node;
    }
    const kind = String(action.kind ?? 'simple');
    const type = choice(
        'type',
        'Hole type',
        [
            ['simple', L('Plain')],
            ['chamfer', L('Entry chamfer')],
            ['counterbore', L('Counterbore')],
            ['countersink', L('Countersink')],
        ],
        kind,
        setKind,
    );
    /** @param {string} next */
    function setKind(next: string) {
        change('kind', next);
        const nextFields = isHoleKind(next) ? extraFields[next] : [];
        for (const key of new Set(Object.values(extraFields).flat())) {
            if (!nextFields.includes(key) && action[key] !== undefined) change(key, undefined);
        }
        extras.replaceChildren(...nextFields.map(input));
    }
    section.append(input('offsets'));
    const thread = isThreadReference(action.thread) ? action.thread : undefined;
    const initial = threads.find((t) => t.diameter === thread?.diameter && t.pitch === thread?.pitch);
    let plainDiameter = thread ? undefined : action.diameter;
    choice(
        'thread',
        'Thread',
        [['', L('No thread')], ...threads.map((t) => [t.label, t.label]), ['custom', L('Custom drill')]],
        initial?.label ?? '',
        (value) => {
            const preset = threads.find((t) => t.label === value);
            if (!action.thread) plainDiameter = action.diameter;
            change('thread', preset ? { diameter: preset.diameter, pitch: preset.pitch } : undefined);
            change('diameter', preset?.drill ?? plainDiameter);
            drawDiameter(preset, value === 'custom');
            if (preset && (action.kind ?? 'simple') === 'simple' && preset.diameter > preset.drill) {
                // Open the bore to the nominal thread diameter at the entry.
                change('chamfer_width', Number(((preset.diameter - preset.drill) / 2).toFixed(6)));
                change('chamfer_angle', 90);
                const typeSelect = type.querySelector('select');
                if (typeSelect) typeSelect.value = 'chamfer';
                setKind('chamfer');
            }
        },
    );
    const diameter = slot();
    /**
     * @param {ThreadPreset | undefined} preset
     * @param {boolean} [custom]
     */
    function drawDiameter(preset: ThreadPreset | undefined, custom: boolean = false) {
        const row = input('diameter');
        diameter.replaceChildren(row);
        if (preset) {
            const control = row.querySelector('input');
            if (control) {
                control.readOnly = true;
                control.value = String(preset.drill);
            }
            const label = row.querySelector('label');
            if (label) label.textContent = L('Drill diameter (mm)');
        }
        if (custom) {
            const message = fields.hint(
                L('Enter the drill diameter. Only the bore is saved, without a thread designation.'),
            );
            if (message) diameter.append(message);
        }
    }
    drawDiameter(initial);
    const extras = slot();
    extras.replaceChildren(...(isHoleKind(kind) ? extraFields[kind] : []).map(input));
    choice(
        'extent',
        'Extent',
        [
            ['blind', L('Blind')],
            ['through', L('Through all')],
        ],
        action.through ? 'through' : 'blind',
        (value) => {
            const through = value === 'through';
            change('through', through);
            if (through) {
                change('depth', undefined);
                change('drill_angle', undefined);
            }
            updateDepth();
        },
    );
    const depth = input('depth');
    section.append(depth);
    const angle = String(action.drill_angle ?? 118);
    const mode = ['118', '135'].includes(angle) ? angle : 'custom';
    const tip = choice(
        'tip',
        'Drill point',
        [
            ['118', '118°'],
            ['135', '135°'],
            ['custom', L('Custom')],
        ],
        mode,
        (value) => {
            if (value !== 'custom') change('drill_angle', Number(value));
            customAngle.replaceChildren(...(value === 'custom' ? [input('drill_angle')] : []));
        },
    );
    const customAngle = slot();
    if (mode === 'custom') customAngle.append(input('drill_angle'));
    function updateDepth() {
        depth.hidden = tip.hidden = customAngle.hidden = action.through === true;
        if (action.through) {
            const depthInput = depth.querySelector('input');
            if (depthInput) depthInput.value = '';
            const tipSelect = tip.querySelector('select');
            if (tipSelect) tipSelect.value = '118';
            customAngle.replaceChildren();
        }
    }
    updateDepth();
}
