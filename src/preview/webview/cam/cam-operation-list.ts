import { camCheckbox } from './checkbox.js';
import { toolLabel } from './cam-project.js';
import { camLabel, camParameterName } from './cam-parameters.js';
import { renderOperationFields } from './cam-operation-fields.js';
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
    const pickerVersions = new WeakMap<HTMLSelectElement, string>();
    function toolOptions(turning: boolean) {
        const options = resources.tools(turning).map((tool) => ({
            value: String(tool.number),
            label: toolLabel(tool, (text) => camLabel('project.' + text, text)),
        }));
        return { options, version: JSON.stringify(options) };
    }
    function fillTools(picker: HTMLSelectElement, catalog: ReturnType<typeof toolOptions>) {
        if (pickerVersions.get(picker) === catalog.version) return;
        pickerVersions.set(picker, catalog.version);
        const selected = picker.value;
        picker.replaceChildren();
        for (const { value, label } of catalog.options) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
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
    const updateSummaries = new Map<string, () => void>();
    const editedFields = new Map<string, Map<string, HTMLLabelElement>>();
    const toggles = new Map<string, HTMLButtonElement>();
    const closers: Map<string, () => void> = new Map();
    const list = document.createElement('div');
    list.className = 'cam-operation-list';
    panel.append(list);
    function renderOperations() {
        endDrag();
        elements.clear();
        editedFields.clear();
        updateSummaries.clear();
        toggles.clear();
        closers.clear();
        operationChecks.clear();
        updateStates.clear();
        toolPickers.length = 0;
        dragHandles.length = 0;
        list.replaceChildren();
        for (const row of rows) {
            const fieldLabels = new Map<string, HTMLLabelElement>();
            editedFields.set(row.id, fieldLabels);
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
            toggles.set(row.id, expand);
            expand.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Alt+ArrowUp Alt+ArrowDown');
            expand.title += ' · ' + camLabel('project.Alt+↑/↓ to reorder', 'Alt+↑/↓ to reorder');
            expand.onkeydown = (event) => {
                if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                    if (event.altKey) return;
                    event.preventDefault();
                    if ((event.key === 'ArrowRight') !== expanded.has(row.id)) expand.click();
                    return;
                }
                if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
                event.preventDefault();
                const direction = event.key === 'ArrowUp' ? -1 : 1;
                let index = rows.indexOf(row) + direction;
                if (event.altKey) {
                    if (!canReorder() || !rows[index]) return;
                    moveOperation(row.id, rows[index].id, direction > 0);
                    expand.focus();
                } else {
                    while (rows[index] && toggles.get(rows[index].id)?.disabled) index += direction;
                    if (rows[index]) toggles.get(rows[index].id)?.focus();
                }
            };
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
            const properties = () =>
                ({
                    ...row.parameters.common,
                    ...row.parameters.specific,
                    ...row.parameters,
                    ...pendingEdits.get(row.id),
                }) as Record<string, unknown>;
            const readout = document.createElement('span');
            readout.className = 'cam-operation-readout';
            text.append(readout);
            updateSummaries.set(row.id, () => {
                const values = properties();
                const insert = values.insert;
                const number = insert && typeof insert === 'object' && 'number' in insert ? insert.number : values.tool;
                const summary = [
                    ['T', number],
                    ['S', values.speed],
                    ['F', values.feed],
                ]
                    .filter(([, value]) => typeof value === 'number' && Number.isFinite(value))
                    .map(([prefix, value]) => String(prefix) + String(value))
                    .join('  ·  ');
                readout.textContent = summary;
                readout.hidden = !summary;
            });
            const mount = () => {
                if (body.childElementCount) return;
                renderOperationFields(
                    body,
                    row,
                    properties(),
                    fieldLabels,
                    (picker, turning) => {
                        picker.addEventListener('focus', requestTools);
                        toolPickers.push(picker);
                        fillTools(picker, toolOptions(turning));
                    },
                    rememberEdit,
                );
                syncEdits(row.id);
            };
            const toggle = (open: boolean) => {
                if (open) mount();
                body.hidden = !open;
                if (open) expanded.add(row.id);
                else expanded.delete(row.id);
                expand.setAttribute('aria-expanded', String(open));
            };
            closers.set(row.id, () => toggle(false));
            if (
                Object.entries(properties()).some(
                    ([key, v]) =>
                        (key === 'insert' && row.kind.startsWith('turn_') && !!v) ||
                        (!['kind', 'machine', 'type', 'program_number'].includes(key) &&
                            ['string', 'boolean', 'number'].includes(typeof v)),
                )
            ) {
                if (!body.hidden) mount();
                body.onkeydown = (event) => {
                    if (event.key === 'Escape') {
                        event.preventDefault();
                        toggle(false);
                        expand.focus();
                    }
                };
                details.append(body);
            } else expand.dataset.empty = 'true';
            expand.onclick = () => {
                const open = body.hidden;
                for (const id of expanded) closers.get(id)?.();
                toggle(open);
                if (open) summary.scrollIntoView?.({ block: 'nearest' });
            };
            elements.set(row.id, details);
            list.append(details);
        }
        syncEdits();
    }

    function syncEdits(id?: string) {
        const ids = id === undefined ? editedFields.keys() : [id];
        for (const key of ids) {
            updateSummaries.get(key)?.();
            const edits = pendingEdits.get(key);
            for (const [field, label] of editedFields.get(key) ?? [])
                label.classList.toggle('cam-edited', !!edits && Object.hasOwn(edits, field));
        }
    }
    function refresh(stale: Set<string>, busy: boolean) {
        for (const toggle of toggles.values()) toggle.disabled = busy || toggle.dataset.empty === 'true';
        const enabled = canReorder();
        if (!enabled) endDrag();
        for (const handle of dragHandles) handle.draggable = enabled;
        for (const [id, checkbox] of operationChecks) {
            updateStates.get(id)?.(stale.has(id));
            checkbox.checked = checked.has(id);
            elements.get(id)?.classList.toggle('cam-operation-selected', checkbox.checked);
        }
        if (toolPickers.length) {
            const milling = toolOptions(false);
            const turning = toolOptions(true);
            for (const picker of toolPickers) fillTools(picker, picker.dataset.turning === 'true' ? turning : milling);
        }
    }
    function reorder() {
        for (const row of rows) list.append(elements.get(row.id) as HTMLElement);
    }
    return { render: renderOperations, refresh, reorder, syncEdits };
}
