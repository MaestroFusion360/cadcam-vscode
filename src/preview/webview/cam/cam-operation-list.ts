import { camCheckbox } from './checkbox.js';
import { toolLabel } from './cam-project.js';
import {
    camLabel,
    camParameterName,
    camParameterGroupOrder,
    camParameterInfo,
    camParameterChoices,
} from './cam-parameters.js';
type CamParameterGroupId = import('./cam-parameters.js').CamParameterGroupId;

export function createOperationList(
    panel: HTMLElement,
    {
        rows,
        checked,
        expanded,
        pendingEdits,
        resources,
        requestTools,
        selectionChanged,
        rememberEdit,
        canReorder,
        moveOperation,
    }: {
        rows: import('../cnc/cnc-viewer.js').CncTrace['operations'];
        checked: Set<string>;
        expanded: Set<string>;
        pendingEdits: Map<string, import('../../../../types/protocol/preview.js').CamFields>;
        resources: ReturnType<typeof import('./cam-project.js').projectForms>;
        requestTools: () => void;
        selectionChanged: () => void;
        rememberEdit: (
            id: string,
            key: string,
            value: import('../../../../types/protocol/preview.js').CamValue,
        ) => void;
        canReorder: () => boolean;
        moveOperation: (sourceId: string, targetId: string, after: boolean) => void;
    },
) {
    const elements: Map<string, HTMLElement> = new Map();
    const operationChecks: Map<string, HTMLInputElement> = new Map();
    const updateStates: Map<string, (stale: boolean) => void> = new Map();
    const toolPickers: HTMLSelectElement[] = [];
    const dragHandles: HTMLElement[] = [];
    let draggedId: string | undefined;
    let dropTarget: HTMLElement | undefined;
    function clearDropTarget() {
        dropTarget?.classList.remove('cam-drop-before', 'cam-drop-after');
        dropTarget = undefined;
    }
    function endDrag() {
        if (draggedId !== undefined) elements.get(draggedId)?.classList.remove('cam-operation-dragging');
        draggedId = undefined;
        clearDropTarget();
    }
    function bindDrag(handle: HTMLElement, id: string) {
        handle.draggable = canReorder();
        dragHandles.push(handle);
        handle.ondragstart = (event) => {
            if (!canReorder() || !event.dataTransfer) {
                event.preventDefault();
                return;
            }
            endDrag();
            draggedId = id;
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-cadcam-operation', id);
            elements.get(id)?.classList.add('cam-operation-dragging');
        };
        handle.ondragend = endDrag;
    }
    function fillTools(picker: HTMLSelectElement, turning: boolean) {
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
    const closers: Map<string, () => void> = new Map();
    const list = document.createElement('div');
    list.className = 'cam-operation-list';
    panel.append(list);
    function renderOperations() {
        endDrag();
        elements.clear();
        closers.clear();
        operationChecks.clear();
        updateStates.clear();
        toolPickers.length = 0;
        dragHandles.length = 0;
        list.replaceChildren();
        for (const row of rows) {
            const details = document.createElement('section');
            details.className = 'cam-operation';
            const summary = document.createElement('div');
            summary.className = 'cam-operation-summary';
            const grip = document.createElement('span');
            grip.className = 'codicon codicon-gripper cam-operation-grip';
            grip.title = camLabel('project.Drag to reorder', 'Drag to reorder');
            grip.setAttribute('aria-hidden', 'true');
            bindDrag(grip, row.id);
            summary.append(grip);
            const isAfter = (event: DragEvent) => {
                const bounds = summary.getBoundingClientRect();
                return event.clientY >= bounds.top + bounds.height / 2;
            };
            summary.ondragover = (event) => {
                if (draggedId === undefined || !canReorder()) return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
                clearDropTarget();
                if (draggedId === row.id) return;
                dropTarget = summary;
                summary.classList.add(isAfter(event) ? 'cam-drop-after' : 'cam-drop-before');
            };
            summary.ondragleave = (event) => {
                if (dropTarget === summary && !summary.contains(event.relatedTarget as Node | null)) clearDropTarget();
            };
            summary.ondrop = (event) => {
                if (draggedId === undefined || !canReorder()) return;
                event.preventDefault();
                const sourceId = draggedId;
                endDrag();
                moveOperation(sourceId, row.id, isAfter(event));
            };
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
            const checkControl = camCheckbox(checkbox);
            const text = document.createElement('span');
            text.className = 'cam-operation-text';
            bindDrag(text, row.id);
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
            const stateElement = document.createElement('span');
            stateElement.className = 'cam-operation-state';
            stateElement.setAttribute('role', 'img');
            updateStates.set(row.id, (stale) => {
                const state = stale && row.state === 'current' ? 'stale' : row.state;
                const label = document.body.dataset['camState' + state[0].toUpperCase() + state.slice(1)] ?? state;
                summary.classList.toggle('cam-operation-current', state === 'current');
                summary.classList.toggle('cam-operation-stale', state === 'stale');
                summary.classList.toggle('cam-operation-missing', state === 'missing');
                summary.classList.toggle('cam-operation-unsupported', state === 'unsupported');
                stateElement.title = label;
                stateElement.setAttribute('aria-label', label);
            });
            summary.append(stateElement);
            summary.append(expand);
            details.append(summary);
            const body = document.createElement('div');
            body.className = 'cam-operation-body';
            body.hidden = !expanded.has(row.id);
            const current = { ...row.parameters, ...pendingEdits.get(row.id) };
            const properties = {
                ...current.common,
                ...current.specific,
                ...current,
                ...pendingEdits.get(row.id),
            } as Record<string, unknown>;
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
            const toggle = (open: boolean) => {
                body.hidden = !open;
                if (open) expanded.add(row.id);
                else expanded.delete(row.id);
                expand.setAttribute('aria-expanded', String(open));
            };
            closers.set(row.id, () => toggle(false));
            if (body.childElementCount) {
                body.onkeydown = (event) => {
                    if (event.key === 'Escape') {
                        event.preventDefault();
                        toggle(false);
                        expand.focus();
                    }
                };
                details.append(body);
            } else expand.disabled = true;
            expand.onclick = () => {
                const open = body.hidden;
                for (const closeDialog of closers.values()) closeDialog();
                toggle(open);
            };
            elements.set(row.id, details);
            list.append(details);
        }
    }

    function refresh(stale: Set<string>) {
        const enabled = canReorder();
        if (!enabled) endDrag();
        for (const handle of dragHandles) handle.draggable = enabled;
        for (const [id, checkbox] of operationChecks) {
            updateStates.get(id)?.(stale.has(id));
            checkbox.checked = checked.has(id);
            elements.get(id)?.classList.toggle('cam-operation-selected', checkbox.checked);
        }
        for (const picker of toolPickers) fillTools(picker, picker.dataset.turning === 'true');
    }
    function reorder() {
        for (const row of rows) list.append(elements.get(row.id) as HTMLElement);
    }
    return { render: renderOperations, refresh, reorder };
}
