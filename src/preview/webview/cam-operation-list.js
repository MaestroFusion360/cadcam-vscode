import { toolLabel } from './cam-project.js';
import {
    camLabel,
    camParameterName,
    camParameterGroupOrder,
    camParameterInfo,
    camParameterChoices,
} from './cam-parameters.js';
/** @typedef {import('./cam-parameters.js').CamParameterGroupId} CamParameterGroupId */

/**
 * @param {HTMLElement} panel
 * @param {object} options
 * @param {import('./cnc-viewer.js').CncTrace['operations']} options.rows
 * @param {Set<string>} options.checked
 * @param {Set<string>} options.expanded
 * @param {Map<string, import('../../../types/protocol/preview.js').CamFields>} options.pendingEdits
 * @param {ReturnType<typeof import('./cam-project.js').projectForms>} options.resources
 * @param {()=>void} options.requestTools
 * @param {()=>void} options.selectionChanged
 * @param {(id:string,key:string,value:import('../../../types/protocol/preview.js').CamValue)=>void} options.rememberEdit
 */
export function createOperationList(
    panel,
    { rows, checked, expanded, pendingEdits, resources, requestTools, selectionChanged, rememberEdit },
) {
    /** @type {Map<string, HTMLElement>} */
    const elements = new Map();
    /** @type {Map<string, HTMLInputElement>} */
    const operationChecks = new Map();
    /** @type {HTMLSelectElement[]} */
    const toolPickers = [];
    /** @param {HTMLSelectElement} picker @param {boolean} turning */
    function fillTools(picker, turning) {
        const selected = picker.value;
        picker.replaceChildren();
        for (const tool of resources.tools(turning)) {
            const option = document.createElement('option');
            option.value = String(tool.number);
            option.textContent = toolLabel(tool, (text) => camLabel('project.' + text, text));
            picker.append(option);
        }
        if (selected && ![...picker.options].some((option) => option.value === selected)) {
            const option = document.createElement('option');
            option.value = selected;
            option.textContent = `T${selected}`;
            picker.append(option);
        }
        picker.value = selected;
    }
    const list = document.createElement('div');
    list.className = 'cam-operation-list';
    panel.append(list);
    function renderOperations() {
        elements.clear();
        operationChecks.clear();
        toolPickers.length = 0;
        list.replaceChildren();
        for (const row of rows) {
            const details = document.createElement('section');
            details.className = 'cam-operation';
            const summary = document.createElement('div');
            summary.className = `cam-operation-summary cam-operation-${row.state}`;
            const choice = document.createElement('label');
            choice.className = 'cam-operation-choice';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'cam-checkbox cam-operation-check';
            checkbox.setAttribute(
                'aria-label',
                camLabel('project.Select operation {0}', 'Select operation {0}').replace('{0}', row.name),
            );
            checkbox.onchange = () => {
                if (checkbox.checked) checked.add(row.id);
                else checked.delete(row.id);
                selectionChanged();
            };
            operationChecks.set(row.id, checkbox);
            const checkControl = document.createElement('span');
            checkControl.className = 'cam-checkbox-control cam-operation-check-control';
            const checkMark = document.createElement('span');
            checkMark.className = 'cam-checkbox-mark';
            checkMark.setAttribute('aria-hidden', 'true');
            checkControl.append(checkbox, checkMark);
            const text = document.createElement('span');
            text.className = 'cam-operation-text';
            const chevron = document.createElement('span');
            chevron.className = 'codicon codicon-chevron-right cam-operation-chevron';
            chevron.setAttribute('aria-hidden', 'true');
            const expand = document.createElement('button');
            expand.type = 'button';
            expand.className = 'cam-operation-expand';
            expand.setAttribute('aria-expanded', String(expanded.has(row.id)));
            expand.setAttribute(
                'aria-label',
                camLabel('project.Parameters for {0}', 'Parameters for {0}').replace('{0}', row.name),
            );
            expand.title = camLabel('project.Parameters', 'Parameters');
            expand.append(chevron);
            const name = document.createElement('span');
            name.className = 'cam-operation-name';
            name.textContent = row.name;
            text.append(name);
            if (row.kind) {
                const kind = document.createElement('span');
                kind.className = 'cam-operation-kind';
                const kindLabel = camLabel(`kind.${row.kind}`, camParameterName(row.kind));
                kind.textContent = kindLabel;
                kind.title = kindLabel;
                text.append(kind);
            }
            choice.append(checkControl, text);
            summary.append(choice);
            const state =
                document.body.dataset['camState' + row.state[0].toUpperCase() + row.state.slice(1)] ?? row.state;
            const stateElement = document.createElement('span');
            stateElement.className = 'cam-operation-state';
            stateElement.title = state;
            stateElement.setAttribute('role', 'img');
            stateElement.setAttribute('aria-label', state);
            summary.append(stateElement);
            summary.append(expand);
            details.append(summary);
            const body = document.createElement('div');
            body.className = 'cam-operation-body';
            body.hidden = !expanded.has(row.id);
            const current = { ...row.parameters, ...pendingEdits.get(row.id) };
            const properties = /** @type {Record<string, unknown>} */ ({
                ...current.common,
                ...current.specific,
                ...current,
                ...pendingEdits.get(row.id),
            });
            /** @type {{ key: string; value: number | boolean | string; group: CamParameterGroupId; label: string; order: number; index: number; readOnly: boolean }[]} */
            const fields = [];
            const turning = row.kind.startsWith('turn_');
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
                        const caption = document.createElement('span');
                        caption.className = 'cam-parameter-name';
                        caption.textContent = field.label;
                        if (field.readOnly) {
                            label.classList.add('cam-parameter-tool');
                            const picker = document.createElement('select');
                            const option = document.createElement('option');
                            option.value = String(field.value);
                            picker.append(option);
                            picker.value = option.value;
                            picker.dataset.turning = String(turning);
                            fillTools(picker, turning);
                            picker.addEventListener('focus', requestTools);
                            picker.onchange = () =>
                                rememberEdit(
                                    row.id,
                                    turning ? 'insert' : 'tool',
                                    turning ? { number: Number(picker.value) } : Number(picker.value),
                                );
                            toolPickers.push(picker);
                            label.append(caption, picker);
                        } else if (typeof field.value === 'boolean') {
                            const input = document.createElement('input');
                            label.classList.add('cam-parameter-boolean');
                            input.type = 'checkbox';
                            input.className = 'cam-checkbox';
                            input.checked = field.value === true;
                            const control = document.createElement('span');
                            control.className = 'cam-checkbox-control';
                            const mark = document.createElement('span');
                            mark.className = 'cam-checkbox-mark';
                            mark.setAttribute('aria-hidden', 'true');
                            control.append(input, mark);
                            label.append(caption, control);
                            input.onchange = () => {
                                rememberEdit(row.id, field.key, input.checked);
                            };
                        } else if (typeof field.value === 'string') {
                            const choices = camParameterChoices(field.key, row.kind);
                            if (choices) {
                                const select = document.createElement('select');
                                select.value = field.value;
                                for (const choice of choices.includes(field.value)
                                    ? choices
                                    : [...choices, field.value]) {
                                    const option = document.createElement('option');
                                    option.value = choice;
                                    option.textContent = choice;
                                    select.append(option);
                                }
                                select.value = field.value;
                                select.onchange = () => rememberEdit(row.id, field.key, select.value);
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
                            label.append(caption, input);
                            input.onchange = () => {
                                const next = input.valueAsNumber;
                                if (!Number.isFinite(next)) {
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
            if (body.childElementCount) details.append(body);
            else expand.disabled = true;
            expand.onclick = () => {
                body.hidden = !body.hidden;
                if (body.hidden) expanded.delete(row.id);
                else expanded.add(row.id);
                expand.setAttribute('aria-expanded', String(!body.hidden));
            };
            elements.set(row.id, details);
            list.append(details);
        }
    }

    function refresh() {
        for (const [id, checkbox] of operationChecks) {
            checkbox.checked = checked.has(id);
            elements.get(id)?.classList.toggle('cam-operation-selected', checkbox.checked);
        }
        for (const picker of toolPickers) fillTools(picker, picker.dataset.turning === 'true');
    }
    function reorder() {
        for (const row of rows) list.append(/** @type {HTMLElement} */ (elements.get(row.id)));
    }
    return { render: renderOperations, refresh, reorder };
}
