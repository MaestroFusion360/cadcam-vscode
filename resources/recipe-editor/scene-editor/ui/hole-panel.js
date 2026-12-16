// @ts-check
/** @import {FieldRenderer, SceneAction} from '../types.js' */
import catalog from '../scene/threads.json' with { type: 'json' };

// Snapshot of MiniCAD app/resources/standards/threads.json. Alternate
// pitches without a drill are deliberately excluded, just as in holes_panel.
export const threads = catalog.threads.flatMap(({ diameter_mm: diameter, main, fine, fine2, superfine }) =>
    [main, fine, fine2, superfine]
        .filter((variant) => variant?.hole_mm)
        .map(({ pitch_mm: pitch, hole_mm: drill }) => ({
            diameter,
            pitch,
            drill,
            label: `M${diameter} × ${pitch}`,
        })),
);

const extraFields = {
    simple: [],
    chamfer: ['chamfer_width', 'chamfer_angle'],
    counterbore: ['head_diameter', 'head_depth'],
    countersink: ['head_diameter', 'head_angle'],
};

/**
 * @param {HTMLElement} section
 * @param {SceneAction} action
 * @param {(key:string,value:unknown)=>void} change
 * @param {import('../../../../src/opCatalogTypes.js').OperationDef} definition
 * @param {FieldRenderer} fields
 * @param {import('../../types.js').Label} L
 */
export function renderHolePanel(section, action, change, definition, fields, L) {
    const specs = new Map(definition.fields.map((field) => [field.key, field]));
    function input(key) {
        const spec = specs.get(key);
        return fields.renderField(spec, action[key], (value) => change(key, value));
    }
    function choice(key, label, options, current, update) {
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
    function setKind(next) {
        change('kind', next);
        for (const key of new Set(Object.values(extraFields).flat())) {
            if (!extraFields[next].includes(key) && action[key] !== undefined) change(key, undefined);
        }
        extras.replaceChildren(...extraFields[next].map(input));
    }
    section.append(input('offsets'));
    const thread = /** @type {{diameter:number,pitch:number}|undefined} */ (action.thread);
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
                type.querySelector('select').value = 'chamfer';
                setKind('chamfer');
            }
        },
    );
    const diameter = slot();
    function drawDiameter(preset, custom = false) {
        const row = input('diameter');
        diameter.replaceChildren(row);
        if (preset) {
            const control = row.querySelector('input');
            control.readOnly = true;
            control.value = String(preset.drill);
            row.querySelector('label').textContent = L('Drill diameter (mm)');
        }
        if (custom)
            diameter.append(
                fields.hint(L('Enter the drill diameter. Only the bore is saved, without a thread designation.')),
            );
    }
    drawDiameter(initial);
    const extras = slot();
    extras.replaceChildren(...(extraFields[kind] ?? []).map(input));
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
            depth.querySelector('input').value = '';
            tip.querySelector('select').value = '118';
            customAngle.replaceChildren();
        }
    }
    updateDepth();
}
