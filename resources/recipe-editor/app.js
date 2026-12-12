/* global acquireVsCodeApi */
import { addControlIcon } from './control-icons.js';

(() => {
    'use strict';

    const vscode = acquireVsCodeApi();
    for (const button of document.querySelectorAll('.app-header [data-icon]'))
        addControlIcon(button, button.dataset.icon);
    const $ = (id) => document.getElementById(id);
    const RAD = Math.PI / 180;
    const state = {
        labels: {},
        primitives: [],
        sceneActions: [],
        topologySelectors: {},
        transform: undefined,
        sceneList: 'objects',
        documentFields: { version: 1 },
        inspecting: false,
        inspectionReport: null,
        booleanEdit: null,
        recipeBase: '',
        actionsPresent: false,
        actions: [],
        objects: [],
        selected: -1,
        selection: new Set(),
        clipboard: null,
        tab: 'params',
        history: [],
        future: [],
        dirty: false,
        savedSnapshot: null,
        applyRequest: null,
        topologyRequest: null,
        topologyReport: null,
        threeUri: '',
        cubeUri: '',
        view3d: null,
        threeLoading: false,
        editSnapshot: null,
        editTimer: 0,
        nativePreview: null,
        nativePreviewRequest: null,
        requestId: 0,
        loading: true,
        paletteFocus: null,
    };
    let uid = 0;
    const nextId = (prefix) => `f-${prefix}-${(uid += 1)}`;
    let pendingConfirm = null;

    const L = (key, fallback) => state.labels[key] || fallback || key;
    const template = (key, ...args) =>
        L(key).replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match));
    const post = (value) => vscode.postMessage(value);
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const num = (value) =>
        value === '' || value === null || value === undefined
            ? undefined
            : Number.isFinite(Number(value))
              ? Number(value)
              : undefined;
    const opDef = (op) => state.sceneActions.find((item) => item.op === op);
    const primitiveDef = (id) => state.primitives.find((item) => item.id === id);
    const booleanLabels = { union: 'Union', cut: 'Subtract', intersection: 'Intersect' };
    const bodyName = (body) => typeof body?.name === 'string' ? body.name.trim() : '';
    const isBodyList = () => state.sceneList === 'objects';
    const currentList = () => (isBodyList() ? state.objects : state.actions);
    const selectedIndices = () => [...state.selection].sort((a, b) => a - b);

    function setSelection(primary, indices = [primary]) {
        state.selection = new Set(indices.filter((index) => index >= 0 && index < currentList().length));
        state.selected = state.selection.has(primary) ? primary : (selectedIndices()[0] ?? -1);
    }

    function confirmDialog(message, action) {
        pendingConfirm = action;
        $('confirm-title').textContent = message;
        $('confirm').hidden = false;
        $('confirm-cancel').focus();
    }

    function closeConfirm(run) {
        const action = pendingConfirm;
        pendingConfirm = null;
        $('confirm').hidden = true;
        if (run && action) action();
    }

    function status(text, kind = '') {
        $('status').textContent = text || '';
        $('status').className = kind;
    }

    const serialize = () => JSON.stringify({
        actions: state.actions,
        objects: state.objects,
        actionsPresent: state.actionsPresent,
    });
    const documentSnapshot = () => JSON.stringify(documentValue());

    function persistDraft() {
        if (state.loading) return;
        try {
            vscode.setState({
                version: 1,
                mode: 'scene',
                source: '',
                document: documentValue(),
                recipeBase: state.recipeBase,
                savedSnapshot: state.savedSnapshot,
            });
        } catch {
            // Draft persistence is best effort.
        }
    }

    function clearSceneResult() {
        state.nativePreview = null;
        state.topologyReport = null;
    }

    function cacheNativePreview(preview) {
        return { ...preview, scene: {
            objects: state.objects.map((object) => JSON.stringify(object)),
            actions: state.actions.map((action) => JSON.stringify(action)),
        } };
    }

    function compatiblePreview(preview) {
        const scene = preview?.scene;
        if (!scene || state.objects.length < scene.objects.length || state.actions.length < scene.actions.length ||
            !scene.objects.every((object, index) => object === JSON.stringify(state.objects[index])) ||
            !scene.actions.every((action, index) => action === JSON.stringify(state.actions[index])) ||
            !state.actions.slice(scene.actions.length).every((action) => action?.op === 'group_transform')) return null;
        return preview;
    }

    function commit(mutate, selected, preview = null, selection) {
        flushEdit();
        const previous = serialize();
        const previousPreview = state.nativePreview;
        mutate();
        clearSceneResult();
        state.nativePreview = preview ? cacheNativePreview(preview) : compatiblePreview(previousPreview);
        pushHistory(previous, Boolean(preview));
        setSelection(selected, selection);
        refreshDirty();
        persistDraft();
        renderAll();
    }

    function edit(mutate) {
        if (!state.editSnapshot) state.editSnapshot = serialize();
        const previousPreview = state.nativePreview;
        mutate();
        clearSceneResult();
        state.nativePreview = compatiblePreview(previousPreview);
        refreshDirty();
        renderList();
        renderSceneNames();
        updateButtons();
        sync3d();
        clearTimeout(state.editTimer);
        state.editTimer = setTimeout(() => {
            flushEdit();
            persistDraft();
        }, 600);
    }

    function refreshDirty() {
        state.dirty = state.savedSnapshot !== null && documentSnapshot() !== state.savedSnapshot;
        $('dirty').hidden = !state.dirty;
    }

    function updateHistory() {
        const busy = Boolean(state.nativePreviewRequest || state.applyRequest);
        $('undo').disabled = busy || !state.history.length;
        $('redo').disabled = busy || !state.future.length;
    }

    function pushHistory(previous, refreshNative = false) {
        if (!previous || previous === serialize()) return;
        state.history.push({ snapshot: previous, refreshNative });
        if (state.history.length > 100) state.history.shift();
        state.future.length = 0;
        updateHistory();
    }

    function flushEdit() {
        if (state.editTimer) {
            clearTimeout(state.editTimer);
            state.editTimer = 0;
        }
        if (state.editSnapshot) {
            pushHistory(state.editSnapshot);
            state.editSnapshot = null;
        }
    }

    function restoreHistory(from, to) {
        if (state.nativePreviewRequest || state.applyRequest) return;
        flushEdit();
        const entry = from.pop();
        if (!entry) return;
        to.push({ snapshot: serialize(), refreshNative: entry.refreshNative });
        const previousPreview = state.nativePreview;
        Object.assign(state, JSON.parse(entry.snapshot));
        clearSceneResult();
        state.nativePreview = compatiblePreview(previousPreview);
        setSelection(state.selected, selectedIndices());
        refreshDirty();
        persistDraft();
        renderAll();
        if (entry.refreshNative) {
            if (state.actions.some((action) => action?.op !== 'group_transform') ||
                state.objects.some((body) => body?.source || body?.boolean))
                requestNativePreview({ history: true });
            else status('');
        }
    }

    const undo = () => restoreHistory(state.history, state.future);
    const redo = () => restoreHistory(state.future, state.history);

    function renderAll() {
        renderList();
        renderForm();
        renderSceneNames();
        updateButtons();
        sync3d();
    }

    function renderList() {
        const bodies = isBodyList();
        const items = currentList();
        const list = $('item-list');
        list.replaceChildren();
        $('scene-list').value = state.sceneList;
        $('list-title').textContent = L(bodies ? 'Bodies' : 'Steps');
        $('add-item').textContent = `+ ${L(bodies ? 'Add body' : 'Add action')}`;
        $('item-count').textContent = String(items.length);
        $('list-empty').textContent = L(bodies ? 'No bodies yet.' : 'No operations yet.');
        $('list-empty').hidden = items.length > 0;
        items.forEach((raw, index) => {
            const item = raw && typeof raw === 'object' ? raw : {};
            const li = document.createElement('li');
            li.className = `item${state.selection.has(index) ? ' selected' : ''}`;
            li.tabIndex = 0;
            const number = document.createElement('span');
            number.className = 'item-number';
            number.textContent = String(index + 1);
            const main = document.createElement('div');
            main.className = 'item-main';
            const title = document.createElement('div');
            title.className = 'item-title';
            const summary = document.createElement('div');
            summary.className = 'item-summary';
            if (bodies) {
                title.textContent = item.name || L('Body');
                summary.textContent = sceneSummary(item);
            } else {
                const definition = opDef(item.op);
                title.textContent = item.op === 'group_transform' ? L('Transform')
                    : definition ? L(definition.label) : item.op || L('invalid object');
                summary.textContent = item.op === 'group_transform' ? (item.selection ?? []).join(', ') : item.object || '';
            }
            main.append(title, summary);
            li.append(number, main);
            li.addEventListener('click', (event) => select(index, event));
            li.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select(index, event);
                }
            });
            list.append(li);
        });
    }

    function updateButtons() {
        const selected = currentList()[state.selected];
        $('delete').disabled = !state.selection.size;
        const busy = Boolean(state.applyRequest || state.nativePreviewRequest);
        $('apply').disabled = state.loading || busy;
        $('new').disabled = $('open').disabled = $('save').disabled = busy;
        $('boolean-apply').disabled = busy || !state.booleanEdit?.tool || !state.booleanEdit?.base;
        const groupApply = $('apply-group-transform');
        if (groupApply) groupApply.disabled = busy;
        for (const id of ['boolean-operation', 'boolean-base', 'boolean-tool', 'boolean-cancel']) $(id).disabled = busy;
        const nativeReport = state.nativePreview?.scene && (
            state.actions.length !== state.nativePreview.scene.actions.length ||
            state.objects.length !== state.nativePreview.scene.objects.length
        ) ? null : state.nativePreview?.report;
        const report = state.topologyReport ?? nativeReport ?? state.inspectionReport;
        $('native-report').hidden = !report;
        $('native-report-json').textContent = report ? JSON.stringify(report, null, 2) : '';
        $('select').classList.toggle('active', !state.booleanEdit);
        $('select').setAttribute('aria-pressed', String(!state.booleanEdit));
        let title = L('Parameters');
        if (!state.inspecting && isBodyList() && state.selection.size > 1) {
            title = template('{0} bodies selected', state.selection.size);
        } else if (selected) {
            const label = isBodyList() ? selected.name || L('Body')
                : selected.op === 'group_transform' ? L('Transform')
                : opDef(selected.op)?.label ?? selected.op ?? L('invalid object');
            title = `${state.selected + 1}. ${L(label)}`;
        }
        $('editor-title').textContent = title;
        updateHistory();
    }

    function select(index, modifiers) {
        flushEdit();
        const extend = !state.inspecting && (modifiers?.altKey || modifiers?.shiftKey || modifiers?.ctrlKey || modifiers?.metaKey);
        if (extend) {
            if (index < 0) return;
            const indices = new Set(state.selection);
            if (modifiers.altKey || ((modifiers.ctrlKey || modifiers.metaKey) && indices.has(index)))
                indices.delete(index);
            else indices.add(index);
            setSelection(index, [...indices]);
        } else {
            setSelection(index);
        }
        state.topologyReport = null;
        const name = isBodyList() && bodyName(state.objects[state.selected]);
        if (name && state.booleanEdit && !state.nativePreviewRequest && booleanBodies().includes(name))
            state.booleanEdit.base = name;
        if (index >= 0) state.tab = 'params';
        renderAll();
    }

    function setTab(tab) {
        state.tab = tab;
        for (const button of document.querySelectorAll('[data-tab]')) {
            const active = button.dataset.tab === tab;
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', String(active));
        }
        for (const panel of document.querySelectorAll('[role=tabpanel]')) panel.hidden = panel.id !== `tab-${tab}`;
    }

    function renderForm() {
        setTab(state.tab);
        const form = $('form');
        form.replaceChildren();
        const item = currentList()[state.selected];
        renderBooleanPanel();
        if (!item) return;
        if (state.inspecting) renderInspectionForm(form, item);
        else if (isBodyList() && state.selection.size > 1) renderGroupTransform(form);
        else if (isBodyList()) renderSceneForm(form, item);
        else renderActionForm(form, item);
    }

    function renderGroupTransform(form) {
        if (!state.transform) return;
        const transform = { translate: [0, 0, 0] };
        const section = document.createElement('form');
        section.className = 'form-section';
        const heading = document.createElement('h3');
        heading.textContent = state.transform.label;
        section.append(heading);
        for (const field of state.transform.fields) {
            section.append(renderField(field, transform[field.key], (value) => {
                if (value === undefined) delete transform[field.key];
                else transform[field.key] = field.key === 'translate' ? value.map((part) => part ?? 0) : value;
            }));
        }
        const apply = document.createElement('button');
        apply.id = 'apply-group-transform';
        apply.type = 'submit';
        apply.className = 'primary';
        apply.textContent = L('Apply transform');
        const error = document.createElement('p');
        error.id = 'group-transform-error';
        error.className = 'status error';
        error.setAttribute('role', 'alert');
        error.hidden = true;
        section.append(apply, error);
        section.addEventListener('submit', (event) => {
            event.preventDefault();
            error.hidden = true;
            error.textContent = '';
            applyGroupTransform(transform);
        });
        form.append(section);
    }

    function showGroupTransformError(text) {
        const error = $('group-transform-error');
        if (!error) {
            status(text, 'error');
            return;
        }
        status('');
        error.textContent = text;
        error.hidden = false;
    }

    function applyGroupTransform(transform) {
        const { translate = [0, 0, 0], rotate = [], scale = 1, mirror } = transform;
        if (scale <= 0 || !Number.isFinite(scale) || rotate.some(([axis, angle]) =>
            !['X', 'Y', 'Z'].includes(axis) || !Number.isFinite(angle))) {
            showGroupTransformError(L('Enter an axis and angle for every rotation and a positive scale.'));
            return;
        }
        if (!translate.some(Boolean) && !rotate.some(([, angle]) => angle % 360) && scale === 1 && !mirror) {
            showGroupTransformError(L('Enter a group transformation.'));
            return;
        }
        const indices = selectedIndices();
        const selection = indices.map((index) => bodyName(state.objects[index]));
        const view = state.view3d;
        const bounds = view && new view.THREE.Box3();
        if (bounds) {
            const names = groupBodyNames(selection);
            for (const mesh of view.group.children) {
                if (names.has(mesh.name)) bounds.expandByObject(mesh, true);
            }
        }
        if (!bounds || bounds.isEmpty()) {
            showGroupTransformError(L('The selected bodies are not available in the 3D view.'));
            return;
        }
        const pivot = bounds.getCenter(new view.THREE.Vector3()).toArray();
        const action = {
            op: 'group_transform', selection, pivot,
            transform: { ...transform, rotate: rotate.map(([axis, angle]) => [axis, angle % 360]) },
        };
        commit(() => state.actions.push(action), state.selected, null, indices);
        status(L('Group transformed.'), 'ok');
    }

    function groupBodyNames(selection) {
        const names = new Set(selection);
        for (const body of state.nativePreview?.report?.objects ?? []) {
            if (names.has(body.assembly?.path?.[0])) names.add(body.name);
        }
        return names;
    }

    function fieldRow(labelText, required) {
        const row = document.createElement('div');
        row.className = 'field-row';
        const label = document.createElement('label');
        label.textContent = labelText + (required ? ' *' : '');
        return { row, label };
    }

    function hint(text) {
        if (!text) return undefined;
        const element = document.createElement('p');
        element.className = 'hint';
        element.textContent = text;
        return element;
    }

    function renderField(field, value, change) {
        const { row, label } = fieldRow(L(field.label, field.label), field.required);
        switch (field.kind) {
            case 'boolean': {
                if (!field.required || field.nullable) {
                    row.append(label, choiceInput([
                        ['', L('Default')], ['true', L('Yes')], ['false', L('No')],
                    ], value === undefined ? '' : String(value), (next) => change(next === '' ? undefined : next === 'true')));
                } else {
                    row.classList.add('inline');
                    const input = document.createElement('input');
                    input.type = 'checkbox';
                    input.checked = value === true;
                    input.addEventListener('change', () => change(input.checked));
                    label.prepend(input);
                    row.append(label);
                }
                break;
            }
            case 'number':
            case 'integer': {
                if (field.values) {
                    row.append(label, choiceInput([['', L('Default')], ...field.values.map((item) => [String(item), String(item)])],
                        value === undefined ? '' : String(value), (next) => change(num(next))));
                    break;
                }
                const input = document.createElement('input');
                input.type = 'number';
                input.inputMode = 'decimal';
                input.step = field.kind === 'integer' ? '1' : String(field.step ?? 'any');
                if (field.min !== undefined) input.min = String(field.min);
                if (field.max !== undefined) input.max = String(field.max);
                input.value = value === undefined || value === null || value === '' ? '' : String(value);
                input.addEventListener('input', () => change(input.value === '' && field.nullable ? null : num(input.value)));
                row.append(label, input);
                break;
            }
            case 'text':
            case 'reference': {
                const input = document.createElement('input');
                input.type = 'text';
                input.value = typeof value === 'string' ? value : '';
                if (field.kind === 'reference') input.setAttribute('list', 'scene-names');
                input.addEventListener('input', () => change(input.value || (field.nullable ? null : undefined)));
                row.append(label, input);
                if (field.nullable) row.append(editorButton('Clear material', () => {
                    input.value = '';
                    change(null);
                }));
                break;
            }
            case 'choice': {
                const entries = [['', L(field.required ? 'Select' : 'Default')], ...(field.choices ?? []).map(({ value, label }) => [value, L(label)])];
                row.append(label, choiceInput(entries, value ?? '', (next) => change(next || undefined)));
                break;
            }
            case 'vector': {
                const count = field.count ?? 3;
                const current = Array.isArray(value) ? [...value] : [];
                const axes = ['X', 'Y', 'Z'].slice(0, count);
                const grid = document.createElement('div');
                grid.className = 'number-grid';
                grid.style.gridTemplateColumns = `repeat(${count}, minmax(0,1fr))`;
                for (let index = 0; index < count; index += 1) {
                    const cell = document.createElement('label');
                    cell.textContent = axes[index];
                    const input = document.createElement('input');
                    input.type = 'number';
                    input.step = 'any';
                    input.value = current[index] ?? '';
                    input.addEventListener('input', () => {
                        current[index] = num(input.value);
                        const next = Array.from({ length: count }, (_, position) => current[position] ?? null);
                        change(next.every((item) => item === null) ? undefined : next);
                    });
                    cell.append(input);
                    grid.append(cell);
                }
                row.append(label, grid);
                break;
            }
            case 'array':
                row.append(label, renderArray(value, change, (item, update) =>
                    renderField(field.item, item, (next) => update(next ?? null)), () => fieldDefault(field.item), field));
                break;
            case 'group':
                row.append(label, renderGroup(field, value, change));
                break;
            case 'primitiveParameters':
                row.append(label, renderGroup({ ...field, fields: primitiveDef(field.primitive)?.fields }, value, change));
                break;
            case 'tuple': {
                const values = Array.isArray(value) ? [...value] : [];
                const box = document.createElement('div');
                box.className = 'selection-box';
                for (const [index, member] of field.fields.entries()) {
                    box.append(renderField(member, values[index], (next) => {
                        values[index] = next ?? null;
                        change([...values]);
                    }));
                }
                row.append(label, box);
                break;
            }
            case 'selector':
                row.append(label, renderSelector(value, change, field.depth ?? 0));
                break;
            case 'parameterMap':
                row.append(label, renderParameterMap(value, change));
                break;
            default: {
                const input = document.createElement('input');
                input.type = 'text';
                input.value = value === undefined || value === null ? '' : String(value);
                input.addEventListener('input', () => change(input.value));
                row.append(label, input);
            }
        }
        const help = hint(field.help ? L(field.help, field.help) : '');
        const control = row.querySelector('input, select, textarea');
        if (control) {
            if (!control.id) control.id = nextId(field.key);
            label.htmlFor = control.id;
        }
        if (help) row.append(help);
        return row;
    }

    function editorButton(label, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = L(label);
        button.addEventListener('click', action);
        return button;
    }

    function choiceInput(entries, current, change) {
        const select = document.createElement('select');
        const options = entries.some(([value]) => value === current) || current === '' ? entries : [...entries, [current, current]];
        for (const [value, label] of options) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            select.append(option);
        }
        select.value = current;
        select.addEventListener('change', () => change(select.value));
        return select;
    }

    function fieldDefault(field) {
        if (field.default !== undefined) return clone(field.default);
        if (field.nullable) return null;
        if (field.kind === 'tuple') return field.fields.map(fieldDefault);
        if (field.kind === 'group') return Object.fromEntries(field.fields
            .filter((member) => member.default !== undefined || member.required)
            .map((member) => [member.key, fieldDefault(member)]));
        if (field.kind === 'array') return [];
        if (field.kind === 'integer' || field.kind === 'number') return field.min ?? null;
        if (field.kind === 'choice') return field.required ? field.choices[0]?.value : undefined;
        return undefined;
    }

    function renderGroup(field, value, change) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = value;
        const draw = () => {
            box.replaceChildren();
            if (current === undefined || current === null) {
                box.append(editorButton('Set value', () => {
                    current = fieldDefault({ ...field, kind: 'group', nullable: false, fields: field.fields ?? [] });
                    change(current);
                    draw();
                }));
                return;
            }
            for (const member of field.fields ?? []) {
                box.append(renderField(member, current[member.key], (next) => {
                    current = { ...current, [member.key]: next };
                    if (next === undefined) delete current[member.key];
                    change(current);
                }));
            }
            if (!field.required) box.append(editorButton('Unset', () => {
                current = undefined;
                change(undefined);
                draw();
            }));
        };
        draw();
        return box;
    }

    function renderArray(value, change, renderItem, initial, options = {}) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let values = Array.isArray(value) ? [...value] : undefined;
        const update = (index, item) => {
            values = values.map((value, position) => position === index ? item : value);
            change(values);
        };
        const draw = () => {
            box.replaceChildren();
            (values ?? []).forEach((item, index) => {
                const entry = document.createElement('div');
                entry.className = 'array-entry';
                entry.append(renderItem(item, (next) => update(index, next)));
                const actions = document.createElement('div');
                actions.className = 'inline-actions';
                if (options.ordered || options.key === 'rotate') {
                    for (const [delta, label] of [[-1, 'Up'], [1, 'Down']]) {
                        const target = index + delta;
                        const button = editorButton(label, () => {
                            const next = [...values];
                            [next[index], next[target]] = [next[target], next[index]];
                            values = next;
                            change(values);
                            draw();
                        });
                        button.disabled = target < 0 || target >= values.length;
                        actions.append(button);
                    }
                }
                actions.append(editorButton('Delete', () => {
                    values = values.filter((_, position) => position !== index);
                    change(values);
                    draw();
                }));
                entry.append(actions);
                box.append(entry);
            });
            box.append(editorButton('Add', () => {
                values = [...(values ?? []), initial()];
                change(values);
                draw();
            }));
            if (values !== undefined && !options.required) box.append(editorButton('Unset', () => {
                values = undefined;
                change(undefined);
                draw();
            }));
            if (values === undefined && options.empty) box.append(editorButton('Set empty list', () => {
                values = [];
                change(values);
                draw();
            }));
        };
        draw();
        return box;
    }

    function renderSelector(value, change, depth) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = value;
        const kinds = Object.keys(state.topologySelectors);
        const draw = () => {
            box.replaceChildren(choiceInput([['', L('Unset')], ...kinds.map((kind) => [kind, kind])],
                current?.kind ?? '', (kind) => {
                    current = kind ? { kind } : undefined;
                    change(current);
                    draw();
                }));
            if (!current) return;
            const kind = current.kind;
            if (depth > 32) {
                box.append(hint(L('Selector nesting limit exceeded')));
                return;
            }
            const set = (key, next) => {
                current = { ...current, [key]: next };
                if (next === undefined) delete current[key];
                change(current);
            };
            const fields = Object.hasOwn(state.topologySelectors, kind) ? state.topologySelectors[kind] : [];
            for (const field of fields) {
                box.append(renderField({ ...field, depth: depth + 1 }, current[field.key], (next) => set(field.key, next)));
            }
        };
        draw();
        return box;
    }

    function renderParameterValue(value, change) {
        const box = document.createElement('div');
        let current = value;
        const types = [['text', 'Text', ''], ['number', 'Number', 0], ['boolean', 'Boolean', false],
            ['array', 'List', []], ['parameterMap', 'Object', {}], ['null', 'Null', null]];
        const draw = () => {
            const type = current === null ? 'null' : Array.isArray(current) ? 'array' :
                typeof current === 'object' ? 'parameterMap' : typeof current === 'string' ? 'text' : typeof current;
            const set = (next) => {
                current = next ?? null;
                change(current);
            };
            box.replaceChildren(choiceInput(types.map(([key, label]) => [key, L(label)]), type, (kind) => {
                set(clone(types.find(([key]) => key === kind)[2]));
                draw();
            }));
            if (type === 'array') box.append(renderArray(current, set, renderParameterValue, () => null, { required: true, ordered: true }));
            else if (type === 'parameterMap') box.append(renderParameterMap(current, set));
            else if (type !== 'null') box.append(renderField({ key: 'value', label: 'Value', kind: type, required: true }, current,
                (next) => set(type === 'text' ? next ?? '' : next)));
        };
        draw();
        return box;
    }

    function renderParameterMap(value, change) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = { ...value };
        const draw = () => {
            box.replaceChildren();
            for (const key of Object.keys(current)) {
                const entry = document.createElement('div');
                entry.className = 'array-entry';
                const title = document.createElement('strong');
                title.textContent = key;
                entry.append(title, renderParameterValue(current[key], (next) => {
                    current = { ...current, [key]: next };
                    change(current);
                }), editorButton('Delete', () => {
                    const { [key]: removed, ...next } = current;
                    current = next;
                    change(current);
                    draw();
                }));
                box.append(entry);
            }
            const input = document.createElement('input');
            input.setAttribute('aria-label', L('Parameter name'));
            input.placeholder = L('Parameter name');
            box.append(input, editorButton('Add', () => {
                const key = input.value.trim();
                if (!key || Object.hasOwn(current, key)) return;
                current = { ...current, [key]: null };
                change(current);
                draw();
            }));
        };
        draw();
        return box;
    }

    function renderActionForm(form, action) {
        const definition = opDef(action.op);
        if (!definition) return;
        const section = document.createElement('div');
        section.className = 'form-section';
        const heading = document.createElement('h3');
        heading.textContent = L(definition.label, definition.label);
        section.append(heading);
        for (const field of definition.fields) {
            const spec = field.kind === 'primitiveParameters' ? { ...field, primitive: action.primitive } : field;
            section.append(renderField(spec, action[field.key], (value) => setActionField(field.key, value)));
        }
        if (definition.fields.some((field) => ['select', 'face', 'first', 'reference_face', 'indices'].includes(field.key))) {
            const row = fieldRow(L('Inspect input topology'));
            const kind = choiceInput(['face', 'edge', 'vertex'].map((value) => [value, L(value)]),
                action.select?.kind ?? action.first?.kind ?? (['fillet', 'chamfer'].includes(action.op) ? 'edge' : 'face'), () => {});
            const body = document.createElement('input');
            body.setAttribute('list', 'scene-names');
            body.setAttribute('aria-label', L('Body'));
            body.placeholder = L('Body');
            body.value = action.object ?? action.first?.object ?? '';
            row.row.append(row.label, body, kind, editorButton('Inspect', () => {
                const object = body.value;
                if (!object.trim()) {
                    status(L('Choose a body to inspect.'), 'error');
                    return;
                }
                const id = ++state.requestId;
                const current = documentValue();
                state.topologyRequest = { id, snapshot: documentSnapshot(), base: state.recipeBase, index: state.selected };
                status(L('Reading topology from MiniCAD…'));
                post({ type: 'topology', id, base: state.recipeBase, object, kind: kind.value,
                    document: { ...current, actions: state.actions.slice(0, state.selected) } });
            }));
            section.append(row.row);
        }
        form.append(section);
        const help = definition.description !== definition.label && hint(L(definition.description));
        if (help) form.append(help);
    }

    function setActionField(key, value) {
        const action = state.actions[state.selected];
        if (!action) return;
        edit(() => {
            if (value === undefined) delete action[key];
            else action[key] = value;
        });
        if (action.op === 'create' && key === 'primitive') renderForm();
    }

    function setObjectField(key, value) {
        const object = state.objects[state.selected];
        if (!object) return;
        edit(() => {
            if (value === undefined) delete object[key];
            else object[key] = value;
        });
    }

    function sceneSummary(object) {
        if (state.inspecting) return L(primitiveDef(object.kind)?.label ?? booleanLabels[object.kind] ?? object.kind ?? '');
        if (object.primitive !== undefined) {
            const primitive = primitiveDef(object.primitive);
            return primitive ? L(primitive.label, primitive.label) : String(object.primitive);
        }
        if (object.source !== undefined) return object.source || L('STEP or STL source');
        const operation = booleanLabels[object.boolean] ?? object.boolean ?? '';
        return `${L(operation, operation)} · ${object.base ?? ''} + ${object.tool ?? ''}`;
    }

    function renderSceneForm(form, object) {
        const kind = object.primitive !== undefined ? 'primitive' : object.source !== undefined ? 'source' : 'boolean';
        const section = document.createElement('div');
        section.className = 'form-section';
        const heading = document.createElement('h3');
        heading.textContent = L('Body');
        section.append(heading);
        const nameRow = fieldRow(`${L('Name')}`, true);
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.id = nextId('body-name');
        nameRow.label.htmlFor = nameInput.id;
        nameInput.value = object.name ?? '';
        nameInput.addEventListener('input', () => setObjectField('name', nameInput.value));
        nameRow.row.append(nameRow.label, nameInput);
        section.append(nameRow.row);
        const visibility = fieldRow(L('Visible'));
        visibility.row.append(visibility.label, choiceInput([
            ['', L('Add visibility action')], ['true', L('Yes')], ['false', L('No')],
        ], '', (value) => {
            if (value === '' || !object.name?.trim()) return;
            const at = state.actions.length;
            state.sceneList = 'actions';
            commit(() => state.actions.push({ op: 'visible', object: object.name.trim(), value: value === 'true' }), at);
        }));
        section.append(visibility.row);
        if (kind === 'primitive') {
            const primitive = primitiveDef(object.primitive);
            const select = document.createElement('select');
            for (const item of state.primitives) {
                const option = document.createElement('option');
                option.value = item.id;
                option.textContent = L(item.label, item.label);
                select.append(option);
            }
            select.value = object.primitive;
            const primitiveRow = fieldRow(L('Primitive'));
            select.id = nextId('primitive');
            primitiveRow.label.htmlFor = select.id;
            select.addEventListener('change', () => {
                setObjectField('primitive', select.value);
                renderForm();
            });
            primitiveRow.row.append(primitiveRow.label, select);
            section.append(primitiveRow.row);
            for (const field of primitive?.fields ?? [])
                section.append(renderField(field, object[field.key], (value) => setObjectField(field.key, value)));
        } else if (kind === 'source') {
            const row = fieldRow(L('STEP or STL source'), true);
            const input = document.createElement('input');
            input.type = 'text';
            input.id = nextId('body-source');
            row.label.htmlFor = input.id;
            input.value = object.source ?? '';
            input.addEventListener('input', () => setObjectField('source', input.value));
            input.addEventListener('change', renderForm);
            row.row.append(row.label, input);
            section.append(row.row);
            section.append(renderField({ key: 'assembly', label: 'Preserve STEP assembly', kind: 'boolean' },
                object.assembly, (value) => setObjectField('assembly', value)));
        } else {
            const index = state.objects.indexOf(object);
            const earlier = (index < 0 ? state.objects : state.objects.slice(0, index))
                .map((item) => item?.name)
                .filter((name) => typeof name === 'string' && name.trim());
            for (const [key, labelKey, values] of [
                ['boolean', 'Boolean operation', ['union', 'cut', 'intersection']],
                ['base', 'Base body', earlier],
                ['tool', 'Tool body', earlier],
            ]) {
                const row = fieldRow(L(labelKey));
                const select = document.createElement('select');
                for (const value of values) {
                    const option = document.createElement('option');
                    option.value = value;
                    option.textContent = key === 'boolean' ? L(booleanLabels[value] ?? value) : value;
                    select.append(option);
                }
                const currentValue = object[key] ?? '';
                select.value = currentValue;
                if (currentValue && select.value !== currentValue) {
                    const option = document.createElement('option');
                    option.value = currentValue;
                    option.textContent = currentValue;
                    select.append(option);
                    select.value = currentValue;
                }
                select.addEventListener('change', () => setObjectField(key, select.value));
                select.id = nextId(key);
                row.label.htmlFor = select.id;
                row.row.append(row.label, select);
                section.append(row.row);
            }
        }
        form.append(section);
        if (state.transform) form.append(renderField(state.transform, object.transform, (value) => setObjectField('transform', value)));
    }

    function documentValue() {
        return {
            ...state.documentFields,
            objects: state.objects,
            ...(state.actionsPresent || state.actions.length ? { actions: state.actions } : {}),
        };
    }

    function renderSceneNames() {
        const refs = new Set(state.objects.map((object) => object?.name).filter(Boolean));
        for (const action of state.actions) {
            if (['create', 'copy'].includes(action?.op) && action.name) refs.add(action.name);
        }
        $('scene-names').replaceChildren(...Array.from(refs, (name) => {
            const option = document.createElement('option');
            option.value = name;
            return option;
        }));
    }

    function setDocument(document) {
        const { objects, actions, ...fields } = document;
        state.documentFields = fields;
        state.objects = Array.isArray(objects) ? objects : [];
        state.actions = Array.isArray(actions) ? actions : [];
        state.actionsPresent = Array.isArray(actions);
        if (!state.actionsPresent && Object.hasOwn(document, 'actions')) state.documentFields.actions = actions;
        state.sceneList = 'objects';
    }

    function renderInspectionForm(form, body) {
        const section = document.createElement('div');
        section.className = 'form-section';
        const stats = document.createElement('dl');
        stats.className = 'body-stats';
        const format = (value) => typeof value === 'number' && Number.isFinite(value)
            ? value.toLocaleString(document.documentElement.lang, { maximumFractionDigits: 3 }) : '';
        const bounds = Array.isArray(body.bounds)
            ? body.bounds.map((span) => Array.isArray(span) ? span.map(format).join(' → ') : format(span)).join(' / ') : '';
        for (const [name, value] of [
            ['Type', sceneSummary(body)],
            ['Triangles', format(body.triangles)],
            ['Surface area', format(body.area ?? body.surface_area)],
            ['Volume', format(body.volume)],
            ['Bounds', bounds],
            ['Visible', L(body.visible === false ? 'No' : 'Yes')],
        ]) {
            if (value === '') continue;
            const term = document.createElement('dt');
            const detail = document.createElement('dd');
            term.textContent = L(name);
            detail.textContent = value;
            stats.append(term, detail);
        }
        section.append(stats);
        form.append(section);
    }

    function booleanBodies() {
        const calculated = state.nativePreview?.report?.objects;
        const newBodies = state.objects.slice(state.nativePreview?.scene?.objects.length ?? 0).filter((body) =>
            bodyName(body) && (body.primitive || body.boolean || /\.(step|stp)$/i.test(body.source ?? '')),
        ).map(bodyName);
        if (Array.isArray(calculated))
            return [...calculated.filter((body) => body.kind !== 'stl').map((body) => body.name), ...newBodies];
        const names = new Set(newBodies);
        for (const action of state.actions) {
            if (action?.op === 'boolean') names.delete(action.tool);
            else if (action?.op === 'delete') names.delete(action.object);
            else if (action?.op === 'create' || (action?.op === 'copy' && names.has(action.object))) {
                if (bodyName(action)) names.add(bodyName(action));
            }
        }
        return [...names];
    }

    function setSelectOptions(id, choices, value) {
        const select = $(id);
        select.replaceChildren(...choices.map(([key, text]) => new Option(text, key)));
        select.value = value;
    }

    function renderBooleanPanel() {
        const edit = state.booleanEdit;
        $('boolean-panel').hidden = !edit;
        for (const button of document.querySelectorAll('[data-boolean]')) {
            const active = edit?.operation === button.dataset.boolean;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        if (!edit) return;
        const bodies = booleanBodies();
        if (!bodies.includes(edit.base)) edit.base = bodies[0] ?? '';
        const tools = bodies.filter((name) => name !== edit.base);
        if (!tools.includes(edit.tool)) edit.tool = tools[0] ?? '';
        setSelectOptions('boolean-operation', Object.entries(booleanLabels).map(([key, label]) => [key, L(label)]), edit.operation);
        setSelectOptions('boolean-base', bodies.map((name) => [name, name]), edit.base);
        setSelectOptions('boolean-tool', tools.map((name) => [name, name]), edit.tool);
    }

    function openBoolean(operation = 'union') {
        if (state.nativePreviewRequest || state.applyRequest) return;
        if (booleanBodies().length < 2) {
            status(L('Add at least two STEP or primitive solids.'), 'error');
            return;
        }
        flushEdit();
        const selected = currentList()[state.selected];
        state.booleanEdit = {
            ...state.booleanEdit,
            operation,
            base: state.booleanEdit?.base ?? (isBodyList() ? bodyName(selected) : selected?.object),
        };
        state.tab = 'params';
        renderAll();
        $('boolean-tool').focus();
    }

    function closeBoolean() {
        if (!state.booleanEdit || state.nativePreviewRequest) return;
        state.booleanEdit = null;
        renderAll();
    }

    function requestNativePreview({ action, history } = {}) {
        if (state.nativePreviewRequest || state.applyRequest || !state.objects.length) return;
        flushEdit();
        const id = ++state.requestId;
        const snapshot = documentSnapshot();
        const document = documentValue();
        state.nativePreviewRequest = { id, snapshot, base: state.recipeBase, action, history };
        updateButtons();
        status(L('Building MiniCAD preview…'));
        post({ type: 'native-preview', id, base: state.recipeBase,
            document: action ? { ...document, actions: [...state.actions, action] } : document });
    }

    async function setup3d() {
        if (state.view3d || state.threeLoading) return;
        if (!state.threeUri) {
            update3dNotice();
            return;
        }
        state.threeLoading = true;
        try {
            const THREE = await import(state.threeUri);
            const canvas = $('three-canvas');
            const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
            renderer.setClearColor(0x000000, 0);
            const scene = new THREE.Scene();
            const camera = new THREE.OrthographicCamera(-150, 150, 150, -150, 0.1, 100000);
            camera.up.set(0, 0, 1);
            const controls = new THREE.OrbitControls(camera, canvas);
            controls.enableDamping = true;
            controls.dampingFactor = 0.08;
            controls.minZoom = 0.05;
            controls.maxZoom = 150;
            camera.position.set(220, -260, 180);
            controls.target.set(0, 0, 0);
            controls.update();
            scene.add(new THREE.AmbientLight(0xffffff, 1.1));
            const key = new THREE.DirectionalLight(0xffffff, 2.2);
            key.position.set(80, -120, 180);
            scene.add(key);
            const fill = new THREE.DirectionalLight(0xaac4e0, 0.8);
            fill.position.set(-120, 80, 60);
            scene.add(fill);
            const grid = new THREE.GridHelper(600, 30, 0x4b5563, 0x343a40);
            grid.rotation.x = Math.PI / 2;
            scene.add(grid);
            const group = new THREE.Group();
            scene.add(group);
            const view = { THREE, renderer, scene, camera, controls, group, halfSpan: 150, lastCount: -1, cube: null };
            state.view3d = view;
            let pressed;
            const ray = new THREE.Raycaster();
            canvas.addEventListener('pointerdown', (event) => {
                if (event.button === 0) pressed = [event.pointerId, event.clientX, event.clientY];
            });
            canvas.addEventListener('pointercancel', () => { pressed = undefined; });
            canvas.addEventListener('pointerup', (event) => {
                const start = pressed;
                pressed = undefined;
                if (!start || event.pointerId !== start[0] || Math.hypot(event.clientX - start[1], event.clientY - start[2]) > 4) return;
                const rect = canvas.getBoundingClientRect();
                ray.setFromCamera(new THREE.Vector2(
                    (event.clientX - rect.left) / rect.width * 2 - 1,
                    1 - (event.clientY - rect.top) / rect.height * 2,
                ), camera);
                const hit = ray.intersectObjects(group.children, false)[0]?.object;
                const index = hit?.name ? state.objects.findIndex((object) => bodyName(object) === hit.name) : -1;
                if (index >= 0 || !state.inspecting) {
                    if (!isBodyList()) setSelection(-1);
                    state.sceneList = 'objects';
                    select(index, event);
                }
            });
            let cube = null;
            if (state.cubeUri) {
                try {
                    const module = await import(state.cubeUri);
                    cube = module.viewCube(
                        $('viewport3d'),
                        (position) => {
                            module.orientCadView(controls, position);
                            cube?.draw(camera);
                        },
                        (x, y) => {
                            controls.rotateLeft(x * 0.012);
                            controls.rotateUp(y * 0.012);
                            controls.update();
                            cube?.draw(camera);
                        },
                    );
                    state.view3d.cube = cube;
                } catch {
                    cube = null;
                    state.view3d.cube = null;
                }
            }
            const resize = () => {
                const width = canvas.clientWidth || 1;
                const height = canvas.clientHeight || 1;
                renderer.setSize(width, height, false);
                set3dFrustum(view);
            };
            new ResizeObserver(resize).observe(canvas);
            resize();
            const animate = () => {
                if (!state.view3d) return;
                if (!document.hidden) {
                    state.view3d.controls.update();
                    state.view3d.renderer.render(state.view3d.scene, state.view3d.camera);
                    state.view3d.cube?.draw(state.view3d.camera);
                }
                requestAnimationFrame(animate);
            };
            animate();
            sync3d(true);
        } catch (error) {
            state.view3d?.cube?.dispose?.();
            state.view3d = null;
            status(`3D: ${error instanceof Error ? error.message : String(error)}`, 'error');
            update3dNotice();
        } finally {
            state.threeLoading = false;
        }
    }

    function update3dNotice() {
        const target = $('three-status');
        if (!target) return;
        if (!state.threeUri) {
            target.textContent = L('3D preview is unavailable. Build the extension to enable it.');
        } else if (state.nativePreview) {
            target.textContent = L('Native MiniCAD result');
        } else {
            target.textContent = '';
        }
        target.hidden = !target.textContent;
    }

    function disposeGroup(group) {
        for (const child of [...group.children]) {
            group.remove(child);
            child.traverse?.((item) => {
                item.geometry?.dispose?.();
                if (Array.isArray(item.material)) item.material.forEach((material) => material.dispose?.());
                else item.material?.dispose?.();
            });
        }
    }

    function primitiveMesh(THREE, object) {
        let geometry;
        let z = 0;
        const align = () => {
            geometry.translate(0, 0, z);
            if (object.axis === 'X') geometry.rotateY(Math.PI / 2);
            else if (object.axis === 'Y') geometry.rotateX(-Math.PI / 2);
        };
        const value = (key, fallback = 0) => {
            const number = Number(object[key]);
            return Number.isFinite(number) ? number : fallback;
        };
        switch (object.primitive) {
            case 'box': {
                const size = Array.isArray(object.size) ? object.size.map(Number) : [70, 50, 10];
                geometry = new THREE.BoxGeometry(
                    Math.abs(size[0]) || 1,
                    Math.abs(size[1]) || 1,
                    Math.abs(size[2]) || 1,
                );
                z = (Number(size[2]) || 1) / 2;
                geometry.translate(Math.abs(size[0]) / 2, Math.abs(size[1]) / 2, z);
                break;
            }
            case 'cylinder': {
                const radius = value('radius', 20);
                const height = value('height', 40);
                geometry = new THREE.CylinderGeometry(radius, radius, Math.abs(height) || 1, 32);
                geometry.rotateX(Math.PI / 2);
                z = height / 2;
                break;
            }
            case 'sphere':
                geometry = new THREE.SphereGeometry(value('radius', 20), 32, 16);
                break;
            case 'cone':
            case 'pyramid': {
                const radius = value('radius', 20);
                const top = value('top_radius', 0);
                const height = value('height', 40);
                const sides = object.primitive === 'pyramid' ? Math.max(3, value('sides', 4)) : 32;
                geometry = new THREE.CylinderGeometry(
                    Math.max(0, top),
                    Math.max(0, radius),
                    Math.abs(height) || 1,
                    sides,
                );
                geometry.rotateX(height < 0 ? -Math.PI / 2 : Math.PI / 2);
                z = height / 2;
                break;
            }
            case 'torus':
                geometry = new THREE.TorusGeometry(value('major_radius', 25), value('minor_radius', 5), 16, 48);
                break;
            case 'prism': {
                const height = value('height', 40);
                geometry = new THREE.CylinderGeometry(
                    value('radius', 20),
                    value('radius', 20),
                    Math.abs(height) || 1,
                    Math.max(3, value('sides', 6)),
                );
                geometry.rotateX(Math.PI / 2);
                z = height / 2;
                break;
            }
            default:
                return undefined;
        }
        if (object.primitive !== 'box' && object.primitive !== 'sphere') align();
        const material = new THREE.MeshStandardMaterial({
            color: 0xaebfd1,
            metalness: 0.15,
            roughness: 0.62,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = bodyName(object);
        return mesh;
    }

    function applyTransform3d(THREE, target, transform) {
        if (!transform || typeof transform !== 'object') return;
        if (Array.isArray(transform.translate) && transform.translate.length === 3) {
            target.position.x += Number(transform.translate[0]) || 0;
            target.position.y += Number(transform.translate[1]) || 0;
            target.position.z += Number(transform.translate[2]) || 0;
        }
        if (Array.isArray(transform.rotate)) {
            for (const entry of transform.rotate) {
                if (!Array.isArray(entry) || entry.length < 2) continue;
                const axis = String(entry[0]).toUpperCase();
                const radians = (Number(entry[1]) || 0) * RAD;
                const vector =
                    axis === 'X'
                        ? new THREE.Vector3(1, 0, 0)
                        : axis === 'Y'
                          ? new THREE.Vector3(0, 1, 0)
                          : axis === 'Z'
                            ? new THREE.Vector3(0, 0, 1)
                            : undefined;
                if (vector) target.rotateOnWorldAxis(vector, radians);
            }
        }
        if (transform.mirror && ['X', 'Y', 'Z'].includes(String(transform.mirror).toUpperCase())) {
            const axis = String(transform.mirror).toLowerCase();
            target.scale[axis] *= -1;
        }
        const scale = Number(transform.scale);
        if (Number.isFinite(scale) && scale > 0) target.scale.multiplyScalar(scale);
    }

    function applyGroupTransforms3d(THREE, group, start) {
        for (const mesh of group.children) {
            mesh.userData.recipePlacement.decompose(mesh.position, mesh.quaternion, mesh.scale);
            mesh.updateMatrix();
        }
        for (const action of state.actions.slice(start)) {
            if (action?.op !== 'group_transform') continue;
            const names = groupBodyNames(action.selection);
            const placement = new THREE.Object3D();
            applyTransform3d(THREE, placement, action.transform);
            placement.updateMatrix();
            const [x, y, z] = action.pivot;
            const matrix = new THREE.Matrix4().makeTranslation(x, y, z)
                .multiply(placement.matrix).multiply(new THREE.Matrix4().makeTranslation(-x, -y, -z));
            for (const mesh of group.children) {
                if (names.has(mesh.name)) mesh.applyMatrix4(matrix);
            }
        }
    }

    function sync3d(forceFit = false) {
        const view = state.view3d;
        if (!view) return;
        const { THREE, group } = view;
        const revision = state.inspecting ? null : JSON.stringify({
            objects: state.objects,
            actions: state.actions.filter((action) => action?.op !== 'group_transform'),
        });
        const rebuild = view.geometryRevision !== revision || view.geometryPreview !== state.nativePreview;
        if (rebuild) {
            view.geometryRevision = revision;
            view.geometryPreview = state.nativePreview;
            disposeGroup(group);
            if (state.nativePreview) {
                const loader = new THREE.STLLoader();
                for (const [index, encoded] of (state.nativePreview.meshes ?? []).entries()) {
                    const bytes = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
                    const geometry = loader.parse(bytes.buffer);
                    const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ roughness: 0.62, metalness: 0.15 }));
                    mesh.name = state.nativePreview.meshNames?.[index] ?? '';
                    group.add(mesh);
                }
            }
            if (!state.inspecting) {
                const hidden = new Set(state.objects.filter((body) => body?.visible === false).map((body) => body.name));
                const consumed = new Set();
                for (const action of state.actions) {
                    if (action?.op === 'boolean') consumed.add(action.tool);
                    else if (action?.op === 'delete') consumed.add(action.object);
                    else if (action?.op === 'visible') {
                        if (action.value) hidden.delete(action.object);
                        else hidden.add(action.object);
                    }
                }
                for (const object of state.objects.slice(state.nativePreview?.scene?.objects.length ?? 0)) {
                    const name = bodyName(object);
                    if (!object?.primitive || consumed.has(name) || hidden.has(name)) continue;
                    const mesh = primitiveMesh(THREE, object);
                    if (!mesh) continue;
                    applyTransform3d(THREE, mesh, object.transform);
                    group.add(mesh);
                }
                for (const mesh of group.children) {
                    mesh.updateMatrix();
                    mesh.userData.recipePlacement = mesh.matrix.clone();
                }
            }
        }
        if (!state.inspecting) {
            const start = state.nativePreview?.scene?.actions.length ?? 0;
            const placement = JSON.stringify(state.actions.slice(start).filter((action) => action?.op === 'group_transform'));
            if (rebuild || view.groupPlacement !== placement) {
                applyGroupTransforms3d(THREE, group, start);
                view.groupPlacement = placement;
            }
        }
        const items = currentList();
        const picked = state.booleanEdit ? new Set([state.booleanEdit.base])
            : new Set(selectedIndices().map((index) => isBodyList() ? bodyName(items[index]) : items[index]?.object));
        for (const mesh of group.children) {
            const color = mesh.name && mesh.name === state.booleanEdit?.tool ? 0xa8cde8
                : mesh.name && picked.has(mesh.name) ? 0xe8a33d : 0xaebfd1;
            mesh.material.color.setHex(color);
        }
        if (group.children.length && (forceFit || view.lastCount !== state.objects.length)) {
            fit3d();
        }
        view.lastCount = state.objects.length;
        update3dNotice();
    }

    function set3dFrustum(view) {
        const { camera, renderer, halfSpan } = view;
        const { clientWidth, clientHeight } = renderer.domElement;
        const aspect = Math.max(1, clientWidth) / Math.max(1, clientHeight);
        camera.top = halfSpan / Math.min(1, aspect);
        camera.bottom = -camera.top;
        camera.right = camera.top * aspect;
        camera.left = -camera.right;
        camera.updateProjectionMatrix();
    }

    function fit3d() {
        const view = state.view3d;
        if (!view) return;
        const { THREE, camera, controls, group } = view;
        const box = new THREE.Box3().setFromObject(group);
        if (box.isEmpty()) {
            camera.position.set(220, -260, 180);
            controls.target.set(0, 0, 0);
            view.halfSpan = 150;
            camera.zoom = 1;
            set3dFrustum(view);
            controls.update();
            return;
        }
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const extent = Math.max(size.length(), 1);
        const distance = extent;
        camera.position.set(center.x + distance * 1.3, center.y - distance * 1.5, center.z + distance * 1.1);
        camera.near = Math.max(0.01, extent / 1000);
        camera.far = Math.max(1000, extent * 100);
        view.halfSpan = extent * 0.62;
        camera.zoom = 1;
        set3dFrustum(view);
        controls.target.copy(center);
        controls.update();
    }

    function openPalette() {
        state.paletteFocus = document.activeElement;
        $('palette-title').textContent = $('add-item').textContent.slice(2);
        $('palette').hidden = false;
        $('palette-search').value = '';
        renderPalette();
        setTimeout(() => $('palette-search').focus(), 0);
    }

    function renderPalette() {
        const container = $('palette-groups');
        container.replaceChildren();
        const query = $('palette-search').value.trim().toLowerCase();
        const hintElement = $('palette-hint');
        const bodies = isBodyList();
        const section = groupHeading(container, L(bodies ? 'Bodies' : 'Actions'));
        const grid = document.createElement('div');
        grid.className = 'palette-grid';
        const items = bodies ? [
            ...state.primitives.map(({ id, label }) => ({ id: `primitive:${id}`, label })),
            { id: 'source', label: 'Imported STEP or STL' },
            { id: 'boolean', label: 'Boolean result' },
        ] : state.sceneActions.map(({ op, label, description }) => ({ id: op, label, description }));
        for (const item of items) {
            const label = L(item.label);
            const description = item.description ? L(item.description) : label;
            if (query && !`${label} ${description} ${item.id}`.toLowerCase().includes(query)) continue;
            const button = editorButton(label, () => {
                closePalette();
                if (bodies) addSceneItem(item.id);
                else addOperation(item.id);
            });
            button.className = 'palette-item';
            const title = document.createElement('strong');
            title.textContent = label;
            button.replaceChildren(title);
            if (description !== label) {
                const detail = document.createElement('span');
                detail.textContent = description;
                button.append(detail);
            }
            grid.append(button);
        }
        if (bodies || grid.childElementCount) section.append(grid);
        else section.remove();
        hintElement.textContent = L(bodies
            ? (grid.childElementCount ? 'Add a body to the scene.' : 'No matching bodies.')
            : (grid.childElementCount ? 'Insert after the selected operation.' : 'No operations match the search.'));
    }

    function addOperation(op) {
        if (op === 'boolean') return openBoolean();
        const definition = opDef(op);
        if (!definition) return;
        const action = { op };
        for (const field of definition.fields) {
            if (field.default !== undefined) action[field.key] = clone(field.default);
        }
        const at = state.selected < 0 ? state.actions.length : state.selected + 1;
        state.tab = 'params';
        commit(() => state.actions.splice(at, 0, action), at);
        status(L('Operation added.'));
    }

    function selectAll() {
        flushEdit();
        setSelection(state.selected, currentList().map((_, index) => index));
        state.topologyReport = null;
        renderAll();
    }

    function copySelected() {
        const items = selectedIndices().map((index) => currentList()[index]);
        if (!items.length) return;
        state.clipboard = clone({ kind: state.sceneList, items, bodies: isBodyList() ? state.objects : [] });
        updateButtons();
        status(template('Copied {0} items', items.length), 'ok');
    }

    function pastedBodies(clipboard) {
        const names = new Set(state.objects.map(bodyName));
        const existing = new Set(names);
        const source = new Map(clipboard.bodies.map((body) => [bodyName(body), body]));
        const originals = clipboard.items.map((item) => bodyName(item) ? source.get(bodyName(item)) ?? item : item);
        const planned = new Set(originals);
        const copies = new Map();
        const bodies = [];
        function append(original) {
            if (copies.has(original)) return copies.get(original);
            const body = clone(original);
            body.name = uniqueName(names);
            names.add(body.name);
            copies.set(original, body.name);
            if (body.boolean) {
                for (const key of ['base', 'tool']) {
                    const ref = source.get(body[key]);
                    if (ref && (planned.has(ref) || !existing.has(body[key]))) body[key] = append(ref);
                }
            }
            bodies.push(body);
            return body.name;
        }
        const selected = new Set(originals.map(append));
        return { bodies, selected };
    }

    function pasteSelected() {
        const clipboard = state.clipboard;
        if (!clipboard) return;
        const after = state.sceneList === clipboard.kind ? state.selected : -1;
        state.sceneList = clipboard.kind;
        state.tab = 'params';
        const list = currentList();
        const start = isBodyList() || after < 0 ? list.length : after + 1;
        if (isBodyList()) {
            const { bodies, selected } = pastedBodies(clipboard);
            const indices = bodies.flatMap((body, index) => selected.has(body.name) ? [start + index] : []);
            commit(() => list.push(...bodies), indices.at(-1), null, indices);
        } else {
            const items = clone(clipboard.items);
            const names = new Set([
                ...state.objects.map(bodyName),
                ...state.actions.filter((action) => ['copy', 'create'].includes(action?.op)).map(bodyName),
            ]);
            const renamed = new Map();
            for (const action of items) {
                for (const key of ['object', 'tool']) {
                    if (renamed.has(action[key])) action[key] = renamed.get(action[key]);
                }
                const name = bodyName(action);
                if (!name || !['copy', 'create'].includes(action.op)) continue;
                action.name = uniqueName(names);
                names.add(action.name);
                renamed.set(name, action.name);
            }
            const indices = items.map((_, index) => start + index);
            commit(() => list.splice(start, 0, ...items), indices.at(-1), null, indices);
        }
        status(template('Pasted {0} items', clipboard.items.length), 'ok');
        if (state.objects.some((body) => body?.source || body?.boolean)) requestNativePreview();
    }

    function deleteItem() {
        const list = currentList();
        const indices = selectedIndices();
        if (!indices.length) return;
        const next = Math.min(indices[0], list.length - indices.length - 1);
        commit(() => indices.reverse().forEach((index) => list.splice(index, 1)), next);
    }

    function apply() {
        if (state.loading || state.applyRequest || state.nativePreviewRequest) return;
        flushEdit();
        const id = ++state.requestId;
        state.applyRequest = { id, snapshot: documentSnapshot(), base: state.recipeBase };
        updateButtons();
        status(L('Applying…'));
        post({ type: 'apply', id, document: documentValue(), base: state.recipeBase });
    }

    function save() {
        if (state.inspecting) {
            post({ type: 'save' });
            return;
        }
        flushEdit();
        post({ type: 'save', document: documentValue(), base: state.recipeBase });
    }

    function openRecipe() {
        if (state.applyRequest || state.nativePreviewRequest) return;
        const open = () => post({ type: 'open' });
        if (state.dirty) confirmDialog(L('Discard unsaved changes?'), open);
        else open();
    }

    function newScene() {
        if (state.applyRequest || state.nativePreviewRequest) return;
        const reset = () => {
            receiveRecipe({ kind: 'scene', document: { version: 1, objects: [] } });
            status('');
        };
        if (state.dirty) confirmDialog(L('Discard unsaved changes?'), reset);
        else reset();
    }

    function closePalette() {
        $('palette').hidden = true;
        $('palette-search').value = '';
        const previous = state.paletteFocus;
        state.paletteFocus = null;
        if (previous && typeof previous.focus === 'function') previous.focus();
    }

    function groupHeading(container, text) {
        const heading = document.createElement('h3');
        heading.textContent = text;
        const section = document.createElement('div');
        section.className = 'palette-group';
        section.append(heading);
        container.append(section);
        return section;
    }

    function uniqueName(names = new Set(state.objects.map(bodyName))) {
        let index = 1;
        while (names.has(`Body ${index}`)) index += 1;
        return `Body ${index}`;
    }

    function addSceneItem(id) {
        const at = state.objects.length;
        let object;
        if (id === 'source') object = { name: uniqueName(), source: '' };
        else if (id === 'boolean') return openBoolean();
        else {
            const primitive = primitiveDef(id.split(':')[1]);
            if (!primitive) return;
            object = { name: uniqueName(), primitive: primitive.id };
            for (const field of primitive.fields)
                if (field.default !== undefined) object[field.key] = clone(field.default);
        }
        state.tab = 'params';
        commit(() => state.objects.push(object), at);
    }

    function moveItem(delta) {
        const list = currentList();
        const target = state.selected + delta;
        if (state.selection.size !== 1 || target < 0 || target >= list.length) return;
        commit(() => {
            const [item] = list.splice(state.selected, 1);
            list.splice(target, 0, item);
        }, target);
    }

    function applyLabels() {
        for (const element of document.querySelectorAll('[data-i18n]')) {
            const key = element.dataset.i18n;
            if (key) element.textContent = L(key);
        }
        for (const element of document.querySelectorAll('[data-i18n-title]')) {
            const key = element.dataset.i18nTitle;
            if (key) element.title = L(key);
        }
        for (const element of document.querySelectorAll('[data-i18n-aria]')) {
            const key = element.dataset.i18nAria;
            if (key) element.setAttribute('aria-label', L(key));
        }
        $('palette-search').placeholder = L('Search');
    }

    function trapFocus(container, event) {
        const focusable = [
            ...container.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        ].filter((element) => !element.disabled && element.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!container.contains(document.activeElement)) {
            event.preventDefault();
            first.focus();
            return;
        }
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    function restoreDraft() {
        let saved;
        try {
            saved = vscode.getState();
        } catch {
            return false;
        }
        if (saved?.version !== 1 || saved.mode !== 'scene' || saved.source !== '') return false;
        if (saved.document?.version !== 1 || !Array.isArray(saved.document.objects)) return false;
        setDocument(saved.document);
        if (typeof saved.recipeBase === 'string') state.recipeBase = saved.recipeBase;
        if (typeof saved.savedSnapshot === 'string') state.savedSnapshot = saved.savedSnapshot;
        return true;
    }

    function bindSceneEvents() {
        for (const button of document.querySelectorAll('[data-tab]')) {
            button.addEventListener('click', () => setTab(button.dataset.tab));
        }
        if (state.inspecting) {
            $('zoom-fit').addEventListener('click', fit3d);
            $('save-report').addEventListener('click', save);
            $('copy-json').addEventListener('click', copyJson);
            $('cancel').addEventListener('click', () => post({ type: 'cancel' }));
            window.addEventListener('keydown', (event) => {
                if (event.key.toLowerCase() === 'f' && !event.target.matches('input, textarea, select')) fit3d();
                if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    save();
                }
            });
            return;
        }
        $('new').addEventListener('click', newScene);
        $('open').addEventListener('click', openRecipe);
        $('save').addEventListener('click', save);
        $('select').addEventListener('click', () => {
            if (state.booleanEdit) closeBoolean();
            $('three-canvas').focus();
        });
        $('all').addEventListener('click', selectAll);
        $('none').addEventListener('click', () => select(-1));
        $('copySel').addEventListener('click', copySelected);
        $('pasteSel').addEventListener('click', pasteSelected);
        $('fit').addEventListener('click', fit3d);
        for (const button of document.querySelectorAll('[data-boolean]'))
            button.addEventListener('click', () => openBoolean(button.dataset.boolean));
        for (const [id, key] of [['boolean-operation', 'operation'], ['boolean-base', 'base'], ['boolean-tool', 'tool']]) {
            $(id).addEventListener('change', (event) => {
                if (!state.booleanEdit) return;
                state.booleanEdit[key] = event.target.value;
                renderBooleanPanel();
                updateButtons();
                sync3d();
            });
        }
        $('boolean-cancel').addEventListener('click', closeBoolean);
        $('boolean-apply').addEventListener('click', () => {
            const { base, tool, operation } = state.booleanEdit ?? {};
            if (base && tool && base !== tool) requestNativePreview({ action: { op: 'boolean', object: base, tool, operation } });
        });
        $('undo').addEventListener('click', undo);
        $('redo').addEventListener('click', redo);
        $('delete').addEventListener('click', deleteItem);
        $('add-item').addEventListener('click', openPalette);
        $('palette-close').addEventListener('click', closePalette);
        $('palette-cancel').addEventListener('click', closePalette);
        $('palette').addEventListener('click', (event) => {
            if (event.target === $('palette')) closePalette();
        });
        $('palette-search').addEventListener('input', renderPalette);
        $('apply').addEventListener('click', apply);
        $('scene-list').addEventListener('change', (event) => {
            flushEdit();
            state.sceneList = event.target.value;
            setSelection(-1);
            renderAll();
        });
        $('cancel').addEventListener('click', () => {
            flushEdit();
            if (state.dirty) confirmDialog(L('Discard unsaved changes?'), () => post({ type: 'cancel' }));
            else post({ type: 'cancel' });
        });
        $('confirm-cancel').addEventListener('click', () => closeConfirm(false));
        $('confirm-ok').addEventListener('click', () => closeConfirm(true));
        $('confirm').addEventListener('click', (event) => {
            if (event.target === $('confirm')) closeConfirm(false);
        });
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('beforeunload', persistDraft);
    }

    async function copyJson() {
        const json = $('json');
        try {
            await navigator.clipboard.writeText(json.value);
            status(L('Recipe JSON copied.'), 'ok');
        } catch {
            try {
                json.focus();
                json.select();
                document.execCommand('copy');
                status(L('Recipe JSON copied.'), 'ok');
            } catch {
                status(L('Copy failed.'), 'error');
            }
        }
    }

    function onKeyDown(event) {
        if (event.key === 'Escape') {
            if (!$('confirm').hidden) closeConfirm(false);
            else if (!$('palette').hidden) closePalette();
            else if (state.booleanEdit) closeBoolean();
            else select(-1);
            return;
        }
        if (event.key === 'Tab') {
            const modal = [$('confirm'), $('palette')].find((item) => !item.hidden);
            if (modal) trapFocus(modal.querySelector('.modal-card'), event);
            return;
        }
        if (!$('confirm').hidden || !$('palette').hidden) return;
        const target = event.target;
        const typing =
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable);
        if (typing) return;
        const key = event.key.toLowerCase();
        if (event.ctrlKey || event.metaKey) {
            if (key === 'z') event.shiftKey ? redo() : undo();
            else if (key === 'y') redo();
            else if (key === 's') save();
            else if (key === 'o') openRecipe();
            else if (key === 'n') newScene();
            else if (key === 'a') selectAll();
            else if (key === 'c') copySelected();
            else if (key === 'v') pasteSelected();
            else return;
        } else if (event.altKey && ['arrowup', 'arrowdown'].includes(key)) {
            moveItem(key === 'arrowup' ? -1 : 1);
        } else if (key === 'f') fit3d();
        else if ((key === 'delete' || key === 'backspace') && state.selected >= 0) deleteItem();
        else return;
        event.preventDefault();
    }

    function initScene(data) {
        state.loading = false;
        state.inspecting = data.mode === 'inspect';
        state.labels = data.labels && typeof data.labels === 'object' ? data.labels : {};
        state.primitives = data.catalog?.primitives ?? [];
        state.sceneActions = data.catalog?.sceneActions ?? [];
        state.topologySelectors = data.catalog?.topologySelectors ?? {};
        state.transform = data.catalog?.transform;
        state.recipeBase = data.recipeBase ?? '';
        state.threeUri = typeof data.three === 'string' ? data.three : '';
        state.cubeUri = typeof data.cube === 'string' ? data.cube : '';

        document.documentElement.lang = data.locale || 'en';
        document.title = data.title;
        document.body.dataset.viewCube = L('View cube');
        applyLabels();
        $('mode-title').textContent = data.title;
        $('scene-list').hidden = state.inspecting;
        $('viewport3d').hidden = false;
        let restored = false;
        if (state.inspecting) {
            state.inspectionReport = data.report;
            $('json').value = JSON.stringify(data.report, null, 2);
            state.objects = Array.isArray(data.report?.objects) ? data.report.objects : [];
            setSelection(state.objects.length ? 0 : -1);
            for (const id of ['history-tools', 'add-item', 'apply']) $(id).hidden = true;
            $('inspection-source').textContent = data.source;
            $('inspection-source').hidden = false;
            $('save-report').hidden = false;
            $('cancel').textContent = L('Close');
        } else {
            $('tab-button-json').remove();
            $('tab-json').remove();
            document.querySelector('.viewport3d-hint').remove();
            $('zoom-fit').parentElement.remove();
            for (const id of ['file-tools', 'selection-tools', 'boolean-tools']) $(id).hidden = false;
            state.savedSnapshot = documentSnapshot();
            restored = restoreDraft();
        }
        bindSceneEvents();
        renderAll();
        refreshDirty();
        update3dNotice();
        if (restored) status(L('Restored unsaved changes.'), 'ok');
        void setup3d();
    }

    function receiveRecipe(data) {
        if (data.kind !== 'scene') return;
        flushEdit();
        setDocument(data.document);
        state.booleanEdit = null;
        if (data.base && data.base !== state.recipeBase) state.clipboard = null;
        state.recipeBase = data.base ?? state.recipeBase;
        setSelection(-1);
        clearSceneResult();
        state.history.length = 0;
        state.future.length = 0;
        state.savedSnapshot = documentSnapshot();
        state.tab = 'params';
        renderAll();
        refreshDirty();
        sync3d(true);
        persistDraft();
        const errors = Array.isArray(data.errors) ? data.errors : [];
        status(errors.length ? errors.join('\n') : L('Recipe loaded.'), errors.length ? 'error' : 'ok');
        if (!errors.length && (state.actions.length || state.objects.some((body) => body?.source || body?.boolean)))
            requestNativePreview();
    }

    const loadingTimer = setTimeout(() => {
        $('loading').hidden = true;
        status(L('The editor did not receive the scene in time.'), 'error');
    }, 15000);

    window.addEventListener('message', ({ data }) => {
        if (!data || typeof data.type !== 'string') return;
        if (data.type === 'init') {
            clearTimeout(loadingTimer);
            $('loading').hidden = true;
            if ((data.mode === 'scene' || data.mode === 'inspect') && state.loading) initScene(data);
            return;
        }
        if (state.loading) return;
        switch (data.type) {
            case 'inspection-preview':
                if (!state.inspecting) break;
                if (data.error) status(String(data.error), 'error');
                else {
                    state.nativePreview = data;
                    sync3d(true);
                    if (!data.meshes?.length) status(L('No visible bodies in the MiniCAD result.'));
                }
                break;
            case 'report-saved':
                if (state.inspecting) status(template('Saved JSON to {0}', data.path), 'ok');
                break;
            case 'native-preview': {
                const request = state.nativePreviewRequest;
                if (!request || request.id !== data.id) break;
                state.nativePreviewRequest = null;
                updateButtons();
                if (request.snapshot !== documentSnapshot() || request.base !== state.recipeBase) {
                    status(L(request.action ? 'The scene changed during the Boolean operation. Apply again.'
                        : 'The recipe changed; the preview was discarded.'));
                } else if (data.error) {
                    status(String(data.error), 'error');
                } else if (request.action) {
                    const selected = state.actions.length;
                    state.booleanEdit = null;
                    state.sceneList = 'actions';
                    commit(() => state.actions.push(request.action), selected, data);
                    status(template('Boolean applied: {0}', request.action.object), 'ok');
                } else {
                    state.nativePreview = cacheNativePreview(data);
                    renderAll();
                    if (!request.history) sync3d(true);
                    status(request.history ? '' : L('Recipe loaded.'), request.history ? '' : 'ok');
                }
                break;
            }
            case 'topology': {
                const request = state.topologyRequest;
                if (!request || request.id !== data.id) break;
                state.topologyRequest = null;
                if (request.snapshot !== documentSnapshot() || request.base !== state.recipeBase || request.index !== state.selected) {
                    status(L('The recipe changed; the preview was discarded.'));
                } else if (data.error) {
                    status(data.error, 'error');
                } else {
                    state.topologyReport = data.report;
                    updateButtons();
                    $('native-report').open = true;
                    status('');
                }
                break;
            }
            case 'loaded':
                receiveRecipe(data);
                break;
            case 'invalid':
            case 'error':
                status(String(data.message ?? ''), 'error');
                break;
            case 'apply-checked': {
                const request = state.applyRequest;
                if (!request || request.id !== data.id) break;
                state.applyRequest = null;
                updateButtons();
                if (request.snapshot !== documentSnapshot() || request.base !== state.recipeBase) {
                    status(L('The recipe changed during validation. Apply again.'));
                } else if (data.error) {
                    status(String(data.error), 'error');
                } else {
                    post({ type: 'confirm-apply', id: data.id });
                }
                break;
            }
            case 'saved':
                state.savedSnapshot = data.snapshot;
                refreshDirty();
                persistDraft();
                status(template('Saved JSON to {0}', data.path), 'ok');
                break;
        }
    });

    post({ type: 'ready' });
})();
