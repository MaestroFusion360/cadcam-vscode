import { camCheckbox } from './checkbox.js';
import { camLabel, camParameterGroupOrder, camParameterInfo, camParameterChoices } from './cam-parameters.js';
type CamParameterGroupId = import('./cam-parameters.js').CamParameterGroupId;

type Row = import('../cnc/cnc-viewer.js').CncTrace['operations'][number];
type Value = import('../../../../types/protocol/preview.js').CamValue;

export function renderOperationFields(
    body: HTMLElement,
    row: Row,
    properties: Record<string, unknown>,
    fieldLabels: Map<string, HTMLLabelElement>,
    bindTool: (picker: HTMLSelectElement, turning: boolean) => void,
    rememberEdit: (id: string, key: string, value: Value) => void,
) {
    const fields: {
        key: string;
        value: number | boolean | string;
        group: CamParameterGroupId;
        label: string;
        order: number;
        index: number;
        readOnly: boolean;
    }[] = [];
    const turning = row.kind.startsWith('turn_');
    const captions = new Map<string, HTMLElement>();
    if (
        turning &&
        properties.insert &&
        typeof properties.insert === 'object' &&
        'number' in properties.insert &&
        typeof properties.insert.number === 'number'
    )
        fields.push({
            key: 'tool',
            value: properties.insert.number,
            ...camParameterInfo('tool', row.kind, properties),
            index: -1,
            readOnly: true,
        });
    let fieldIndex = 0;
    for (const [key, value] of Object.entries(properties)) {
        if (key === 'tool') {
            if (turning && fields.some((field) => field.key === 'tool')) continue;
            if (typeof value !== 'number' && typeof value !== 'string') continue;
            fields.push({
                key,
                value,
                ...camParameterInfo(key, row.kind, properties),
                index: fieldIndex++,
                readOnly: true,
            });
            continue;
        }
        if (typeof value !== 'number' && typeof value !== 'boolean' && typeof value !== 'string') continue;
        if (key === 'program_number') continue;
        // These strings identify the operation or its machine; they are
        // not editable operation parameters.
        if (typeof value === 'string' && ['kind', 'type', 'machine'].includes(key)) continue;
        fields.push({
            key,
            value,
            ...camParameterInfo(key, row.kind, properties),
            index: fieldIndex++,
            readOnly: false,
        });
    }
    if (fields.length) {
        const form = document.createElement('div');
        form.className = 'cam-parameter-fields';
        for (const group of camParameterGroupOrder) {
            const groupFields = fields
                .filter((field) => field.group === group.id)
                .sort((first, second) => first.order - second.order || first.index - second.index);
            if (!groupFields.length) continue;
            const section = document.createElement('section');
            section.className = 'cam-parameter-group';
            const groupTitle = document.createElement('h3');
            groupTitle.className = 'cam-parameter-group-title';
            groupTitle.textContent = camLabel(group.labelKey, group.fallback);
            section.append(groupTitle);
            for (const field of groupFields) {
                const label = document.createElement('label');
                label.className = 'cam-parameter-field';
                label.dataset.parameterKey = field.key;
                const editKey = turning && field.key === 'tool' ? 'insert' : field.key;
                fieldLabels.set(editKey, label);
                const caption = document.createElement('span');
                caption.className = 'cam-parameter-name';
                caption.textContent = field.label;
                captions.set(field.key, caption);
                if (field.readOnly) {
                    label.classList.add('cam-parameter-tool');
                    const picker = document.createElement('select');
                    const option = document.createElement('option');
                    option.value = String(field.value);
                    picker.append(option);
                    picker.value = option.value;
                    picker.dataset.turning = String(turning);

                    picker.onchange = () =>
                        rememberEdit(
                            row.id,
                            turning ? 'insert' : 'tool',
                            turning ? { number: Number(picker.value) } : Number(picker.value),
                        );
                    bindTool(picker, turning);
                    label.append(caption, picker);
                } else if (typeof field.value === 'boolean') {
                    const input = document.createElement('input');
                    label.classList.add('cam-parameter-boolean');
                    input.type = 'checkbox';
                    input.className = 'cam-checkbox';
                    input.checked = field.value === true;
                    const control = camCheckbox(input);
                    label.append(caption, control);
                    input.onchange = () => {
                        rememberEdit(row.id, field.key, input.checked);
                    };
                } else if (typeof field.value === 'string') {
                    label.classList.add('cam-parameter-wide');
                    const choices = camParameterChoices(field.key, row.kind);
                    if (choices) {
                        const select = document.createElement('select');
                        select.value = field.value;
                        for (const choice of choices.includes(field.value) ? choices : [...choices, field.value]) {
                            const option = document.createElement('option');
                            option.value = choice;
                            option.textContent = choice;
                            select.append(option);
                        }
                        select.value = field.value;
                        select.onchange = () => {
                            properties[field.key] = select.value;
                            const dependent =
                                field.key === 'feed_mode' ? 'feed' : field.key === 'spindle_mode' ? 'speed' : undefined;
                            if (dependent) {
                                const label = captions.get(dependent);
                                if (label) label.textContent = camParameterInfo(dependent, row.kind, properties).label;
                            }
                            rememberEdit(row.id, field.key, select.value);
                        };
                        label.append(caption, select);
                    } else {
                        const input = document.createElement('input');
                        input.type = 'text';
                        input.className = 'cam-text';
                        input.value = field.value;
                        label.append(caption, input);
                        input.onchange = () => rememberEdit(row.id, field.key, input.value);
                    }
                } else {
                    const input = document.createElement('input');
                    input.type = 'number';
                    input.className = 'cam-number';
                    input.value = String(field.value);
                    input.step = 'any';
                    input.required = true;
                    input.onkeydown = (event) => {
                        if (event.key === 'Enter') {
                            event.preventDefault();
                            if (input.reportValidity()) input.blur();
                        } else if (event.key === 'Escape' && input.value !== String(field.value)) {
                            event.stopPropagation();
                            event.preventDefault();
                            input.value = String(field.value);
                        }
                    };
                    label.append(caption, input);
                    input.onchange = () => {
                        const next = input.valueAsNumber;
                        if (!Number.isFinite(next)) {
                            input.reportValidity();
                            input.value = String(field.value);
                            return;
                        }
                        field.value = next;
                        rememberEdit(row.id, field.key, next);
                    };
                }
                section.append(label);
            }
            form.append(section);
        }
        body.append(form);
    }
}
