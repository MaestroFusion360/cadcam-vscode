/* global acquireVsCodeApi */
(() => {
    'use strict';

    const vscode = acquireVsCodeApi();
    const $ = (id) => document.getElementById(id);
    const RAD = Math.PI / 180;
    const state = {
        mode: 'create',
        labels: {},
        locale: 'en',
        operations: [],
        primitives: [],
        sceneActions: [],
        sceneList: 'objects',
        documentFields: { version: 1 },
        recipeBase: '',
        actionsPresent: false,
        contourFields: [],
        fasteners: null,
        fastenerError: '',
        fastenersRequested: false,
        applyRequest: null,
        actions: [],
        objects: [],
        profile: null,
        source: '',
        base: { entities: [], bounds: undefined, profiles: [], warnings: [] },
        selected: -1,
        tab: 'list',
        tool: 'line',
        draft: null,
        scale: 6,
        pan: { x: 0, y: 0 },
        pointer: null,
        snap: true,
        gridSize: 10,
        history: [],
        future: [],
        dirty: false,
        savedSnapshot: null,
        picked: new Set(),
        pickedPoints: new Map(),
        hiddenLayers: new Set(),
        shownLayers: new Set(),
        currentLayer: '0',
        pickMode: null,
        pickKind: null,
        pendingPicks: [],
        hoverEdge: null,
        baseBytes: '',
        cadUri: '',
        drawingAdapter: '',
        cadScene: null,
        cadKey: '',
        cadLoading: false,
        cadError: '',
        baseLoaded: false,
        restoredLayers: false,
        profileReport: null,
        threeUri: '',
        cubeUri: '',
        view3d: null,
        threeLoading: false,
        editSnapshot: null,
        editTimer: 0,
        theme: null,
        drawQueued: false,
        nativePreview: null,
        nativePreviewRequest: null,
        nativePreviewId: 0,
        cadFrame: null,
        cadDesired: null,
        cadStageRequest: null,
        cadStageTimer: 0,
        cadFrames: new Map(),
        cadPicker: null,
        cadFramed: false,
        cadAutoFit: true,
        loading: true,
        paletteFocus: null,
    };
    const canvas = $('canvas');
    const ctx = canvas.getContext('2d');
    const pointerDown = { active: false, x: 0, y: 0, button: 0, moved: false, id: -1 };
    let paintRect = null;
    const rectOf = () => paintRect ?? canvas.getBoundingClientRect();
    let uid = 0;
    const nextId = (prefix) => `f-${prefix}-${(uid += 1)}`;
    let pendingConfirm = null;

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

    const L = (key, fallback) => state.labels[key] || fallback || key;
    const template = (key, ...args) =>
        L(key).replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match));
    const post = (value) => vscode.postMessage(value);
    const clone = (value) => JSON.parse(JSON.stringify(value));
    const isPoint = (value) =>
        Array.isArray(value) &&
        value.length === 2 &&
        value.every((item) => typeof item === 'number' && Number.isFinite(item));
    const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
    const num = (value) =>
        value === '' || value === null || value === undefined
            ? undefined
            : Number.isFinite(Number(value))
              ? Number(value)
              : undefined;
    const opDef = (op) => (isSceneMode() ? state.sceneActions : state.operations).find((item) => item.op === op);
    const primitiveDef = (id) => state.primitives.find((item) => item.id === id);
    const isProfileMode = () => state.mode === 'extrude' || state.mode === 'revolve';
    const isSceneMode = () => state.mode === 'scene';
    const layerName = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '0');
    const isLayerVisible = (value) => {
        const name = layerName(value);
        return !state.hiddenLayers.has(name) &&
            (state.shownLayers.has(name) || state.cadFrame?.layers.find((layer) => layer.name === name)?.visible !== false);
    };
    const isBodyList = () => isSceneMode() && state.sceneList === 'objects';
    const currentList = () => (isBodyList() ? state.objects : isProfileMode() ? state.base.profiles : state.actions);
    const isCadMode = () => !isSceneMode() && !isProfileMode();

    function status(text, kind = '') {
        $('status').textContent = text || '';
        $('status').className = kind;
    }

    /* ------------------------------------------------------------- history */
    const serialize = () => JSON.stringify({ actions: state.actions, objects: state.objects, profile: state.profile, actionsPresent: state.actionsPresent });
    const documentSnapshot = () => JSON.stringify(documentValue());
    function refreshDirty() {
        state.dirty = state.savedSnapshot !== null && documentSnapshot() !== state.savedSnapshot;
        $('dirty').hidden = !state.dirty;
    }
    function persistDraft() {
        if (state.loading) return;
        try {
            vscode.setState({
                version: 1,
                mode: state.mode,
                source: state.source,
                document: documentValue(),
                recipeBase: state.recipeBase,
                savedSnapshot: state.savedSnapshot,
                snap: state.snap,
                gridSize: state.gridSize,
                hiddenLayers: [...state.hiddenLayers],
                shownLayers: [...state.shownLayers],
                currentLayer: state.currentLayer,
            });
        } catch {
            // Draft persistence is best effort; never break editing for it.
        }
    }
    function updateHistory() {
        $('undo').disabled = !state.history.length;
        $('redo').disabled = !state.future.length;
    }
    function pushHistory(previous) {
        if (!previous || previous === serialize()) return;
        state.history.push(previous);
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
    function clearGeometrySelection() {
        stopCadPicking();
        state.picked.clear();
        state.pickedPoints.clear();
        state.pendingPicks = [];
        state.hoverEdge = null;
        if (state.pickMode) {
            state.pickKind = 'auto';
            updateCornerPanel();
        }
        for (const button of document.querySelectorAll('[data-use-picked]')) {
            button.disabled = true;
            button.textContent = `${L('Use picked')} (0)`;
        }
        state.nativePreview = null;
        state.topologyReport = null;
        state.regionPick = undefined;
    }
    function commit(mutate, select) {
        flushEdit();
        const previous = serialize();
        mutate();
        clearGeometrySelection();
        pushHistory(previous);
        if (select !== undefined) state.selected = select;
        refreshDirty();
        persistDraft();
        renderAll();
    }
    function edit(mutate) {
        if (!state.editSnapshot) state.editSnapshot = serialize();
        mutate();
        if (!isCadMode()) clearGeometrySelection();
        syncCadStage();
        refreshDirty();
        renderList();
        renderJson();
        renderLayerList();
        updateButtons();
        draw();
        sync3d();
        if (state.editTimer) clearTimeout(state.editTimer);
        state.editTimer = setTimeout(() => {
            state.editTimer = 0;
            if (state.editSnapshot) {
                pushHistory(state.editSnapshot);
                state.editSnapshot = null;
            }
            persistDraft();
        }, 600);
    }
    function undo() {
        flushEdit();
        const previous = state.history.pop();
        if (!previous) return;
        state.future.push(serialize());
        Object.assign(state, JSON.parse(previous));
        clearGeometrySelection();
        state.selected = Math.min(state.selected, currentList().length - 1);
        refreshDirty();
        persistDraft();
        renderAll();
    }
    function redo() {
        flushEdit();
        const next = state.future.pop();
        if (!next) return;
        state.history.push(serialize());
        Object.assign(state, JSON.parse(next));
        clearGeometrySelection();
        state.selected = Math.min(state.selected, currentList().length - 1);
        refreshDirty();
        persistDraft();
        renderAll();
    }

    /* --------------------------------------------------------------- layout */
    const commandGroups = [
        { id: 'modify-ops', ops: ['move', 'rotate', 'scale', 'mirror', 'offset', 'trim', 'join', 'delete'] },
        { id: 'annotation-ops', ops: ['hatch', 'table', 'requirements', 'fastener'] },
        { id: 'layer-ops', ops: ['layer'] },
    ];
    const commandIcons = {
        move: '<path d="M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>',
        rotate: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v5h-5"/>',
        scale: '<path d="M4 20L20 4"/><path d="M20 4h-6M20 4v6M4 20h6M4 20v-6"/>',
        mirror: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M10 5v14H3zM14 5v14h7z"/>',
        offset: '<path d="M4 12A8 8 0 0 1 12 20"/><path d="M4 8A12 12 0 0 1 16 20"/><path d="M4 4A16 16 0 0 1 20 20"/>',
        trim: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M8.2 8.2L12 12M20 4L8.2 15.8M14.8 14.8L20 20"/>',
        join: '<path d="M9 15l6-6"/><path d="M8 11l-3 3a3 3 0 0 0 4.2 4.2l3-3"/><path d="M16 13l3-3a3 3 0 0 0-4.2-4.2l-3 3"/>',
        delete: '<path d="M4 20h16"/><path d="M7 16l9-9 4 4-7 7H7z"/>',
        hatch: '<rect x="4" y="4" width="16" height="16" rx="1"/><path d="M6.5 13.5l7-7M6.5 19l12.5-12.5M12 19l7.5-7.5"/>',
        table: '<rect x="3" y="4" width="18" height="16" rx="1.5"/><path d="M3 10h18M9 10v10M15 10v10"/>',
        requirements: '<path d="M6 3h9l4 4v14H6z"/><path d="M9 11h7M9 15h7M9 7h3"/>',
        fastener: '<path d="M9 3h6l2 4-2 4H9L7 7z"/><path d="M12 11v9M9.5 14h5M9.5 17h5"/>',
        layer: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12l9 5 9-5M3 16l9 5 9-5"/>',
    };
    function renderCommandBar() {
        const cad = isCadMode();
        for (const id of ['modify-tools', 'annotation-tools', 'layer-tools']) {
            const group = $(id);
            if (group) group.hidden = !cad;
        }
        if (!cad) return;
        const definitions = new Map((state.operations ?? []).map((operation) => [operation.op, operation]));
        for (const group of commandGroups) {
            const target = $(group.id);
            if (!target) continue;
            target.replaceChildren();
            for (const op of group.ops) {
                const definition = definitions.get(op);
                if (!definition || (definition.mode !== state.mode && definition.mode !== 'both')) continue;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'tool';
                button.dataset.op = op;
                const label = definition.label || op;
                button.title = label;
                button.setAttribute('aria-label', label);
                button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${commandIcons[op] ?? '<path d="M4 20L20 4"/>'}</svg>`;
                button.addEventListener('click', () => addOperation(op));
                target.append(button);
            }
        }
    }
    function renderAll() {
        syncCadStage();
        updateModeUi();
        renderCommandBar();
        renderList();
        renderForm();
        renderJson();
        renderLayerNames();
        renderLayerList();
        updateButtons();
        draw();
        sync3d();
    }
    function updateModeUi() {
        const titles = {
            create: L('Create Drawing'),
            edit: L('Edit Drawing Geometry'),
            scene: L('Build 3D Model'),
            extrude: L('Extrude Closed Profiles'),
            revolve: L('Revolve Closed Profiles'),
        };
        $('mode-title').textContent = titles[state.mode] ?? state.mode;
        const kind = isSceneMode()
            ? L('scene recipe v1')
            : isProfileMode()
              ? L('native 3d command')
              : L('CAD recipe v1');
        $('mode-kind').textContent = state.source ? `${kind} · ${state.source.split(/[\\/]/).pop()}` : kind;
        $('scene-list').hidden = !isSceneMode();
        $('scene-list').value = state.sceneList;
        $('list-title').textContent = isBodyList() ? L('Bodies') : isProfileMode() ? L('Profiles') : L('Steps');
        $('add-item').hidden = isProfileMode() || isCadMode();
        $('add-item').textContent = `+ ${isBodyList() ? L('Add body') : isSceneMode() ? L('Add action') : L('Add operation')}`;
        $('apply').textContent = isProfileMode() ? L('Apply parameters') : L('Apply');
        $('save').hidden = isProfileMode();
        $('open-recipe').hidden = isProfileMode();
        $('tab-button-layers').hidden = isSceneMode();
        $('geometry-tools').hidden = isSceneMode() || isProfileMode();
        $('fillet-tool').hidden = isSceneMode() || isProfileMode();
        $('chamfer-tool').hidden = isSceneMode() || isProfileMode();
        $('stage').hidden = false;
        $('canvas').hidden = isSceneMode();
        $('viewport3d').hidden = !isSceneMode();
        $('grid-size').disabled = isSceneMode();
        $('snap').disabled = isSceneMode();
        $('delete').disabled = isProfileMode();
        $('coords').hidden = isSceneMode();
        $('list-empty').textContent = isBodyList()
            ? L('No bodies yet.')
            : isProfileMode()
              ? L('No profiles yet.')
              : L('No operations yet.');
        document.body.classList.toggle('scene-mode', isSceneMode());
        update3dNotice();
    }
    function renderList() {
        const list = $('item-list');
        list.replaceChildren();
        if (isProfileMode()) {
            $('item-count').textContent = String(state.base.profiles.length);
            $('list-empty').hidden = state.base.profiles.length > 0;
            const selected = new Set(Array.isArray(state.profile?.handles) ? state.profile.handles : []);
            state.base.profiles.forEach((profile, index) => {
                const active = profile.handles.some((handle) => selected.has(String(handle).toUpperCase()));
                const item = document.createElement('li');
                item.className = `item${active ? ' selected' : ''}`;
                item.tabIndex = 0;
                const number = document.createElement('span');
                number.className = 'item-number';
                number.textContent = String(index + 1);
                const main = document.createElement('div');
                main.className = 'item-main';
                const title = document.createElement('div');
                title.className = 'item-title';
                title.textContent = `${L('Profile')} ${index + 1} · ${profile.layer ?? '0'}`;
                const summary = document.createElement('div');
                summary.className = 'item-summary';
                const area = Number(profile.area);
                summary.textContent = `${profile.closed ? L('Closed') : L('Open')} · ${profile.handles.length} ${L('entities')}${
                    Number.isFinite(area) ? ` · ${area.toFixed(1)} mm²` : ''
                }`;
                main.append(title, summary);
                item.append(number, main);
                item.addEventListener('click', () => toggleProfile(profile.handles));
                item.addEventListener('keydown', (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        toggleProfile(profile.handles);
                    }
                });
                list.append(item);
            });
            return;
        }
        const items = currentList();
        $('item-count').textContent = String(items.length);
        $('list-empty').hidden = items.length > 0;
        items.forEach((raw, index) => {
            const item = raw && typeof raw === 'object' ? raw : {};
            const li = document.createElement('li');
            li.className = `item${state.selected === index ? ' selected' : ''}`;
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
            if (isBodyList()) {
                title.textContent = item.name || L('Body');
                summary.textContent = sceneSummary(item);
            } else {
                const definition = opDef(item.op);
                title.textContent = definition
                    ? L(definition.label, definition.label)
                    : item.op
                      ? String(item.op)
                      : L('invalid object');
                summary.textContent = isSceneMode() ? item.object || '' : actionSummary(item);
            }
            main.append(title, summary);
            li.append(number, main);
            li.addEventListener('click', () => select(index));
            li.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select(index);
                }
            });
            list.append(li);
        });
    }
    function updateButtons() {
        updateCadPickControls();
        const selected = isProfileMode() ? null : currentList()[state.selected];
        const picked = pickedCadEntities();
        const annotation = picked.length === 1 && isAnnotation(picked[0]);
        const selectionCanModify = canAppendUsingSelection();
        $('delete').disabled = isProfileMode() || (isCadMode() ? !picked.length || !selectionCanModify : !selected);
        $('edit-annotation').hidden = !annotation;
        $('edit-annotation').disabled = !selectionCanModify || Boolean(state.annotationRequest);
        const editAnnotation = L(picked[0]?.type === 'HATCH' ? 'Edit hatch'
            : ['TEXT', 'MTEXT'].includes(picked[0]?.type) ? 'Edit text' : 'Edit annotation');
        $('edit-annotation').title = editAnnotation;
        $('edit-annotation').setAttribute('aria-label', editAnnotation);
        $('dirty').hidden = !state.dirty;
        $('apply').disabled = state.loading || Boolean(state.applyRequest);
        const report = state.topologyReport ?? state.nativePreview?.report;
        $('native-report').hidden = !report;
        $('native-report-json').textContent = report ? JSON.stringify(report, null, 2) : '';
        $('duplicate-item').disabled = !selected || isProfileMode();
        $('move-up').disabled = !selected || state.selected <= 0;
        $('move-down').disabled = !selected || state.selected >= currentList().length - 1;
        $('delete-item').disabled = !selected || isProfileMode();
        let editorTitle = isProfileMode() ? L('Profiles') : L('Parameters');
        if (selected) {
            const label = isBodyList()
                ? selected.name || L('Body')
                : (opDef(selected.op)?.label ?? selected.op ?? L('invalid object'));
            editorTitle = `${state.selected + 1}. ${L(label, label)}`;
        }
        $('editor-title').textContent = editorTitle;
        $('editor-badge').textContent =
            selected && !isSceneMode() ? L(opDef(selected.op)?.mode ?? '', opDef(selected.op)?.mode ?? '') : '';
        updateHistory();
    }
    function select(index) {
        stopCadPicking();
        if (state.pickKind) clearCornerTool();
        flushEdit();
        if (state.selected !== index && state.nativePreview?.prefix !== index) clearGeometrySelection();
        state.topologyReport = null;
        state.selected = index;
        state.tab = 'params';
        renderAll();
        const action = isCadMode() && state.actions[index];
        const field = action && initialCadField(action);
        if (field) beginCadPicking(action, field);
    }
    function setTab(tab) {
        state.tab = tab;
        for (const button of document.querySelectorAll('[data-tab]')) {
            const active = button.dataset.tab === tab;
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', String(active));
        }
        for (const name of ['list', 'params', 'json', 'layers']) $(`tab-${name}`).hidden = state.tab !== name;
    }

    /* ---------------------------------------------------------------- forms */
    function renderForm() {
        setTab(state.tab);
        const form = $('form');
        form.replaceChildren();
        $('form-empty').hidden = false;
        if (isProfileMode()) {
            $('form-empty').hidden = true;
            renderProfileForm(form);
            return;
        }
        const item = currentList()[state.selected];
        if (!item) return;
        $('form-empty').hidden = true;
        if (isBodyList()) renderSceneForm(form, item);
        else renderActionForm(form, item);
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
            case 'multiline':
            case 'reference': {
                const input = document.createElement(field.kind === 'multiline' ? 'textarea' : 'input');
                if (field.kind !== 'multiline') input.type = 'text';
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
            case 'point':
            case 'vector': {
                const count = field.count ?? (field.kind === 'vector' ? 3 : 2);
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
            case 'axis': {
                const validAxis =
                    Array.isArray(value) && value.length === 2 && value.every((item) => Array.isArray(item));
                let current = validAxis
                    ? value.map((item) => [...item])
                    : [
                          [0, 0],
                          [100, 0],
                      ];
                const grid = document.createElement('div');
                grid.className = 'number-grid';
                grid.style.gridTemplateColumns = '1fr 1fr';
                current.forEach((point, pointIndex) => {
                    const cell = document.createElement('label');
                    cell.textContent = `${L('Point')} ${pointIndex + 1}`;
                    const inputs = document.createElement('div');
                    inputs.className = 'number-grid';
                    inputs.style.gridTemplateColumns = '1fr 1fr';
                    for (const axis of [0, 1]) {
                        const input = document.createElement('input');
                        input.type = 'number';
                        input.step = 'any';
                        input.value = isNumber(Number(point[axis])) ? String(Number(point[axis])) : '0';
                        input.addEventListener('input', () => {
                            const next = current.map((item) => [...item]);
                            next[pointIndex][axis] = num(input.value);
                            current = next;
                            change(next);
                        });
                        inputs.append(input);
                    }
                    cell.append(inputs);
                    grid.append(cell);
                });
                row.append(label, grid);
                break;
            }
            case 'vertices': {
                let current = Array.isArray(value)
                    ? value.map((vertex) => (Array.isArray(vertex) ? [...vertex] : [0, 0, 0]))
                    : [
                          [0, 0, 0],
                          [50, 0, 0],
                      ];
                const table = document.createElement('table');
                table.className = 'vertex-table';
                const head = document.createElement('thead');
                const headRow = document.createElement('tr');
                for (const text of ['#', 'X', 'Y', L('Bulge'), '']) {
                    const th = document.createElement('th');
                    th.textContent = text;
                    headRow.append(th);
                }
                head.append(headRow);
                table.append(head);
                const body = document.createElement('tbody');
                current.forEach((vertex, index) => {
                    const tr = document.createElement('tr');
                    const number = document.createElement('td');
                    number.textContent = String(index + 1);
                    tr.append(number);
                    for (const axis of [0, 1, 2]) {
                        const cell = document.createElement('td');
                        const input = document.createElement('input');
                        input.type = 'number';
                        input.step = 'any';
                        input.value = isNumber(Number(vertex[axis]))
                            ? String(Number(vertex[axis]))
                            : axis === 2
                              ? '0'
                              : '';
                        input.addEventListener('input', () => {
                            const next = current.map((item) => [...item]);
                            next[index][axis] = num(input.value);
                            if (axis === 2 && next[index][axis] === undefined) next[index][2] = 0;
                            current = next;
                            change(next);
                        });
                        cell.append(input);
                        tr.append(cell);
                    }
                    const removeCell = document.createElement('td');
                    const remove = document.createElement('button');
                    remove.type = 'button';
                    remove.textContent = '×';
                    remove.addEventListener('click', () => {
                        if (current.length <= 2) return;
                        change(current.filter((_, itemIndex) => itemIndex !== index));
                        renderForm();
                    });
                    removeCell.append(remove);
                    tr.append(removeCell);
                    body.append(tr);
                });
                table.append(body);
                row.append(label, table);
                const add = document.createElement('button');
                add.type = 'button';
                add.textContent = `+ ${L('Add vertex')}`;
                add.addEventListener('click', () => {
                    change([...current, [0, 0, 0]]);
                    renderForm();
                });
                row.append(add);
                break;
            }
            case 'selection': {
                row.append(label);
                row.append(renderSelection(field, value, change));
                break;
            }
            case 'picks': {
                row.append(label);
                row.append(renderPicks(value, field.count ?? 2, change, field.key));
                break;
            }
            case 'items':
                row.append(label, renderRequirements(value, change));
                break;
            case 'cells':
                row.append(label, renderCells(value, change));
                break;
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
            case 'corners':
                row.append(label, renderCorners(value, change));
                break;
            case 'selector':
                row.append(label, renderSelector(value, change, field.depth ?? 0));
                break;
            case 'parameterMap':
                row.append(label, renderParameterMap(value, change));
                break;
            case 'layer': {
                const input = document.createElement('input');
                input.type = 'text';
                input.value = value === undefined || value === null ? '' : String(value);
                input.setAttribute('list', 'layer-names');
                input.addEventListener('input', () => change(input.value));
                row.append(label, input);
                break;
            }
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
        if (['array', 'corners', 'items', 'cells'].includes(field.kind)) return [];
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

    function renderRequirements(value, change) {
        return renderArray(value, change, (item, update) => {
            const box = document.createElement('div');
            let current = item;
            const draw = () => {
                const text = document.createElement('textarea');
                const catalogue = current && typeof current === 'object';
                text.value = catalogue ? current.catalog ?? '' : (current ?? '');
                text.setAttribute('aria-label', L(catalogue ? 'Catalogue key' : 'Requirement text'));
                text.addEventListener('input', () => {
                    current = catalogue ? { ...current, catalog: text.value } : text.value;
                    update(current);
                });
                box.replaceChildren(choiceInput([['text', L('Requirement text')], ['catalog', L('Catalogue key')]],
                    catalogue ? 'catalog' : 'text', (kind) => {
                        current = kind === 'text' ? '' : { catalog: '' };
                        update(current);
                        draw();
                    }), text);
            };
            draw();
            return box;
        }, () => '', { ordered: true, empty: true });
    }

    function renderCells(value, change) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let cells = Array.isArray(value) && value.every(Array.isArray) ? value.map((row) => [...row]) : undefined;
        const update = (next) => {
            cells = next;
            change(cells);
            draw();
        };
        const draw = () => {
            box.replaceChildren();
            if (!cells?.length) {
                box.append(editorButton('Set cells', () => update([['']])));
                return;
            }
            const grid = document.createElement('div');
            grid.className = 'table-grid';
            const table = document.createElement('table');
            cells.forEach((row, r) => {
                const tr = table.insertRow();
                const heading = document.createElement('th');
                heading.textContent = String(r);
                tr.append(heading);
                row.forEach((value, c) => {
                    const input = document.createElement('textarea');
                    input.rows = 2;
                    input.value = value === null ? 'None' : typeof value === 'string' ? value : String(value);
                    input.setAttribute('aria-label', template('Row {0}, column {1}', r, c));
                    input.addEventListener('input', () => {
                        cells = cells.map((row, ri) => ri === r ? row.map((cell, ci) => ci === c ? input.value : cell) : row);
                        change(cells);
                    });
                    tr.insertCell().append(input);
                });
            });
            grid.append(table);
            const buttons = document.createElement('div');
            buttons.className = 'inline-actions';
            const addRow = editorButton('Add row', () => update([...cells, cells[0].map(() => '')]));
            addRow.disabled = cells.length >= 100;
            const addColumn = editorButton('Add column', () => update(cells.map((row) => [...row, ''])));
            addColumn.disabled = cells[0].length >= 50;
            const removeRow = editorButton('Remove last row', () => update(cells.slice(0, -1)));
            removeRow.disabled = cells.length < 2;
            const removeColumn = editorButton('Remove last column', () => update(cells.map((row) => row.slice(0, -1))));
            removeColumn.disabled = cells[0].length < 2;
            buttons.append(addRow, addColumn, removeRow, removeColumn, editorButton('Unset', () => update(undefined)));
            box.append(grid, buttons);
        };
        draw();
        return box;
    }

    function renderCorners(value, change) {
        return renderArray(value, change, (item, update) => {
            const box = document.createElement('div');
            let corner = item;
            const draw = () => {
                const edges = Array.isArray(corner?.picks);
                const apply = (picks) => update(edges ? { ...corner, picks } : { ...corner, ...picks[0] });
                box.replaceChildren(choiceInput([['rectangle', L('Rectangle corner')], ['edges', L('Two edges')]],
                    edges ? 'edges' : 'rectangle', (kind) => {
                        corner = kind === 'edges' ? { picks: [] } : { handle: '', point: [0, 0] };
                        update(corner);
                        draw();
                    }), renderPicks(edges ? corner.picks : [corner], edges ? 2 : 1, (picks) => {
                        const next = picks.map((pick) => {
                            if (edges) return pick;
                            const { segment, ...rectangle } = pick;
                            return rectangle;
                        });
                        apply(next);
                    }, 'corners'));
            };
            draw();
            return box;
        }, () => ({ handle: '', point: [0, 0] }), { ordered: true });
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

    function renderSelection(field, value, change) {
        let selection = value && typeof value === 'object' ? { ...value } : {};
        const box = document.createElement('div');
        box.className = 'selection-box';
        const action = state.actions[state.selected];
        const pick = editorButton('Select on drawing', () => beginCadPicking(action, field, change));
        const advanced = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = Object.keys(selection).length ? L('Selection filters (configured)') : L('Selection filters');
        advanced.append(summary);
        const set = (next) => {
            selection = next;
            change(Object.keys(next).length ? next : undefined);
        };
        const manual = document.createElement('div');
        manual.className = 'field-row';
        const manualLabel = document.createElement('label');
        manualLabel.textContent = L('Handles');
        const handles = document.createElement('input');
        handles.type = 'text';
        handles.placeholder = 'AB, AC';
        handles.value = Array.isArray(selection.handles) ? selection.handles.join(', ') : '';
        handles.addEventListener('input', () => {
            const values = handles.value.split(/[\s,]+/).filter(Boolean).map((item) => item.toUpperCase());
            set(values.length ? { handles: [...new Set(values)] } : {});
        });
        manual.append(manualLabel, handles);
        const layers = document.createElement('div');
        layers.className = 'field-row';
        const layersLabel = document.createElement('label');
        layersLabel.textContent = L('Layers');
        const layersInput = document.createElement('input');
        layersInput.type = 'text';
        layersInput.placeholder = 'OUTLINE, HOLES';
        layersInput.value = Array.isArray(selection.layers) ? selection.layers.join(', ') : '';
        layersInput.addEventListener('input', () => {
            const next = {
                ...selection,
                layers: layersInput.value
                    .split(/[,;\n]+/)
                    .map((item) => item.trim())
                    .filter(Boolean),
            };
            if (!next.layers.length) delete next.layers;
            delete next.handles;
            handles.value = '';
            set(next);
        });
        layers.append(layersLabel, layersInput);
        const types = document.createElement('div');
        types.className = 'field-row';
        const typesLabel = document.createElement('label');
        typesLabel.textContent = L('Entity types');
        const typesInput = document.createElement('input');
        typesInput.type = 'text';
        typesInput.placeholder = 'CIRCLE, LWPOLYLINE';
        typesInput.value = Array.isArray(selection.types) ? selection.types.join(', ') : '';
        typesInput.addEventListener('input', () => {
            const next = {
                ...selection,
                types: typesInput.value
                    .split(/[,;\n]+/)
                    .map((item) => item.trim())
                    .filter(Boolean),
            };
            if (!next.types.length) delete next.types;
            delete next.handles;
            handles.value = '';
            set(next);
        });
        types.append(typesLabel, typesInput);
        box.append(pick);
        if (selection.handles?.length) box.append(hint(template('Selected objects: {0}', selection.handles.length)));
        advanced.append(manual, layers, types);
        for (const field of state.contourFields) {
            advanced.append(renderField(field, selection[field.key], (value) => {
                const next = { ...selection, [field.key]: value };
                if (value === undefined) delete next[field.key];
                delete next.handles;
                handles.value = '';
                set(next);
            }));
        }
        box.append(advanced);
        return box;
    }
    function renderPicks(value, count, change, key) {
        let picks = Array.isArray(value) ? value.map((pick) => ({ ...pick })) : [];
        const box = document.createElement('div');
        box.className = 'selection-box pick-list';
        if (isCadMode() && key) {
            box.append(editorButton('Pick on drawing', () =>
                beginCadPicking(state.actions[state.selected], { key, kind: 'picks', count }, change, false)));
        } else if (state.picked.size && picks.length < count) {
            const usePicked = document.createElement('button');
            usePicked.type = 'button';
            usePicked.dataset.usePicked = '';
            usePicked.textContent = `${L('Use picked')} (${state.picked.size})`;
            usePicked.addEventListener('click', () => {
                const next = [...picks];
                for (const handle of state.picked) {
                    if (next.length >= count) break;
                    const picked = state.pickedPoints.get(handle);
                    if (picked) next.push({ ...picked, point: [...picked.point] });
                }
                change(next);
                renderForm();
            });
            box.append(usePicked);
        }
        picks.forEach((pick, index) => {
            const row = document.createElement('div');
            row.className = 'field-row';
            const label = document.createElement('label');
            label.textContent = `${L('Pick')} ${index + 1}`;
            const handle = document.createElement('input');
            handle.type = 'text';
            handle.placeholder = 'AB';
            handle.value = pick.handle ?? '';
            handle.addEventListener('input', () => {
                picks[index].handle = handle.value.trim().toUpperCase();
                change(picks);
            });
            const x = document.createElement('input');
            x.type = 'number';
            x.placeholder = 'X';
            x.value = pick.point?.[0] ?? '';
            x.addEventListener('input', () => {
                picks[index].point = [num(x.value), num(picks[index].point?.[1])];
                change(picks);
            });
            const y = document.createElement('input');
            y.type = 'number';
            y.placeholder = 'Y';
            y.value = pick.point?.[1] ?? '';
            y.addEventListener('input', () => {
                picks[index].point = [num(picks[index].point?.[0]), num(y.value)];
                change(picks);
            });
            const segment = document.createElement('input');
            segment.type = 'number';
            segment.step = '1';
            segment.placeholder = L('Segment');
            segment.value = pick.segment ?? '';
            segment.addEventListener('input', () => {
                const value = num(segment.value);
                if (value === undefined) delete picks[index].segment;
                else picks[index].segment = value;
                change(picks);
            });
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = '×';
            remove.addEventListener('click', () => {
                change(picks.filter((_, itemIndex) => itemIndex !== index));
                renderForm();
            });
            row.append(label, handle, x, y, segment, remove);
            box.append(row);
        });
        if (picks.length < count) {
            const add = document.createElement('button');
            add.type = 'button';
            add.textContent = `+ ${L('Add pick')}`;
            add.addEventListener('click', () => {
                change([...picks, { handle: '', point: [0, 0] }]);
                renderForm();
            });
            box.append(add);
        }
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
        if (action.op === 'fastener' && !isSceneMode()) {
            if (!state.fastenersRequested) {
                state.fastenersRequested = true;
                post({ type: 'fastener-catalog' });
            }
            if (!state.fasteners) section.append(hint(state.fastenerError
                ? `${L('Enter catalogue values for MiniCAD to validate during preview and apply.')} ${state.fastenerError}`
                : L('Loading the MiniCAD fastener catalogue…')));
        }
        for (const field of definition.fields) {
            if (!isSceneMode() && action.op === 'trim' && field.key === 'cutters' && action.mode !== 'segment' && !action.cutters) continue;
            const spec = cadField(action, field);
            const choices = action.op === 'fastener' && !isSceneMode() ? fastenerChoices(action, field.key) : undefined;
            const set = (value) => setActionField(field.key, value);
            if (choices !== undefined) {
                const { row, label } = fieldRow(L(spec.label), spec.required);
                const input = choiceInput([['', L(spec.required ? 'Select' : 'Default')], ...choices.map((value) => [String(value), String(value)])],
                    String(action[field.key] ?? ''), (next) => set(next === '' ? undefined : spec.kind === 'text' ? next : Number(next)));
                input.id = nextId(field.key);
                label.htmlFor = input.id;
                row.append(label, input);
                section.append(row);
                continue;
            }
            const existing = state.annotationFields?.action === action ? state.annotationFields.fields[field.key] : undefined;
            const value = Object.hasOwn(action, field.key) ? action[field.key] : existing;
            section.append(renderField(spec, value, set));
            if (isCadMode() && ['point', 'axis'].includes(spec.kind)) {
                section.append(editorButton(template('Pick {0} on drawing', spec.label), () =>
                    beginCadPicking(action, spec, set)));
            }
        }
        if (isSceneMode() && definition.fields.some((field) => ['select', 'face', 'first', 'reference_face', 'indices'].includes(field.key))) {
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
                const id = ++state.nativePreviewId;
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

    // MiniCAD cad fasteners reports the dimensions and applicability of each catalogue row.
    function fastenerChoices(action, key) {
        const catalogue = state.fasteners;
        if (!catalogue) return undefined;
        if (key === 'standard') return Object.keys(catalogue);
        const rows = Object.hasOwn(catalogue, action.standard) ? catalogue[action.standard] : [];
        if (key === 'size') return rows.map(({ size }) => size);
        const row = rows.find(({ size }) => size === action.size);
        if (!row) return undefined;
        const stud = Array.isArray(row.executions);
        const pitches = !action.standard.startsWith('ISO') && Number.isFinite(row.pitch)
            ? [row.pitch, ...(row.fine_pitches_mm ?? [])] : [];
        const pitch = action.pitch ?? pitches[0];
        const engagement = action.engagement_pitch ?? pitch;
        if (key === 'pitch') return pitches;
        if (key === 'engagement_pitch') return !stud ? [] : action.execution === 2 && pitches.includes(pitch) ? [pitch] : pitches;
        if (key === 'execution') return row.executions ?? [];
        if (key === 'length') return stud && pitch !== engagement
            ? row.lengths_mm.filter((_, index) => row.thread_lengths_mm[index] !== 'X') : row.lengths_mm;
        return undefined;
    }

    function cadField(action, field) {
        if (action.op === 'text_edit' && field.key === 'text' && state.annotationFields?.action === action &&
            state.annotationFields.multiline === false) return { ...field, kind: 'text' };
        if (field.kind === 'primitiveParameters') return { ...field, primitive: action.primitive };
        if (!isSceneMode() && action.op === 'trim' && action.mode === 'segment') {
            if (field.key === 'picks') return { ...field, count: 1 };
            if (field.key === 'cutters') return { ...field, required: true };
        }
        return field;
    }

    function initialCadField(action) {
        const fields = (opDef(action.op)?.fields ?? []).map((field) => cadField(action, field));
        return fields.find((field) => field.kind === 'picks' && !action[field.key] && !action.corners) ??
            fields.find((field) => ['selection', 'axis'].includes(field.kind) && field.required && !action[field.key]);
    }

    function beginCadPicking(action, field, apply, redrawForm = true) {
        if (!isCadMode()) return;
        setTool('select');
        state.picked.clear();
        state.pickedPoints.clear();
        state.cadPicker = {
            action, field: cadField(action, field), apply, picks: [],
        };
        syncCadStage();
        if (redrawForm) renderForm();
        updateButtons();
        draw();
    }

    function stopCadPicking() {
        if (!state.cadPicker) return;
        state.cadPicker = null;
        state.hoverEdge = null;
    }

    function updateCadPickControls() {
        const picker = state.cadPicker;
        $('cad-pick-controls').hidden = !picker;
        const failed = state.cadFrame?.key === state.cadDesired?.key && state.cadFrame?.error &&
            state.cadFrame.completed < state.cadDesired.count ? state.cadFrame.completed : undefined;
        $('cad-fix-step').hidden = !isCadMode() || failed === undefined;
        if (failed !== undefined) $('cad-fix-step').textContent = template('Edit step {0}', failed + 1);
        if (!isCadMode()) return;
        $('cad-pick-done').hidden = picker?.field.kind !== 'selection';
        $('cad-pick-done').disabled = !picker?.picks.length ||
            (picker.action.op === 'join' && picker.picks.length < 2);
        if (!picker) {
            if (state.tool === 'select') $('stage-hint').textContent = L('Select objects on the drawing, then choose an operation.');
            return;
        }
        const { field, picks } = picker;
        const message = field.kind === 'selection' ? L('Click an object to use it. Shift+click to select multiple objects.')
            : field.kind === 'picks' ? template('Pick edge {0} of {1}.', picks.length + 1, field.count ?? 2)
            : field.kind === 'axis' || field.key === 'delta' ? template('Pick point {0} of 2.', picks.length + 1)
            : L('Click the point on the drawing.');
        $('stage-hint').textContent = message;
    }

    function finishCadPicking() {
        const picker = state.cadPicker;
        if (!picker || !picker.picks.length) return;
        const { field, picks, action, apply } = picker;
        if (state.actions[state.selected] !== action) return;
        const count = field.kind === 'axis' || field.key === 'delta' ? 2 : field.count ?? 2;
        if (field.kind === 'selection') {
            if (action.op === 'join' && picks.length < 2) return;
        } else if (picks.length !== (field.kind === 'point' && field.key !== 'delta' ? 1 : count)) return;
        const [first, second] = picks;
        let value;
        if (field.kind === 'selection') value = { handles: picks.map(({ handle }) => handle) };
        else if (field.kind === 'picks') value = picks;
        else if (field.kind === 'axis') value = picks;
        else if (field.key === 'delta') value = [second[0] - first[0], second[1] - first[1]];
        else value = first;
        stopCadPicking();
        if (apply) apply(value);
        else setActionField(field.key, value);
        const next = initialCadField(action);
        if (next && next.key !== field.key) beginCadPicking(action, next, undefined, false);
        renderForm();
        syncCadStage();
        updateButtons();
        draw();
    }

    function pickForCadStep(point, extend) {
        const picker = state.cadPicker;
        const { field, picks, action } = picker;
        if (field.kind === 'point' || field.kind === 'axis') {
            picks.push([point.x, point.y]);
            if ((field.kind === 'point' && field.key !== 'delta') || picks.length === 2) finishCadPicking();
            updateCadPickControls();
            draw();
            return;
        }
        const edge = hitEntityEdge(point, false, field.kind === 'picks');
        if (!edge || !isNativeHandle(edge.entity.handle)) return;
        const { entity, segmentIndex } = edge;
        const segment = ['LWPOLYLINE', 'POLYLINE'].includes(entity.type) ? segmentIndex : undefined;
        const item = { handle: entity.handle, point: edge.point, ...(segment === undefined ? {} : { segment }) };
        if (field.kind === 'picks') {
            if (picks.some((pick) => pick.handle === item.handle && pick.segment === item.segment)) return;
            picks.push(item);
            if (picks.length === (field.count ?? 2)) finishCadPicking();
            updateCadPickControls();
            draw();
            return;
        }
        const previous = picks.findIndex((pick) => pick.handle === item.handle);
        if (previous < 0) picks.push(item);
        else picks.splice(previous, 1);
        const single = ['hatch_edit', 'table_edit', 'requirements_edit', 'text_edit'].includes(action.op);
        if ((single || !extend) && (action.op !== 'join' || picks.length > 1)) finishCadPicking();
        updateCadPickControls();
        draw();
    }
    function setActionField(key, value) {
        const action = state.actions[state.selected];
        if (!action) return;
        const trimModeChanged = action.op === 'trim' && key === 'mode';
        if (state.cadPicker?.action === action && (state.cadPicker.field.key === key || trimModeChanged)) stopCadPicking();
        edit(() => {
            if (value === undefined || (key === 'picks' && !value.length))
                delete action[key];
            else action[key] = value;
            if (trimModeChanged) {
                if (value !== 'segment') delete action.cutters;
                if (action.picks?.length !== (value === 'segment' ? 1 : 2)) delete action.picks;
            }
        });
        if (trimModeChanged && isCadMode()) {
            const field = initialCadField(action);
            if (field) beginCadPicking(action, field, undefined, false);
        }
        if (trimModeChanged ||
            (action.op === 'create' && key === 'primitive') ||
            (action.op === 'fastener' && ['standard', 'size', 'pitch', 'engagement_pitch', 'execution'].includes(key))) renderForm();
    }
    function setObjectField(key, value) {
        const object = state.objects[state.selected];
        if (!object) return;
        edit(() => {
            if (value === undefined) delete object[key];
            else object[key] = value;
        });
    }
    function actionSummary(action) {
        if (!action || typeof action !== 'object') return L('invalid object');
        const point = (value) => (isPoint(value) ? `${round(value[0])} / ${round(value[1])}` : '');
        switch (action.op) {
            case 'line':
            case 'rectangle':
                return `${point(action.start)} → ${point(action.end)}`;
            case 'circle':
            case 'arc':
                return `${point(action.center)} · R ${round(action.radius)}`;
            case 'lwpolyline':
                return `${Array.isArray(action.vertices) ? action.vertices.length : 0} ${L('vertices')}`;
            case 'fillet':
                return `${L('Fillet')} · R ${round(action.radius)}`;
            case 'chamfer':
                return `${L('Chamfer')} · ${round(action.distance)}`;
            case 'layer':
                return action.name ?? '';
            case 'fastener':
                return [action.standard, action.size].filter(Boolean).join(' · ');
            default:
                return action.op;
        }
    }
    function round(value) {
        return Number.isFinite(Number(value)) ? Number(Number(value).toFixed(3)).toLocaleString() : '—';
    }

    /* --------------------------------------------------------------- scene */
    function sceneSummary(object) {
        if (object.primitive !== undefined) {
            const primitive = primitiveDef(object.primitive);
            return primitive ? L(primitive.label, primitive.label) : String(object.primitive);
        }
        if (object.source !== undefined) return object.source || L('STEP or STL source');
        const booleanLabels = { union: L('Union'), cut: L('Cut'), intersection: L('Intersection') };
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
            const booleanLabels = { union: L('Union'), cut: L('Cut'), intersection: L('Intersection') };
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
                    option.textContent = key === 'boolean' ? (booleanLabels[value] ?? L(value, value)) : value;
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

    /* ------------------------------------------------------------- profiles */
    function renderProfileForm(form) {
        if (!state.profile)
            state.profile = {
                operation: state.mode === 'revolve' ? 'revolve' : 'extrude',
                source: state.source,
                handles: [],
                plane: 'XY',
            };
        const profile = state.profile;
        const section = document.createElement('div');
        section.className = 'form-section';
        const heading = document.createElement('h3');
        heading.textContent = L('Profiles');
        section.append(heading);
        const handlesRow = fieldRow(L('Handles'), true);
        const handles = document.createElement('input');
        handles.type = 'text';
        handles.placeholder = 'AB, AC';
        handles.id = nextId('handles');
        handlesRow.label.htmlFor = handles.id;
        handles.value = Array.isArray(profile.handles)
            ? profile.handles.join(', ')
            : typeof profile.handles === 'string'
              ? profile.handles
              : '';
        handles.addEventListener('input', () =>
            edit(() => {
                state.profile.handles = handles.value
                    .split(/[\s,]+/)
                    .filter(Boolean)
                    .map((item) => item.toUpperCase());
            }),
        );
        handlesRow.row.append(handlesRow.label, handles);
        section.append(handlesRow.row);
        const planeRow = fieldRow(L('Construction plane'));
        const plane = document.createElement('select');
        for (const value of ['XY', 'XZ', 'YZ']) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = value;
            plane.append(option);
        }
        plane.id = nextId('plane');
        planeRow.label.htmlFor = plane.id;
        plane.value = profile.plane ?? 'XY';
        plane.addEventListener('change', () =>
            commit(() => {
                state.profile.plane = plane.value;
            }),
        );
        planeRow.row.append(planeRow.label, plane);
        section.append(planeRow.row);
        if (state.mode === 'extrude') {
            section.append(
                renderField(
                    { key: 'thickness', label: 'Extrusion depth (mm)', kind: 'number', min: 1e-9, step: 0.01 },
                    profile.thickness,
                    (value) =>
                        edit(() => {
                            if (value === undefined) delete state.profile.thickness;
                            else state.profile.thickness = value;
                        }),
                ),
            );
        } else {
            const axisRow = fieldRow(L('Revolution axis'));
            const axis = document.createElement('select');
            for (const value of ['X', 'Y']) {
                const option = document.createElement('option');
                option.value = value;
                option.textContent = value;
                axis.append(option);
            }
            axis.id = nextId('axis');
            axisRow.label.htmlFor = axis.id;
            axis.value = profile.axis ?? 'X';
            axis.addEventListener('change', () =>
                commit(() => {
                    state.profile.axis = axis.value;
                }),
            );
            axisRow.row.append(axisRow.label, axis);
            section.append(axisRow.row);
            section.append(
                renderField(
                    {
                        key: 'angle',
                        label: 'Revolution angle (degrees)',
                        kind: 'number',
                        min: 1e-9,
                        max: 360,
                        step: 0.01,
                    },
                    profile.angle,
                    (value) =>
                        edit(() => {
                            if (value === undefined) delete state.profile.angle;
                            else state.profile.angle = value;
                        }),
                ),
            );
        }
        form.append(section);
    }

    /* ---------------------------------------------------------------- JSON */
    function documentValue() {
        if (isProfileMode()) return state.profile;
        if (isSceneMode()) return {
            ...state.documentFields,
            objects: state.objects,
            ...(state.actionsPresent || state.actions.length ? { actions: state.actions } : {}),
        };
        return { ...state.documentFields, actions: state.actions };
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
    function renderJson() {
        $('json').value = JSON.stringify(documentValue(), null, 2);
    }
    function renderLayerNames() {
        const refs = new Set(state.objects.map((object) => object?.name).filter(Boolean));
        for (const action of state.actions) if (isSceneMode() && ['create', 'copy'].includes(action?.op) && action.name) refs.add(action.name);
        $('scene-names').replaceChildren(...Array.from(refs, (name) => {
            const option = document.createElement('option');
            option.value = name;
            return option;
        }));
        const names = new Set(['0']);
        for (const layer of state.cadFrame?.layers ?? state.base.layers ?? []) if (layer && typeof layer.name === 'string') names.add(layer.name);
        for (const action of state.actions)
            if (action && action.op === 'layer' && action.name) names.add(String(action.name));
        $('layer-names').replaceChildren(
            ...[...names].sort().map((name) => {
                const option = document.createElement('option');
                option.value = name;
                return option;
            }),
        );
    }
    function layerNames() {
        const names = new Set(['0']);
        for (const layer of state.cadFrame?.layers ?? state.base.layers ?? []) if (layer && typeof layer.name === 'string') names.add(layer.name);
        for (const entity of state.cadFrame?.entities ?? state.base.entities ?? [])
            if (entity && typeof entity.layer === 'string') names.add(entity.layer);
        for (const profile of state.base.profiles ?? [])
            if (profile && typeof profile.layer === 'string') names.add(profile.layer);
        for (const action of state.actions) {
            if (!action || typeof action !== 'object') continue;
            if (typeof action.layer === 'string') names.add(action.layer);
            if (action.op === 'layer' && typeof action.name === 'string') names.add(action.name);
        }
        for (const name of state.hiddenLayers) names.add(name);
        const current = state.currentLayer.trim();
        if (current) names.add(current);
        return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
    }
    function renderLayerList() {
        const list = $('layer-list');
        if (!list) return;
        const counts = new Map();
        for (const entity of state.cadFrame?.entities ?? state.base.entities ?? []) {
            const name = layerName(entity?.layer);
            counts.set(name, (counts.get(name) ?? 0) + 1);
        }
        for (const profile of state.base.profiles ?? []) {
            const name = layerName(profile?.layer);
            counts.set(name, (counts.get(name) ?? 0) + 1);
        }
        const names = layerNames();
        const query = ($('layer-search').value || '').trim().toLowerCase();
        const visibleNames = query ? names.filter((name) => name.toLowerCase().includes(query)) : names;
        const current = state.currentLayer || '0';
        $('current-layer-name').textContent = current;
        $('layer-count').textContent = String(names.length);
        list.replaceChildren(
            ...visibleNames.map((name) => {
                const item = document.createElement('li');
                item.className = `layer-item${name === current ? ' current' : ''}`;
                const toggle = document.createElement('input');
                toggle.type = 'checkbox';
                toggle.checked = isLayerVisible(name);
                toggle.setAttribute('aria-label', name);
                toggle.addEventListener('change', () => {
                    if (toggle.checked) {
                        state.hiddenLayers.delete(name);
                        state.shownLayers.add(name);
                    } else {
                        state.shownLayers.delete(name);
                        state.hiddenLayers.add(name);
                    }
                    persistDraft();
                    renderLayerList();
                    draw();
                });
                const label = document.createElement('button');
                label.type = 'button';
                label.className = 'layer-name';
                label.textContent = name;
                label.title = name;
                const choose = () => {
                    state.currentLayer = name;
                    state.hiddenLayers.delete(name);
                    state.shownLayers.add(name);
                    persistDraft();
                    renderLayerList();
                    status(template('Current layer: {0}', name), 'ok');
                    draw();
                };
                label.addEventListener('click', (event) => {
                    event.stopPropagation();
                    choose();
                });
                const count = document.createElement('span');
                count.className = 'layer-count';
                count.textContent = String(counts.get(name) ?? 0);
                item.append(toggle, label, count);
                item.addEventListener('click', (event) => {
                    if (event.target === toggle) return;
                    choose();
                });
                return item;
            }),
        );
    }

    /* ---------------------------------------------------------------- 3D */
    async function setup3d() {
        if (!isSceneMode() || state.view3d || state.threeLoading) return;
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
            const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100000);
            camera.up.set(0, 0, 1);
            const controls = new THREE.OrbitControls(camera, canvas);
            controls.enableDamping = true;
            controls.dampingFactor = 0.08;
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
            state.view3d = { THREE, renderer, scene, camera, controls, group, lastCount: -1, cube: null };
            let cube = null;
            if (state.cubeUri) {
                try {
                    const module = await import(state.cubeUri);
                    cube = module.viewCube(
                        $('viewport3d'),
                        (position) => {
                            const distance = camera.position.distanceTo(controls.target) || 1;
                            const direction = new THREE.Vector3(
                                Number(position?.x) || 0,
                                Number(position?.y) || 0,
                                Number(position?.z) || 0,
                            );
                            if (!direction.lengthSq()) return;
                            // Keep a stable screen-up direction at the top/bottom poles.
                            if (Math.abs(direction.x) < 1e-9 && Math.abs(direction.y) < 1e-9) direction.y = -1e-6;
                            camera.position.copy(controls.target).add(direction.normalize().multiplyScalar(distance));
                            camera.up.set(0, 0, 1);
                            camera.lookAt(controls.target);
                            controls.update();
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
                camera.aspect = width / height;
                camera.updateProjectionMatrix();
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
        if (!isSceneMode()) {
            target.textContent = '';
            target.hidden = true;
            return;
        }
        if (!state.threeUri) {
            target.textContent = L('3D preview is unavailable. Build the extension to enable it.');
        } else if (state.nativePreview) {
            target.textContent = L('Native MiniCAD result');
        } else {
            target.textContent = L('Schematic preview of initial primitives.');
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
                geometry.rotateX(Math.PI / 2);
                z = height / 2;
                break;
            }
            case 'torus':
                geometry = new THREE.TorusGeometry(value('major_radius', 25), value('minor_radius', 5), 16, 48);
                geometry.rotateX(Math.PI / 2);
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
        const material = new THREE.MeshStandardMaterial({
            color: state.selected >= 0 && state.objects[state.selected] === object ? 0xe8a33d : 0xaebfd1,
            metalness: 0.15,
            roughness: 0.62,
            transparent: object.visible === false,
            opacity: object.visible === false ? 0.25 : 1,
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.z = z;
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

    function sync3d(forceFit = false) {
        const view = state.view3d;
        if (!view || !isSceneMode()) return;
        const { THREE, group } = view;
        disposeGroup(group);
        if (state.nativePreview) {
            const loader = new THREE.STLLoader();
            for (const encoded of state.nativePreview.meshes ?? []) {
                const bytes = Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0));
                const geometry = loader.parse(bytes.buffer);
                group.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x7bb5db, roughness: 0.65 })));
            }
        } else {
            for (const object of state.objects) {
                if (!object?.primitive) continue;
                const mesh = primitiveMesh(THREE, object);
                if (!mesh) continue;
                applyTransform3d(THREE, mesh, object.transform);
                group.add(mesh);
            }
        }
        if (group.children.length && (forceFit || view.lastCount !== state.objects.length)) {
            fit3d();
        }
        view.lastCount = state.objects.length;
        update3dNotice();
    }

    function fit3d() {
        const view = state.view3d;
        if (!view) return;
        const { THREE, camera, controls, group } = view;
        const box = new THREE.Box3().setFromObject(group);
        if (box.isEmpty()) {
            camera.position.set(220, -260, 180);
            controls.target.set(0, 0, 0);
            controls.update();
            return;
        }
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const extent = Math.max(size.x, size.y, size.z, 1);
        camera.position.set(center.x + extent * 1.3, center.y - extent * 1.5, center.z + extent * 1.1);
        camera.near = Math.max(0.01, extent / 1000);
        camera.far = Math.max(1000, extent * 100);
        camera.updateProjectionMatrix();
        controls.target.copy(center);
        controls.update();
    }

    /* -------------------------------------------------------------- canvas */
    function size() {
        const rect = rectOf();
        const ratio = window.devicePixelRatio || 1;
        if (canvas.width !== Math.round(rect.width * ratio) || canvas.height !== Math.round(rect.height * ratio)) {
            canvas.width = Math.max(1, Math.round(rect.width * ratio));
            canvas.height = Math.max(1, Math.round(rect.height * ratio));
        }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        return { width: rect.width, height: rect.height };
    }
    function toWorld(clientX, clientY) {
        const rect = rectOf();
        return {
            x: (clientX - rect.left - rect.width / 2) / state.scale + state.pan.x,
            y: -(clientY - rect.top - rect.height / 2) / state.scale + state.pan.y,
        };
    }
    function toScreen(x, y) {
        const rect = rectOf();
        return {
            x: (x - state.pan.x) * state.scale + rect.width / 2,
            y: -(y - state.pan.y) * state.scale + rect.height / 2,
        };
    }
    function gridStep() {
        if (state.gridSize > 0) return state.gridSize;
        const target = 70 / state.scale;
        const power = 10 ** Math.floor(Math.log10(target));
        for (const factor of [1, 2, 5]) if (power * factor >= target) return power * factor;
        return power * 10;
    }
    function theme() {
        if (state.theme) return state.theme;
        const style = getComputedStyle(document.body);
        const read = (name, fallback) => style.getPropertyValue(name) || fallback;
        state.theme = {
            border: read('--vscode-panel-border', '#333'),
            focus: read('--vscode-focusBorder', '#007fd4'),
            fg: read('--vscode-editor-foreground', '#ccc'),
            surface: read('--vscode-editor-background', '#1e1e1e'),
            orange: read('--vscode-charts-orange', '#f90'),
            blue: read('--vscode-charts-blue', '#3794ff'),
            ok: read('--vscode-testing-iconPassed', '#73c991'),
            font: read('--vscode-editor-font-family', 'monospace'),
        };
        return state.theme;
    }
    function drawingKey() {
        if (isCadMode()) return state.cadFrame?.bytes ?? state.baseBytes;
        return state.nativePreview?.bytes ?? state.baseBytes;
    }
    function syncCadStage() {
        if (state.loading || !isCadMode()) return;
        const index = state.cadPicker ? state.actions.indexOf(state.cadPicker.action) : -1;
        if (index < 0) state.cadPicker = null;
        const count = index < 0 ? state.actions.length : index;
        const document = { ...documentValue(), actions: state.actions.slice(0, count) };
        const key = JSON.stringify(document);
        if (state.cadDesired?.key === key) return;
        state.cadDesired = { key, count, document };
        state.picked.clear();
        state.pickedPoints.clear();
        clearTimeout(state.cadStageTimer);
        state.cadStageTimer = 0;
        const cached = state.cadFrames.get(key);
        if (!count || cached) {
            showCadFrame(cached ?? { key, completed: 0, bytes: state.baseBytes });
        } else {
            state.cadStageTimer = setTimeout(() => {
                state.cadStageTimer = 0;
                requestCadStage();
            }, 180);
        }
    }

    function showCadFrame(frame) {
        state.cadFrame = { ...frame, entities: [], layers: [] };
        if (frame.bytes === state.cadKey && state.cadLoaded) {
            Object.assign(state.cadFrame, state.cadLoaded);
        } else if (frame.bytes === state.baseBytes) {
            state.cadFrame.entities = state.base.entities;
            state.cadFrame.layers = state.base.layers ?? [];
        }
        draw();
    }

    function requestCadStage() {
        const wanted = state.cadDesired;
        if (!wanted?.count || state.cadStageRequest || state.cadFrame?.key === wanted.key) return;
        const cached = state.cadFrames.get(wanted.key);
        if (cached) {
            showCadFrame(cached);
            updateButtons();
            return;
        }
        const id = ++state.nativePreviewId;
        state.cadStageRequest = { ...wanted, id };
        post({ type: 'cad-stage', id, document: wanted.document });
    }

    function receiveCadStage(data) {
        const request = state.cadStageRequest;
        if (!request || request.id !== data.id) return;
        state.cadStageRequest = null;
        const frame = {
            key: request.key,
            completed: data.completed,
            error: data.error,
            bytes: data.bytes ?? state.baseBytes,
        };
        state.cadFrames.set(frame.key, frame);
        if (frame.completed < request.count) {
            const key = JSON.stringify({ ...request.document, actions: request.document.actions.slice(0, frame.completed) });
            state.cadFrames.set(key, { ...frame, key, error: undefined });
        }
        while (state.cadFrames.size > 4) state.cadFrames.delete(state.cadFrames.keys().next().value);
        if (state.cadDesired?.key === frame.key) {
            showCadFrame(frame);
            updateButtons();
        } else if (!state.cadStageTimer) {
            requestCadStage();
        }
    }

    function cadFrameReady() {
        return state.cadFrame?.key === state.cadDesired?.key && Boolean(state.cadFrame) &&
            state.cadFrame.completed === state.cadDesired.count &&
            !state.cadLoading && !state.cadError && state.cadKey === drawingKey();
    }
    function currentCadDrawingNeedsFit() {
        const entities = state.cadFrame?.entities ?? [];
        if (!entities.length) return false;
        if (!state.cadFramed) return true;
        if (!state.cadAutoFit || state.cadPicker || !cadFrameReady()) return false;
        const { width, height } = canvas.getBoundingClientRect();
        return entities.some((entity) => {
            if (!isLayerVisible(entity.layer) || !entity.bounds) return false;
            const [x0, y0, x1, y1] = entity.bounds;
            const min = toScreen(x0, y1), max = toScreen(x1, y0);
            return min.x < 0 || min.y < 0 || max.x > width || max.y > height;
        });
    }
    function applyProfileReport() {
        if (!isProfileMode()) return;
        state.base.profiles = state.profileReport?.length ? state.profileReport : state.base.entities
            .filter((entity) => entity.localEditable && entity.closed && isNativeHandle(entity.handle))
            .map((entity) => ({ handles: [entity.handle], layer: entity.layer, closed: true, bbox: entity.bounds }));
    }
    function ensureDrawing() {
        const key = drawingKey();
        if (state.cadLoading) return false;
        if (key === state.cadKey) return true;
        state.cadLoading = true;
        state.cadError = '';
        $('loading').hidden = false;
        updateButtons();
        void (async () => {
            const host = $('recipe-drawing');
            try {
                if (!key) {
                    host.hidden = true;
                    if (state.cadScene) await state.cadScene.dispose();
                    state.cadScene = null;
                } else {
                    host.hidden = false;
                    if (!state.cadUri || !state.drawingAdapter) throw new Error(L('The MLightCAD drawing engine is unavailable.'));
                    if (!state.cadScene) {
                        const adapter = await import(state.drawingAdapter);
                        state.cadScene = await adapter.createRecipeDrawing(host, state.cadUri);
                    }
                    const drawing = await state.cadScene.open(key);
                    state.cadLoaded = drawing;
                    if (state.cadFrame?.bytes === key) Object.assign(state.cadFrame, drawing);
                    if (key === state.baseBytes) {
                        state.base.entities = drawing.entities;
                        state.base.layers = drawing.layers;
                        if (!isCadMode() && !state.baseLoaded && !state.restoredLayers) {
                            state.hiddenLayers = new Set(drawing.layers.filter((layer) => !layer.visible).map((layer) => layer.name));
                        }
                        state.baseLoaded = true;
                        applyProfileReport();
                    }
                    if (state.nativePreview?.bytes === key) {
                        state.nativePreview.entities = drawing.entities;
                        state.nativePreview.warnings = [];
                    }
                }
            } catch (error) {
                state.cadError = error instanceof Error ? error.message : String(error);
                host.hidden = true;
                if (state.cadScene) await state.cadScene.dispose().catch(() => undefined);
                state.cadScene = null;
                host.replaceChildren();
            } finally {
                if (!key || state.cadError) state.cadLoaded = null;
                state.cadKey = key;
                state.cadLoading = false;
                $('loading').hidden = true;
                if (key === drawingKey()) {
                    if (isCadMode()) {
                        renderLayerNames();
                        renderLayerList();
                        updateButtons();
                        if (currentCadDrawingNeedsFit()) {
                            state.cadFramed = true;
                            fit();
                        }
                        draw();
                        return;
                    }
                    renderAll();
                    if (state.cadError) status(state.cadError, 'error');
                    else {
                        fit();
                        status(state.nativePreview?.prefix === state.actions.length ? L('Select objects in the MiniCAD result.')
                            : state.nativePreview?.prefix !== undefined ? L('MiniCAD input geometry for the selected step.')
                            : state.nativePreview ? L('MiniCAD result (read-only). Return to the recipe to edit.')
                            : `${L('Source')}: ${state.base.entities.length} ${L('entities')}`, 'ok');
                    }
                } else draw();
            }
        })();
        return false;
    }
    function draw() {
        if (state.drawQueued) return;
        state.drawQueued = true;
        requestAnimationFrame(() => {
            state.drawQueued = false;
            paint();
        });
    }
    function paint() {
        if (isSceneMode()) return;
        if (!ensureDrawing()) return;
        paintRect = canvas.getBoundingClientRect();
        const { width, height } = size();
        ctx.clearRect(0, 0, width, height);
        drawGrid(width, height);
        const profileHandles = new Set(
            (Array.isArray(state.profile?.handles) ? state.profile.handles : []).map((handle) =>
                String(handle).toUpperCase(),
            ),
        );
        const result = displayedGeometry();
        if (state.cadScene && drawingKey()) {
            const pickerHandles = state.cadPicker?.field.kind === 'selection'
                ? state.cadPicker.picks.map(({ handle }) => handle)
                : [];
            const hidden = new Set(state.hiddenLayers);
            for (const layer of state.cadFrame?.layers ?? []) if (!isLayerVisible(layer.name)) hidden.add(layer.name);
            state.cadScene.sync(result, hidden, new Set([...state.picked, ...profileHandles, ...pickerHandles]), state.pan, state.scale, width, height);
        }
        for (const entity of result.entities) {
            if (!isLayerVisible(entity.layer)) continue;
            // Native entities, including annotations, are drawn once by MLightCAD.
            if (entity.native && !entity.modified && entity.actionIndex === undefined) continue;
            drawEntity(
                entity,
                state.picked.has(String(entity.handle)) ||
                    profileHandles.has(String(entity.handle).toUpperCase()) ||
                    (entity.actionIndex !== undefined && entity.actionIndex === state.selected),
                entity.actionIndex !== undefined,
            );
        }
        const warning = $('geometry-warning');
        warning.textContent = state.cadError || (isCadMode()
            ? state.cadFrame?.key === state.cadDesired?.key
                ? state.cadFrame?.error ?? ''
                : L('Calculating preview in MiniCAD…')
            : result.native
            ? [L('MiniCAD result (read-only). Return to the recipe to edit.'),
                ...(result.warnings.length ? [template('Unsupported entities: {0}', result.warnings.join(', '))] : [])].join(' ')
            : result.incomplete === undefined
              ? ''
              : template('Preview stops before step {0} ({1}).',
                  result.incomplete + 1, state.actions[result.incomplete]?.op ?? '?'));
        warning.hidden = !warning.textContent;
        for (let index = 0; !result.native && index < (result.incomplete ?? state.actions.length); index += 1) {
            const action = state.actions[index];
            if (!action || typeof action !== 'object' || result.baked.has(index)) continue;
            if (!isLayerVisible(action.layer)) continue;
            drawAction(action, state.selected === index);
        }
        if (isCadMode() ? cadFrameReady() : !result.native && (result.incomplete === undefined || canPickPrefix(result))) {
            ctx.fillStyle = theme().orange;
            for (const pick of state.pickedPoints.values()) marker(pick.point, 4);
            for (const pick of state.cadPicker?.picks ?? []) {
                if (state.cadPicker.field.kind === 'picks') drawEdgeHighlight(pick, theme().orange, 3);
                marker(pick.point ?? pick, 4);
            }
        }
        if (!result.native && state.hoverEdge) {
            if (state.hoverEdge.action !== undefined) drawActionEdgeHighlight(state.hoverEdge, theme().blue, 3);
            else drawEdgeHighlight(state.hoverEdge, theme().blue, 3);
        }
        for (const pick of state.pendingPicks) {
            if (pick.action !== undefined) drawActionEdgeHighlight(pick, theme().orange, 3);
            else drawEdgeHighlight(pick, theme().orange, 3);
        }
        for (const pick of state.pendingPicks) {
            if (pick && isPoint(pick.point)) {
                ctx.fillStyle = theme().orange;
                marker(pick.point, 4);
            }
        }
        if (isCadMode() ? cadFrameReady() : !result.native && result.incomplete === undefined) drawDraft();
        drawPointer(width, height);
        paintRect = null;
    }
    function drawGrid(width, height) {
        const colors = theme();
        const min = toWorld(0, height);
        const max = toWorld(width, 0);
        const grid = gridStep();
        const step = grid * Math.max(1, Math.ceil(8 / (grid * state.scale)));
        ctx.lineWidth = 1;
        ctx.strokeStyle = colors.border;
        ctx.globalAlpha = 0.55;
        ctx.beginPath();
        for (let x = Math.ceil(min.x / step) * step; x <= max.x; x += step) {
            const point = toScreen(x, 0);
            ctx.moveTo(point.x, 0);
            ctx.lineTo(point.x, height);
        }
        for (let y = Math.ceil(min.y / step) * step; y <= max.y; y += step) {
            const point = toScreen(0, y);
            ctx.moveTo(0, point.y);
            ctx.lineTo(width, point.y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        const origin = toScreen(0, 0);
        ctx.strokeStyle = colors.focus;
        ctx.beginPath();
        ctx.moveTo(origin.x, 0);
        ctx.lineTo(origin.x, height);
        ctx.moveTo(0, origin.y);
        ctx.lineTo(width, origin.y);
        ctx.stroke();
    }
    function drawEntity(entity, selected, preview = false) {
        const colors = theme();
        if (selected) {
            ctx.save();
            ctx.strokeStyle = colors.orange;
            ctx.globalAlpha = 0.22;
            ctx.lineWidth = 8;
            ctx.setLineDash([]);
            for (const segment of entity.segments ?? []) drawSegment(segment);
            ctx.restore();
        }
        ctx.strokeStyle = selected ? colors.orange : preview ? colors.ok : colors.fg;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = selected ? 2.4 : preview ? 1.6 : 1.1;
        ctx.globalAlpha = selected || preview ? 1 : 0.72;
        for (const segment of entity.segments ?? []) drawSegment(segment);
        if (entity.text) {
            const point = toScreen(entity.text.insert[0], entity.text.insert[1]);
            ctx.font = `${Math.max(8, entity.text.height * state.scale)}px ${colors.font}`;
            ctx.fillText(entity.text.value, point.x, point.y);
        }
        if (entity.insert) marker(entity.insert, 3);
        ctx.globalAlpha = 1;
    }
    function drawAction(action, selected) {
        if (!action || typeof action !== 'object') return;
        const colors = theme();
        const segments = actionSegments(action);
        ctx.strokeStyle = selected ? colors.orange : colors.blue;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.lineWidth = selected ? 2.2 : 1.25;
        if (selected) {
            ctx.save();
            ctx.strokeStyle = colors.orange;
            ctx.globalAlpha = 0.22;
            ctx.lineWidth = 8;
            ctx.setLineDash([]);
            for (const segment of segments) drawSegment(segment);
            ctx.restore();
        }
        for (const segment of segments) drawSegment(segment);
        if (action.op === 'fastener') marker([Number(action.x) || 0, Number(action.y) || 0], 4);
    }
    function entitiesByHandle(handle, entities = resultGeometry().entities) {
        const target = String(handle).toUpperCase();
        return entities.filter((entity) => String(entity?.handle).toUpperCase() === target);
    }
    function nearestSegment(entities, point) {
        let best;
        let bestDistance = Infinity;
        for (const entity of entities) {
            for (const segment of entity.segments ?? []) {
                const near = nearestOnSegment({ x: point[0], y: point[1] }, segment);
                const distance = Math.hypot(near[0] - point[0], near[1] - point[1]);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = segment;
                }
            }
        }
        return best;
    }
    function drawEdgeHighlight(target, color, width) {
        if (!target) return;
        const entities = entitiesByHandle(target.handle, displayedGeometry().entities).filter((entity) => isLayerVisible(entity.layer));
        if (!entities.length) return;
        let segment;
        const index = target.segmentIndex ?? target.segment;
        if (Number.isInteger(index) && entities.length === 1) segment = entities[0].segments[index];
        else if (isPoint(target.point)) segment = nearestSegment(entities, target.point);
        if (!segment) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
        drawSegment(segment);
        ctx.restore();
    }
    function drawActionEdgeHighlight(target, color, width) {
        if (!target) return;
        const entity = resultGeometry().entities.find((item) => item.actionIndex === target.action && !item.modified);
        if (!entity || !isLayerVisible(entity.layer)) return;
        const segment = entity.segments[target.segment];
        if (!segment) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
        drawSegment(segment);
        ctx.restore();
    }
    function pickSegment(pick, entities) {
        if (!pick || typeof pick !== 'object' || !isPoint(pick.point)) return undefined;
        let best;
        let distance = Infinity;
        for (const entity of entitiesByHandle(pick.handle, entities)) {
            for (let segmentIndex = 0; segmentIndex < entity.segments.length; segmentIndex += 1) {
                if (Number.isInteger(pick.segment) && pick.segment !== segmentIndex) continue;
                const segment = entity.segments[segmentIndex];
                const current = segmentDistance({ x: pick.point[0], y: pick.point[1] }, segment);
                if (current < distance) {
                    distance = current;
                    best = { entity, segmentIndex, segment };
                }
            }
        }
        return distance <= 1e-5 ? best : undefined;
    }
    function lineIntersection(a, b) {
        const x1 = a.start[0];
        const y1 = a.start[1];
        const x2 = a.end[0];
        const y2 = a.end[1];
        const x3 = b.start[0];
        const y3 = b.start[1];
        const x4 = b.end[0];
        const y4 = b.end[1];
        const dx1 = x2 - x1;
        const dy1 = y2 - y1;
        const dx2 = x4 - x3;
        const dy2 = y4 - y3;
        const denominator = dx1 * dy2 - dy1 * dx2;
        const lengthProduct = Math.hypot(dx1, dy1) * Math.hypot(dx2, dy2);
        if (!Number.isFinite(lengthProduct) || lengthProduct === 0 || Math.abs(denominator) <= 1e-9 * lengthProduct) return undefined;
        const t = ((x3 - x1) * dy2 - (y3 - y1) * dx2) / denominator;
        return [x1 + dx1 * t, y1 + dy1 * t];
    }
    function cornerDirection(center, pick, segment) {
        const dx = segment.end[0] - segment.start[0];
        const dy = segment.end[1] - segment.start[1];
        const length = Math.hypot(dx, dy);
        if (length < 1e-9) return undefined;
        const u = [dx / length, dy / length];
        const projection = (point) => (point[0] - center[0]) * u[0] + (point[1] - center[1]) * u[1];
        const near = nearestOnSegment({ x: pick.point[0], y: pick.point[1] }, segment);
        let side = projection(near);
        if (Math.abs(side) < 1e-9) {
            const a = projection(segment.start);
            const b = projection(segment.end);
            // A pick at the intersection is ambiguous when the edge crosses it.
            if (a * b < -1e-18) return undefined;
            side = Math.abs(a) > Math.abs(b) ? a : b;
        }
        return Math.abs(side) < 1e-9 ? undefined : u.map((value) => value * Math.sign(side));
    }
    function cornerGeometry(action, entities) {
        if (!action || (action.op !== 'fillet' && action.op !== 'chamfer')) return undefined;
        const picks = Array.isArray(action.picks) ? action.picks : [];
        if (picks.length < 2) return undefined;
        const firstRef = pickSegment(picks[0], entities);
        const secondRef = pickSegment(picks[1], entities);
        if (!firstRef || !secondRef || firstRef.segment === secondRef.segment) return undefined;
        if (firstRef.entity.exploded || secondRef.entity.exploded) return undefined;
        const first = firstRef.segment;
        const second = secondRef.segment;
        if (first.kind !== 'line' || second.kind !== 'line') return undefined;
        const refs = [firstRef, secondRef];
        const corner = lineIntersection(first, second);
        if (!corner) return undefined;
        const u1 = cornerDirection(corner, picks[0], first);
        const u2 = cornerDirection(corner, picks[1], second);
        if (!u1 || !u2) return undefined;
        const dot = Math.max(-1, Math.min(1, u1[0] * u2[0] + u1[1] * u2[1]));
        const angle = Math.acos(dot);
        if (angle < 1e-3 || Math.PI - angle < 1e-3) return undefined;
        const cross = u1[0] * u2[1] - u1[1] * u2[0];
        const available = (segment, direction) => {
            let length = 0;
            for (const point of [segment.start, segment.end]) {
                const dx = point[0] - corner[0];
                const dy = point[1] - corner[1];
                if (dx * direction[0] + dy * direction[1] > 0) length = Math.max(length, Math.hypot(dx, dy));
            }
            return length;
        };
        const available1 = available(first, u1);
        const available2 = available(second, u2);
        if (action.op === 'chamfer') {
            const distance = Number(action.distance);
            if (!(distance > 0) || distance > available1 || distance > available2) return undefined;
            const start = [corner[0] + u1[0] * distance, corner[1] + u1[1] * distance];
            const end = [corner[0] + u2[0] * distance, corner[1] + u2[1] * distance];
            return {
                refs,
                directions: [u1, u2],
                segments: [{ kind: 'line', start, end }],
                trims: [
                    [corner, start],
                    [corner, end],
                ],
            };
        }
        const radius = Number(action.radius);
        if (!(radius > 0)) return undefined;
        const tangent = radius / Math.tan(angle / 2);
        if (!Number.isFinite(tangent) || tangent <= 0 || tangent > available1 || tangent > available2) return undefined;
        const start = [corner[0] + u1[0] * tangent, corner[1] + u1[1] * tangent];
        const end = [corner[0] + u2[0] * tangent, corner[1] + u2[1] * tangent];
        const bisector = [u1[0] + u2[0], u1[1] + u2[1]];
        const bisectorLength = Math.hypot(bisector[0], bisector[1]);
        if (bisectorLength < 1e-6) return undefined;
        const offset = radius / Math.sin(angle / 2);
        const center = [
            corner[0] + (bisector[0] / bisectorLength) * offset,
            corner[1] + (bisector[1] / bisectorLength) * offset,
        ];
        const angleOf = (point) => (Math.atan2(point[1] - center[1], point[0] - center[0]) * 180) / Math.PI;
        return {
            refs,
            directions: [u1, u2],
            segments: [
                {
                    kind: 'arc',
                    center,
                    radius,
                    startAngle: angleOf(start),
                    endAngle: angleOf(end),
                    counterClockwise: cross < 0,
                    start,
                    end,
                },
            ],
            trims: [
                [corner, start],
                [corner, end],
            ],
        };
    }
    function matrixPoint(matrix, point) {
        return [
            matrix.a * point[0] + matrix.c * point[1] + matrix.e,
            matrix.b * point[0] + matrix.d * point[1] + matrix.f,
        ];
    }
    function transformSegment(segment, matrix) {
        if (segment.kind === 'line') {
            return { ...segment, start: matrixPoint(matrix, segment.start), end: matrixPoint(matrix, segment.end) };
        }
        const center = matrixPoint(matrix, segment.center);
        const start = matrixPoint(matrix, segment.start);
        const end = matrixPoint(matrix, segment.end);
        const vector = (value) => [
            matrix.a * value[0] + matrix.c * value[1],
            matrix.b * value[0] + matrix.d * value[1],
        ];
        const u = vector(segment.kind === 'ellipse' ? segment.u : [segment.radius, 0]);
        const v = vector(segment.kind === 'ellipse' ? segment.v : [0, segment.radius]);
        const reversed = u[0] * v[1] - u[1] * v[0] < 0;
        const full = Math.abs(segment.endAngle - segment.startAngle) >= 360 - 1e-9;
        const uLength = Math.hypot(u[0], u[1]);
        const vLength = Math.hypot(v[0], v[1]);
        const dot = u[0] * v[0] + u[1] * v[1];
        if (
            uLength > 1e-12 &&
            Math.abs(uLength - vLength) <= Math.max(uLength, vLength) * 1e-9 &&
            Math.abs(dot) <= Math.max(1, uLength * vLength) * 1e-9
        ) {
            const startAngle = (Math.atan2(start[1] - center[1], start[0] - center[0]) * 180) / Math.PI;
            return {
                kind: 'arc',
                center,
                radius: (uLength + vLength) / 2,
                startAngle,
                endAngle: full
                    ? startAngle + 360
                    : (Math.atan2(end[1] - center[1], end[0] - center[0]) * 180) / Math.PI,
                counterClockwise: reversed ? !segment.counterClockwise : segment.counterClockwise,
                start,
                end,
            };
        }
        return {
            kind: 'ellipse',
            center,
            u,
            v,
            startAngle: segment.startAngle,
            endAngle: segment.endAngle,
            counterClockwise: segment.counterClockwise,
            start,
            end,
        };
    }
    function selectedBy(entity, select) {
        if (!entity || !select || typeof select !== 'object') return false;
        if (Array.isArray(select.handles) && select.handles.length) {
            if (!isNativeHandle(entity.handle)) return false;
            return select.handles.some(
                (handle) => String(handle).toUpperCase() === String(entity.handle).toUpperCase(),
            );
        }
        if (Array.isArray(select.layers) && !select.layers.includes(entity.layer)) return false;
        if (Array.isArray(select.types) && !select.types.includes(String(entity.type).toUpperCase())) return false;
        return Array.isArray(select.layers) || Array.isArray(select.types);
    }
    function transformMatrix(action) {
        const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
        if (action.op === 'move') {
            const delta = isPoint(action.delta) ? action.delta : [0, 0];
            return { ...identity, e: Number(delta[0]) || 0, f: Number(delta[1]) || 0 };
        }
        if (action.op === 'rotate') {
            const center = isPoint(action.center) ? action.center : [0, 0];
            const angle = (Number(action.angle) || 0) * RAD;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            return {
                a: cos,
                b: sin,
                c: -sin,
                d: cos,
                e: center[0] - cos * center[0] + sin * center[1],
                f: center[1] - sin * center[0] - cos * center[1],
            };
        }
        if (action.op === 'scale') {
            const center = isPoint(action.center) ? action.center : [0, 0];
            const factor = Number(action.factor) > 0 ? Number(action.factor) : 1;
            return {
                a: factor,
                b: 0,
                c: 0,
                d: factor,
                e: center[0] - factor * center[0],
                f: center[1] - factor * center[1],
            };
        }
        if (action.op === 'mirror') {
            if (!Array.isArray(action.axis) || action.axis.length !== 2) return undefined;
            const [first, second] = action.axis;
            if (!isPoint(first) || !isPoint(second)) return undefined;
            const dx = second[0] - first[0];
            const dy = second[1] - first[1];
            const length = Math.hypot(dx, dy);
            if (!Number.isFinite(length) || length === 0) return undefined;
            const ux = dx / length;
            const uy = dy / length;
            const xx = ux * ux - uy * uy;
            const xy = 2 * ux * uy;
            const yy = uy * uy - ux * ux;
            return {
                a: xx,
                b: xy,
                c: xy,
                d: yy,
                e: first[0] - xx * first[0] - xy * first[1],
                f: first[1] - xy * first[0] - yy * first[1],
            };
        }
        return identity;
    }
    function bakeCorner(action, entities, index) {
        const geometry = cornerGeometry(action, entities);
        if (!geometry || geometry.refs.some(({ entity }) => entity.locked || entity.localEditable === false)) return false;
        const changes = [];
        for (let pickIndex = 0; pickIndex < geometry.refs.length; pickIndex += 1) {
            const { entity, segmentIndex, segment } = geometry.refs[pickIndex];
            const [corner, tangent] = geometry.trims[pickIndex];
            const direction = geometry.directions[pickIndex];
            const projection = (point) =>
                (point[0] - corner[0]) * direction[0] + (point[1] - corner[1]) * direction[1];
            const keepStart = projection(segment.start) > projection(segment.end);
            const far = keepStart ? segment.start : segment.end;
            // Do not guess the resulting topology if the whole edge disappears.
            if (samePoint(far, tangent)) return false;
            changes.push({
                entity,
                segmentIndex,
                segment: { ...segment, start: keepStart ? far : tangent, end: keepStart ? tangent : far },
            });
        }
        for (const change of changes) {
            change.entity.segments[change.segmentIndex] = change.segment;
            change.entity.modified = true;
        }
        entities.push({
            handle: `@corner${index}`,
            actionIndex: index,
            modified: true,
            type: action.op === 'fillet' ? 'ARC' : 'LINE',
            layer: changes[0].entity.layer,
            segments: geometry.segments,
        });
        return true;
    }
    function resultGeometry() {
        const layerKey = (name) => layerName(name).toLowerCase();
        const lockedLayers = new Set((state.base.layers ?? [])
            .filter((layer) => layer && typeof layer.name === 'string' && layer.locked)
            .map((layer) => layerKey(layer.name)));
        for (const entity of state.base.entities ?? []) {
            if (entity.locked) lockedLayers.add(layerKey(entity.layer));
        }
        let entities = (state.base.entities ?? []).map((entity) => ({
            ...entity,
            locked: lockedLayers.has(layerKey(entity.layer)),
            segments: [...(entity.segments ?? [])],
        }));
        const baked = new Set();
        const layers = new Set(['0', ...(state.base.layers ?? []).filter((layer) => layer && typeof layer.name === 'string').map((layer) => layerKey(layer.name)), ...entities.map((entity) => layerKey(entity.layer))]);
        const validTarget = (name) => layers.has(layerKey(name)) && !lockedLayers.has(layerKey(name));
        for (let index = 0; index < state.actions.length; index += 1) {
            const action = state.actions[index];
            if (!action || typeof action !== 'object') return { entities, baked, incomplete: index };
            const layer = action.op === 'layer' && typeof action.name === 'string' ? action.name.trim() : '';
            if (layer && !layers.has(layerKey(layer)) && action.visible !== false && action.locked !== true && !action.linetype) {
                layers.add(layerKey(layer));
                baked.add(index);
                continue;
            }
            if (['line', 'circle', 'arc', 'rectangle', 'lwpolyline'].includes(action.op)) {
                if (!validTarget(action.layer)) return { entities, baked, incomplete: index };
                const segments = actionSegments(action);
                if (segments.length) {
                    entities.push({
                        handle: `@action${index}`,
                        actionIndex: index,
                        type: action.op.toUpperCase(),
                        layer: layerName(action.layer),
                        segments,
                        ...(action.closed ? { closed: true } : {}),
                    });
                    baked.add(index);
                } else return { entities, baked, incomplete: index };
                continue;
            }
            // The local evaluator is not MiniCAD. Stop at operations whose output
            // cannot be derived faithfully, rather than drawing a false result.
            if (['offset', 'trim', 'join', 'fastener', 'requirements', 'table', 'requirements_edit', 'table_edit', 'hatch', 'hatch_edit', 'text_edit', 'layer'].includes(action.op))
                return { entities, baked, incomplete: index };
            if (action.select && ['outer', 'holes', 'area', 'bounds', 'center'].some((key) => Object.hasOwn(action.select, key)))
                return { entities, baked, incomplete: index };
            if (Array.isArray(action.select?.handles) && action.select.handles.some((handle) => !isNativeHandle(handle) ||
                !entitiesByHandle(handle, entities).length))
                return { entities, baked, incomplete: index };
            if (Array.isArray(action.select?.types) && entities.some((entity) => entity.actionIndex !== undefined))
                return { entities, baked, incomplete: index };
            if (action.op === 'delete') {
                if (!entities.some((entity) => selectedBy(entity, action.select)) || entities.some((entity) => entity.locked && selectedBy(entity, action.select)))
                    return { entities, baked, incomplete: index };
                entities = entities.filter((entity) => !selectedBy(entity, action.select));
                baked.add(index);
                continue;
            }
            if (['move', 'rotate', 'scale', 'mirror'].includes(action.op)) {
                const matrix = transformMatrix(action);
                if (!matrix || !Object.values(matrix).every(Number.isFinite) ||
                    (action.layer && !validTarget(action.layer)))
                    return { entities, baked, incomplete: index };
                const selected = entities.filter((entity) => selectedBy(entity, action.select));
                if (!selected.length || selected.some((entity) => entity.text || entity.insert || entity.localEditable === false || entity.locked))
                    return { entities, baked, incomplete: index };
                if (action.copy) {
                    for (const entity of selected) {
                        entities.push({
                            ...entity,
                            handle: `@copy${index}_${entities.length}`,
                            actionIndex: index,
                            modified: true,
                            layer: action.layer ? layerName(action.layer) : entity.layer,
                            segments: entity.segments.map((segment) => transformSegment(segment, matrix)),
                        });
                    }
                } else {
                    for (const entity of selected) {
                        entity.segments = entity.segments.map((segment) => transformSegment(segment, matrix));
                        entity.modified = true;
                        if (action.layer) entity.layer = layerName(action.layer);
                    }
                }
                baked.add(index);
                continue;
            }
            if (action.op === 'fillet' || action.op === 'chamfer') {
                if (action.corners || action.layer || !bakeCorner(action, entities, index))
                    return { entities, baked, incomplete: index };
                baked.add(index);
                continue;
            }
            return { entities, baked, incomplete: index };
        }
        return { entities, baked };
    }

    function displayedGeometry() {
        if (isCadMode()) return { ...(state.cadFrame ?? state.base), native: true, baked: new Set() };
        return state.nativePreview
            ? { ...state.nativePreview, native: true, baked: new Set() }
            : resultGeometry();
    }
    function actionSegments(action) {
        if (!action || typeof action !== 'object') return [];
        switch (action.op) {
            case 'fillet':
            case 'chamfer':
                return [];
            case 'line':
                return isPoint(action.start) && isPoint(action.end)
                    ? [{ kind: 'line', start: action.start, end: action.end }]
                    : [];
            case 'rectangle': {
                if (!isPoint(action.start) || !isPoint(action.end)) return [];
                const [a, b] = [action.start, action.end];
                return [
                    { kind: 'line', start: [a[0], a[1]], end: [b[0], a[1]] },
                    { kind: 'line', start: [b[0], a[1]], end: [b[0], b[1]] },
                    { kind: 'line', start: [b[0], b[1]], end: [a[0], b[1]] },
                    { kind: 'line', start: [a[0], b[1]], end: [a[0], a[1]] },
                ];
            }
            case 'circle':
                return isPoint(action.center) && Number(action.radius) > 0
                    ? [
                          {
                              kind: 'arc',
                              center: action.center,
                              radius: Number(action.radius),
                              startAngle: 0,
                              endAngle: 360,
                              counterClockwise: true,
                              start: [action.center[0] + Number(action.radius), action.center[1]],
                              end: [action.center[0] + Number(action.radius), action.center[1]],
                          },
                      ]
                    : [];
            case 'arc': {
                if (
                    !isPoint(action.center) ||
                    !(Number(action.radius) > 0) ||
                    !Number.isFinite(Number(action.start_angle)) ||
                    !Number.isFinite(Number(action.sweep))
                )
                    return [];
                const start = Number(action.start_angle);
                const sweep = Number(action.sweep);
                const at = (degrees) => [
                    action.center[0] + Number(action.radius) * Math.cos(degrees * RAD),
                    action.center[1] + Number(action.radius) * Math.sin(degrees * RAD),
                ];
                return [
                    {
                        kind: 'arc',
                        center: action.center,
                        radius: Number(action.radius),
                        startAngle: start,
                        endAngle: start + sweep,
                        counterClockwise: sweep > 0,
                        start: at(start),
                        end: at(start + sweep),
                    },
                ];
            }
            case 'lwpolyline': {
                const vertices = (Array.isArray(action.vertices) ? action.vertices : []).filter(
                    (vertex) => Array.isArray(vertex) && vertex.length >= 2,
                );
                if (vertices.length < 2) return [];
                const segments = [];
                const count = vertices.length;
                for (let index = 0; index < count - (action.closed ? 0 : 1); index += 1) {
                    const from = vertices[index];
                    const to = vertices[(index + 1) % count];
                    segments.push(
                        bulgeSegment(
                            [Number(from[0]), Number(from[1])],
                            [Number(to[0]), Number(to[1])],
                            Number(from[2]) || 0,
                        ),
                    );
                }
                return segments;
            }
            default:
                return [];
        }
    }
    function bulgeSegment(start, end, bulge) {
        if (!Number.isFinite(bulge) || Math.abs(bulge) < 1e-12) return { kind: 'line', start, end };
        const theta = 4 * Math.atan(bulge);
        const dx = end[0] - start[0];
        const dy = end[1] - start[1];
        const chord = Math.hypot(dx, dy);
        if (chord < 1e-12) return { kind: 'line', start, end };
        const mid = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
        const left = [-dy / chord, dx / chord];
        const offset = chord / (2 * Math.tan(theta / 2));
        const center = [mid[0] + left[0] * offset, mid[1] + left[1] * offset];
        return {
            kind: 'arc',
            center,
            radius: Math.hypot(start[0] - center[0], start[1] - center[1]),
            startAngle: (Math.atan2(start[1] - center[1], start[0] - center[0]) * 180) / Math.PI,
            endAngle: (Math.atan2(end[1] - center[1], end[0] - center[0]) * 180) / Math.PI,
            counterClockwise: theta > 0,
            start,
            end,
        };
    }
    function ellipseSweep(segment) {
        const start = Number(segment.startAngle) || 0;
        const end = Number(segment.endAngle) || 0;
        if (Math.abs(end - start) >= 360 - 1e-9) return segment.counterClockwise ? 360 : -360;
        return segment.counterClockwise ? (((end - start) % 360) + 360) % 360 : -((((start - end) % 360) + 360) % 360);
    }
    function ellipsePoint(segment, angle) {
        const radians = (angle * Math.PI) / 180;
        const cos = Math.cos(radians);
        const sin = Math.sin(radians);
        return [
            segment.center[0] + segment.u[0] * cos + segment.v[0] * sin,
            segment.center[1] + segment.u[1] * cos + segment.v[1] * sin,
        ];
    }
    function drawSegment(segment) {
        if (segment.kind === 'line') {
            const a = toScreen(segment.start[0], segment.start[1]);
            const b = toScreen(segment.end[0], segment.end[1]);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.stroke();
            return;
        }
        if (segment.kind === 'ellipse') {
            const sweep = ellipseSweep(segment);
            const center = toScreen(...segment.center);
            const scale = state.scale;
            const start = segment.startAngle * RAD;
            ctx.beginPath();
            ctx.save();
            // Canvas transforms the unit-circle path to the exact affine ellipse.
            ctx.transform(segment.u[0] * scale, -segment.u[1] * scale,
                segment.v[0] * scale, -segment.v[1] * scale, center.x, center.y);
            ctx.arc(0, 0, 1, start, start + sweep * RAD, sweep < 0);
            ctx.restore();
            ctx.stroke();
            return;
        }
        const center = toScreen(segment.center[0], segment.center[1]);
        const radius = Math.max(0.5, segment.radius * state.scale);
        const full = Math.abs(segment.endAngle - segment.startAngle) >= 360 - 1e-9;
        if (full) {
            ctx.beginPath();
            ctx.arc(center.x, center.y, radius, 0, Math.PI * 2);
            ctx.stroke();
            return;
        }
        let start = -segment.startAngle * RAD;
        let end = -segment.endAngle * RAD;
        if (segment.counterClockwise) while (end >= start) end -= Math.PI * 2;
        else while (end <= start) end += Math.PI * 2;
        ctx.beginPath();
        ctx.arc(center.x, center.y, radius, start, end, segment.counterClockwise);
        ctx.stroke();
    }
    function marker(point, radius = 3) {
        const screen = toScreen(point[0], point[1]);
        ctx.beginPath();
        ctx.arc(screen.x, screen.y, radius, 0, Math.PI * 2);
        ctx.fill();
    }
    function drawDraft() {
        const draft = state.draft;
        if (!draft) return;
        const points = draft.points ?? [];
        const preview = state.pointer ? [...points, state.pointer] : points;
        ctx.strokeStyle = theme().blue;
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        if (draft.tool === 'rectangle' && preview.length >= 2) {
            const a = preview[0];
            const b = preview[preview.length - 1];
            for (const segment of actionSegments({ op: 'rectangle', start: [a.x, a.y], end: [b.x, b.y] }))
                drawSegment(segment);
        } else if (draft.tool === 'circle' && preview.length >= 2) {
            const center = toScreen(preview[0].x, preview[0].y);
            const radius = Math.hypot(preview[1].x - preview[0].x, preview[1].y - preview[0].y);
            ctx.beginPath();
            ctx.arc(center.x, center.y, Math.max(0.5, radius * state.scale), 0, Math.PI * 2);
            ctx.stroke();
        } else if (preview.length >= 2) {
            for (let index = 1; index < preview.length; index += 1) {
                const a = toScreen(preview[index - 1].x, preview[index - 1].y);
                const b = toScreen(preview[index].x, preview[index].y);
                ctx.beginPath();
                ctx.moveTo(a.x, a.y);
                ctx.lineTo(b.x, b.y);
                ctx.stroke();
            }
        }
        ctx.setLineDash([]);
        ctx.fillStyle = theme().orange;
        for (const point of points) marker([point.x, point.y], 3);
    }
    function drawPointer(width, height) {
        if (!state.pointer) return;
        const point = toScreen(state.pointer.x, state.pointer.y);
        if (point.x < 0 || point.x > width || point.y < 0 || point.y > height) return;
        ctx.strokeStyle = theme().focus;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(point.x - 7, point.y);
        ctx.lineTo(point.x + 7, point.y);
        ctx.moveTo(point.x, point.y - 7);
        ctx.lineTo(point.x, point.y + 7);
        ctx.stroke();
    }
    function snap(point, event) {
        if (state.cadLoading || state.cadError || (isCadMode() ? !cadFrameReady() : state.nativePreview) || !state.snap || event?.altKey) return point;
        paintRect = canvas.getBoundingClientRect();
        try {
            let best = point;
            let bestDistance = 11;
            const screen = toScreen(point.x, point.y);
            const candidates = [];
            const result = isCadMode() ? displayedGeometry() : resultGeometry();
            if (result.incomplete !== undefined) return point;
            for (const entity of result.entities) {
                if (!isLayerVisible(entity?.layer)) continue;
                for (const segment of entity?.segments ?? []) {
                    candidates.push(segment.start, segment.end);
                    if (segment.center) candidates.push(segment.center);
                }
            }
            for (const candidate of candidates) {
                const projected = toScreen(candidate[0], candidate[1]);
                const distance = Math.hypot(projected.x - screen.x, projected.y - screen.y);
                if (distance < bestDistance) {
                    bestDistance = distance;
                    best = { x: candidate[0], y: candidate[1] };
                }
            }
            if (bestDistance < 11) return best;
            if (!(state.gridSize > 0)) return point;
            const step = state.gridSize;
            return { x: Math.round(point.x / step) * step, y: Math.round(point.y / step) * step };
        } finally {
            paintRect = null;
        }
    }
    function normalizeAngle(value) {
        return ((value % 360) + 360) % 360;
    }
    function angleInArc(angle, segment) {
        const start = normalizeAngle(Number(segment.startAngle) || 0);
        const end = normalizeAngle(Number(segment.endAngle) || 0);
        if (Math.abs((Number(segment.endAngle) || 0) - (Number(segment.startAngle) || 0)) >= 360 - 1e-9) return true;
        const current = normalizeAngle(angle);
        if (segment.counterClockwise) {
            return normalizeAngle(current - start) <= normalizeAngle(end - start) + 1e-6;
        }
        return normalizeAngle(start - current) <= normalizeAngle(start - end) + 1e-6;
    }
    // Isolate real polynomial roots on a bounded interval using derivative roots.
    // Between successive derivative roots the polynomial is monotone. Include
    // stationary roots at the boundaries as well as sign-changing roots.
    function polynomialRoots(coefficients, low, high) {
        const scale = Math.max(...coefficients.map(Math.abs));
        if (!scale || !Number.isFinite(scale)) return [];
        const c = coefficients.map((value) => value / scale);
        while (c.length > 1 && c.at(-1) === 0) c.pop();
        if (c.length === 1) return [];
        if (c.length === 2) {
            const root = -c[0] / c[1];
            return root >= low && root <= high ? [root] : [];
        }
        const evaluate = (x) => c.reduceRight((sum, value) => sum * x + value, 0);
        const critical = polynomialRoots(c.slice(1).map((value, i) => value * (i + 1)), low, high);
        const bounds = [low, ...critical.filter((x) => x > low && x < high), high].sort((a, b) => a - b);
        const roots = bounds.filter((x) => Math.abs(evaluate(x)) <= 32 * Number.EPSILON);
        for (let i = 1; i < bounds.length; i++) {
            let a = bounds[i - 1], b = bounds[i];
            let fa = evaluate(a), fb = evaluate(b);
            if (fa === 0 || fb === 0 || Math.sign(fa) === Math.sign(fb)) continue;
            while (b - a > 8 * Number.EPSILON) {
                const mid = (a + b) / 2;
                const fm = evaluate(mid);
                if (fm === 0) { a = b = mid; break; }
                if (Math.sign(fa) === Math.sign(fm)) { a = mid; fa = fm; }
                else b = mid;
            }
            roots.push((a + b) / 2);
        }
        return roots;
    }
    function nearestEllipsePoint(point, segment) {
        const first = segment.startAngle * RAD;
        const sweep = ellipseSweep(segment) * RAD;
        const end = first + sweep;
        let best = ellipsePoint(segment, segment.startAngle);
        let distance = Math.hypot(point.x - best[0], point.y - best[1]);
        const consider = (angle) => {
            const p = ellipsePoint(segment, angle / RAD);
            const d = Math.hypot(point.x - p[0], point.y - p[1]);
            if (d < distance) { best = p; distance = d; }
        };
        consider(end);
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
        const r = [segment.center[0] - point.x, segment.center[1] - point.y];
        const magnitude = Math.max(...r.map(Math.abs), ...segment.u.map(Math.abs), ...segment.v.map(Math.abs));
        if (!magnitude || !Number.isFinite(magnitude)) return best;
        const rn = r.map((v) => v / magnitude);
        const count = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
        for (let i = 0; i < count; i++) {
            const a = first + sweep * i / count, b = first + sweep * (i + 1) / count;
            const mid = (a + b) / 2, cos = Math.cos(mid), sin = Math.sin(mid);
            const u = segment.u.map((v, j) => (v / magnitude) * cos + (segment.v[j] / magnitude) * sin);
            const v = segment.v.map((v, j) => (v / magnitude) * cos - (segment.u[j] / magnitude) * sin);
            // d/dθ |r + u cosθ + v sinθ|² / 2 = A cosθ + B sinθ + C sinθ cosθ + D cos(2θ).
            const A = dot(rn, v), B = -dot(rn, u), C = dot(v, v) - dot(u, u), D = dot(u, v);
            const bound = Math.tan(Math.abs(b - a) / 4);
            const roots = polynomialRoots([A + D, 2 * (B + C), -6 * D, 2 * (B - C), D - A], -bound, bound);
            consider(a); consider(b);
            for (const root of roots) consider(mid + 2 * Math.atan(root));
        }
        return best;
    }
    function nearestOnSegment(point, segment) {
        if (segment.kind === 'line') {
            const dx = segment.end[0] - segment.start[0];
            const dy = segment.end[1] - segment.start[1];
            const length = dx * dx + dy * dy;
            const t = length
                ? Math.max(
                      0,
                      Math.min(1, ((point.x - segment.start[0]) * dx + (point.y - segment.start[1]) * dy) / length),
                  )
                : 0;
            return [segment.start[0] + dx * t, segment.start[1] + dy * t];
        }
        if (segment.kind === 'ellipse') return nearestEllipsePoint(point, segment);
        const dx = point.x - segment.center[0];
        const dy = point.y - segment.center[1];
        const length = Math.hypot(dx, dy);
        if (length < 1e-9) return segment.start;
        const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
        if (angleInArc(angle, segment)) {
            return [
                segment.center[0] + (dx / length) * segment.radius,
                segment.center[1] + (dy / length) * segment.radius,
            ];
        }
        const startDistance = Math.hypot(point.x - segment.start[0], point.y - segment.start[1]);
        const endDistance = Math.hypot(point.x - segment.end[0], point.y - segment.end[1]);
        return startDistance <= endDistance ? segment.start : segment.end;
    }
    function segmentDistance(point, segment) {
        const nearest = nearestOnSegment(point, segment);
        return Math.hypot(point.x - nearest[0], point.y - nearest[1]);
    }
    function canPickPrefix(result) {
        return !state.nativePreview && result.incomplete !== undefined &&
            state.selected === result.incomplete && state.tool === 'select' && !state.pickMode;
    }
    function pickedCadEntities() {
        return isCadMode() && state.picked.size
            ? displayedGeometry().entities.filter((entity) => state.picked.has(entity.handle) && isNativeHandle(entity.handle))
            : [];
    }

    function isAnnotation(entity) {
        return ['HATCH', 'INSERT', 'TEXT', 'MTEXT'].includes(entity.type);
    }

    function canAppendUsingSelection() {
        return isCadMode() && !state.cadPicker && cadFrameReady();
    }

    function pickingNativeInputs() {
        const prefix = state.nativePreview?.prefix;
        return prefix !== undefined && (prefix === state.selected || prefix === state.actions.length) &&
            state.tool === 'select' && !state.pickMode;
    }

    function hitEntityEdge(point, forCorner = false, edgesOnly = false) {
        const nativeInputs = !forCorner && pickingNativeInputs();
        const cad = isCadMode();
        const result = cad ? displayedGeometry() : nativeInputs ? state.nativePreview : resultGeometry();
        const inputOnly = !forCorner && canPickPrefix(result);
        if (cad ? !cadFrameReady() : state.cadLoading || state.cadError || (state.nativePreview && !nativeInputs) ||
            (result.incomplete !== undefined && !inputOnly)) return undefined;
        if (!cad && !nativeInputs && state.tab === 'params' && state.tool === 'select' && !state.pickMode &&
            (state.actions.length > 1 || result.baked.size) &&
            (state.selected !== result.incomplete || state.selected > 0)) return undefined;
        let best;
        let distance = 9 / state.scale;
        for (const entity of result.entities) {
            if (!isLayerVisible(entity.layer) || entity.locked || (nativeInputs && !isNativeHandle(entity.handle))) continue;
            if (forCorner && entity.localEditable === false) continue;
            if ((forCorner || inputOnly) && !isNativeHandle(entity.handle)) continue;
            for (let segmentIndex = 0; segmentIndex < entity.segments.length; segmentIndex += 1) {
                const segment = entity.segments[segmentIndex];
                if (forCorner && segment.kind !== 'line') continue;
                const nearest = nearestOnSegment(point, segment);
                const current = Math.hypot(point.x - nearest[0], point.y - nearest[1]);
                if (current <= distance) {
                    distance = current;
                    best = { entity, segmentIndex, point: nearest };
                }
            }
        }
        if (!best && !forCorner && !edgesOnly && state.cadScene) {
            for (const handle of state.cadScene.pick(point)) {
                const entity = result.entities.find((item) => item.handle === handle && item.native && !item.modified &&
                    item.localEditable === false && !item.locked && isLayerVisible(item.layer));
                // No fabricated segment index: composite objects are selected by handle only.
                if (entity && isNativeHandle(handle)) return { entity, point: [point.x, point.y] };
            }
        }
        return best;
    }
    function hitEntity(point) {
        return hitEntityEdge(point)?.entity;
    }
    function hitActionEdge(point) {
        const result = resultGeometry();
        if (state.nativePreview || result.incomplete !== undefined) return undefined;
        let best;
        let distance = 8 / state.scale;
        for (const entity of result.entities) {
            if (entity.actionIndex === undefined || entity.modified || !isLayerVisible(entity.layer)) continue;
            const action = state.actions[entity.actionIndex];
            if (!['rectangle', 'lwpolyline'].includes(action?.op)) continue;
            for (let segmentIndex = 0; segmentIndex < entity.segments.length; segmentIndex += 1) {
                const segment = entity.segments[segmentIndex];
                if (segment.kind !== 'line') continue;
                const nearest = nearestOnSegment(point, segment);
                const current = Math.hypot(point.x - nearest[0], point.y - nearest[1]);
                if (current <= distance) {
                    distance = current;
                    best = { action: entity.actionIndex, segment: segmentIndex, point: nearest };
                }
            }
        }
        return best;
    }
    function hitAction(point) {
        const result = resultGeometry();
        if (result.incomplete !== undefined) return -1;
        const edge = hitEntityEdge(point);
        if (edge) return edge.entity.actionIndex ?? -1;
        const tolerance = 8 / state.scale;
        for (let index = state.actions.length - 1; index >= 0; index -= 1) {
            const action = state.actions[index];
            if (action?.op === 'fastener' && isLayerVisible(action.layer) &&
                Math.hypot(point.x - (Number(action.x) || 0), point.y - (Number(action.y) || 0)) <= tolerance)
                return index;
        }
        return -1;
    }
    function isNativeHandle(handle) {
        return typeof handle === 'string' && /^[0-9A-F]+$/i.test(handle);
    }
    function click(event) {
        if (event.button !== 0) return;
        if (isCadMode()) {
            if (!cadFrameReady()) {
                status(state.cadError || state.cadFrame?.error || L('Calculating preview in MiniCAD…'), 'error');
                return;
            }
            if (state.cadPicker) {
                const point = toWorld(event.clientX, event.clientY);
                const coordinates = ['axis', 'point'].includes(state.cadPicker.field.kind);
                pickForCadStep(coordinates ? snap(point, event) : point, event.shiftKey);
                return;
            }
        }
        const result = isCadMode() ? state.cadFrame : resultGeometry();
        const nativeInputs = pickingNativeInputs();
        if (!isCadMode() && (state.cadLoading || state.cadError || (state.nativePreview && !nativeInputs) ||
            (!nativeInputs && result.incomplete !== undefined && !canPickPrefix(result)))) {
            status(L('Canvas picking is unavailable in this preview.'), 'error');
            return;
        }
        const world = toWorld(event.clientX, event.clientY);
        // Grid snapping must never move a selection click away from its edge.
        const point = state.pickMode || state.tool === 'select' || isProfileMode() ? world : snap(world, event);
        if (isProfileMode()) {
            const entity = hitEntity(point);
            if (entity) {
                const profile = state.base.profiles.find(
                    (item) =>
                        Array.isArray(item.handles) &&
                        item.handles.some((handle) => String(handle).toUpperCase() === entity.handle),
                );
                if (profile) toggleProfile(profile.handles);
            }
            return;
        }
        if (state.pickMode) {
            if (state.pendingPicks.length >= 2) return;
            let pick;
            if (!state.pendingPicks.length && state.pickKind === 'auto') {
                const native = hitEntityEdge(point, true);
                const generated = hitActionEdge(point);
                const distance = (edge) => edge ? Math.hypot(point.x - edge.point[0], point.y - edge.point[1]) : Infinity;
                if (!native && !generated) {
                    status(L('Click an existing edge.'));
                    return;
                }
                state.pickKind = distance(generated) < distance(native) ? 'actions' : 'drawing';
            }
            if (state.pickKind === 'actions') {
                const edge = hitActionEdge(point);
                if (!edge) {
                    status(L('Click an existing edge.'));
                    return;
                }
                if (state.pendingPicks.some((item) => item.action === edge.action && item.segment === edge.segment)) {
                    status(L('Pick a different edge.'), 'error');
                    return;
                }
                pick = {
                    action: edge.action,
                    segment: edge.segment,
                    point: [Number(edge.point[0].toFixed(6)), Number(edge.point[1].toFixed(6))],
                };
            } else {
                const edge = hitEntityEdge(point, true);
                if (!edge) {
                    status(L('Click an existing edge.'));
                    return;
                }
                pick = {
                    handle: edge.entity.handle,
                    point: [Number(edge.point[0].toFixed(6)), Number(edge.point[1].toFixed(6))],
                };
                if (['LWPOLYLINE', 'POLYLINE'].includes(edge.entity.type)) pick.segment = edge.segmentIndex;
            }
            state.pendingPicks.push(pick);
            updateCornerPanel();
            if (state.pendingPicks.length < 2) {
                status(L('Pick 2/2: click the second edge'));
                draw();
                return;
            }
            status(L('Ready. Set the size and add the operation.'));
            const size = $('corner-size');
            size.focus();
            size.select?.();
            draw();
            return;
        }
        if (state.tool === 'select') {
            const action = isCadMode() ? -1 : hitAction(point);
            if (action >= 0) {
                state.selected = action;
                state.tab = 'params';
                renderAll();
                return;
            }
            const edge = hitEntityEdge(point);
            const entity = edge?.entity;
            if (entity && isNativeHandle(entity.handle)) {
                if (state.picked.has(entity.handle)) {
                    state.picked.delete(entity.handle);
                    state.pickedPoints.delete(entity.handle);
                } else {
                    state.picked.add(entity.handle);
                    state.pickedPoints.set(entity.handle, {
                        handle: entity.handle,
                        point: edge.point,
                        ...(['LWPOLYLINE', 'POLYLINE'].includes(entity.type) ? { segment: edge.segmentIndex } : {}),
                    });
                }
                status(L('Handle: {0}').replace('{0}', entity.handle));
                updateButtons();
                draw();
                renderForm();
            }
            return;
        }
        if (!state.draft) state.draft = { tool: state.tool, points: [] };
        const last = state.draft.points.at(-1);
        if (state.tool === 'polyline' && last && Math.hypot(last.x - point.x, last.y - point.y) < 1e-9) return;
        state.draft.points.push(point);
        const points = state.draft.points;
        if (state.tool === 'line' && points.length === 2) {
            if (Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) > 1e-9)
                addAction({ op: 'line', start: [points[0].x, points[0].y], end: [points[1].x, points[1].y] });
            else state.draft = null;
        } else if (state.tool === 'rectangle' && points.length === 2) {
            if (Math.abs(points[1].x - points[0].x) > 1e-9 && Math.abs(points[1].y - points[0].y) > 1e-9)
                addAction({ op: 'rectangle', start: [points[0].x, points[0].y], end: [points[1].x, points[1].y] });
            else state.draft = null;
        } else if (state.tool === 'circle' && points.length === 2) {
            const radius = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
            if (radius > 1e-9) addAction({ op: 'circle', center: [points[0].x, points[0].y], radius });
            else state.draft = null;
        } else if (state.tool === 'arc' && points.length === 3) {
            const center = points[0];
            const radius = Math.hypot(points[1].x - center.x, points[1].y - center.y);
            const start = (Math.atan2(points[1].y - center.y, points[1].x - center.x) * 180) / Math.PI;
            let sweep = (Math.atan2(points[2].y - center.y, points[2].x - center.x) * 180) / Math.PI - start;
            while (sweep <= -180) sweep += 360;
            while (sweep > 180) sweep -= 360;
            if (radius > 1e-9 && Math.abs(sweep) > 1e-9)
                addAction({ op: 'arc', center: [center.x, center.y], radius, start_angle: start, sweep });
            else state.draft = null;
        }
        draw();
    }
    function addAction(fields) {
        const layer = (state.currentLayer || '').trim();
        if (layer) state.hiddenLayers.delete(layer);
        const action = { op: fields.op, ...fields };
        if (layer && opDef(fields.op)?.fields.some((field) => field.key === 'layer')) action.layer = layer;
        const at = state.actions.length;
        state.draft = null;
        state.tab = 'params';
        commit(() => state.actions.splice(at, 0, action), at);
        status(L('Operation added.'));
    }
    function finishDraft() {
        if (!state.draft || (isCadMode() ? !cadFrameReady() : state.nativePreview || resultGeometry().incomplete !== undefined)) return;
        if (state.draft.tool === 'polyline') {
            const points = [...state.draft.points];
            const closed = $('closed').getAttribute('aria-pressed') === 'true';
            const first = points[0], last = points.at(-1);
            if (closed && points.length > 2 && Math.hypot(first.x - last.x, first.y - last.y) < 1e-9) points.pop();
            if (points.length >= 2) {
                addAction({
                    op: 'lwpolyline',
                    vertices: points.map((point) => [point.x, point.y, 0]),
                    closed,
                });
            } else {
                state.draft = null;
                draw();
            }
        }
    }
    function toggleProfile(handles) {
        if (!state.profile)
            state.profile = {
                operation: state.mode === 'revolve' ? 'revolve' : 'extrude',
                source: state.source,
                handles: [],
                plane: 'XY',
            };
        const current = new Set(Array.isArray(state.profile.handles) ? state.profile.handles : []);
        const present = handles.every((handle) => current.has(String(handle).toUpperCase()));
        for (const handle of handles) {
            if (present) current.delete(String(handle).toUpperCase());
            else current.add(String(handle).toUpperCase());
        }
        commit(() => {
            state.profile.handles = [...current];
        });
    }

    /* -------------------------------------------------------------- fit/zoom */
    function fit() {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        const add = (point) => {
            if (!isPoint(point)) return;
            if (point[0] < minX) minX = point[0];
            if (point[0] > maxX) maxX = point[0];
            if (point[1] < minY) minY = point[1];
            if (point[1] > maxY) maxY = point[1];
        };
        const result = displayedGeometry();
        for (const entity of result.entities) {
            if (!isLayerVisible(entity.layer)) continue;
            if (entity.native && !entity.modified && Array.isArray(entity.bounds)) {
                add(entity.bounds.slice(0, 2));
                add(entity.bounds.slice(2, 4));
            }
            if (entity.text) add(entity.text.insert);
            if (entity.insert) add(entity.insert);
            for (const segment of entity.segments) {
                add(segment.start);
                add(segment.end);
                if (segment.kind === 'arc') {
                    for (const angle of [0, 90, 180, 270]) {
                        if (angleInArc(angle, segment)) add([
                            segment.center[0] + segment.radius * Math.cos(angle * RAD),
                            segment.center[1] + segment.radius * Math.sin(angle * RAD),
                        ]);
                    }
                } else if (segment.kind === 'ellipse') {
                    for (let axis = 0; axis < 2; axis += 1) {
                        const angle = Math.atan2(segment.v[axis], segment.u[axis]) / RAD;
                        for (const candidate of [angle, angle + 180]) {
                            if (angleInArc(candidate, segment)) add(ellipsePoint(segment, candidate));
                        }
                    }
                }
            }
        }
        if (!result.native) {
            for (let index = 0; index < (result.incomplete ?? state.actions.length); index += 1) {
                const action = state.actions[index];
                if (action?.op === 'fastener' && isLayerVisible(action.layer))
                    add([Number(action.x) || 0, Number(action.y) || 0]);
            }
        }
        if (!Number.isFinite(minX)) {
            state.scale = 6;
            state.pan = { x: 0, y: 0 };
            draw();
            return;
        }
        const width = Math.max(20, maxX - minX);
        const height = Math.max(20, maxY - minY);
        const rect = canvas.getBoundingClientRect();
        state.scale = Math.max(1e-4, Math.min(80, Math.min(rect.width / (width * 1.3), rect.height / (height * 1.3))));
        state.pan = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
        draw();
    }
    function zoom(factor) {
        state.cadAutoFit = false;
        const rect = canvas.getBoundingClientRect();
        const before = toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
        state.scale = Math.max(1e-4, Math.min(200, state.scale * factor));
        const after = toWorld(rect.left + rect.width / 2, rect.top + rect.height / 2);
        state.pan.x += before.x - after.x;
        state.pan.y += before.y - after.y;
        draw();
    }

    /* -------------------------------------------------------------- palette */
    function openPalette(kind = 'operations') {
        state.paletteFocus = document.activeElement;
        state.paletteKind = kind;
        $('palette-title').textContent = kind === 'annotations' ? L('Select annotation') : $('add-item').textContent.slice(2);
        $('palette').hidden = false;
        $('palette-search').value = '';
        renderPalette();
        setTimeout(() => $('palette-search').focus(), 0);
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
    function renderPalette() {
        const container = $('palette-groups');
        container.replaceChildren();
        const query = $('palette-search').value.trim().toLowerCase();
        const hintElement = $('palette-hint');
        if (state.paletteKind === 'annotations') {
            const grid = document.createElement('div');
            grid.className = 'palette-grid';
            const entities = displayedGeometry().entities.filter((entity) =>
                isAnnotation(entity) && entity.native && isNativeHandle(entity.handle) &&
                !entity.locked && isLayerVisible(entity.layer));
            for (const entity of entities) {
                const label = `${entity.type} #${entity.handle} · ${entity.layer}`;
                if (query && !label.toLowerCase().includes(query)) continue;
                const button = editorButton(label, () => {
                    state.picked.clear();
                    state.pickedPoints.clear();
                    state.picked.add(entity.handle);
                    closePalette();
                    updateButtons();
                    renderForm();
                    draw();
                    status(template('Handle: {0}', entity.handle));
                });
                button.className = 'palette-item';
                grid.append(button);
            }
            hintElement.textContent = grid.childElementCount ? '' : L('No selectable annotations.');
            container.append(grid);
            return;
        }
        if (isBodyList()) {
            const section = groupHeading(container, L('Bodies'));
            const grid = document.createElement('div');
            grid.className = 'palette-grid';
            const items = [
                ...state.primitives.map((primitive) => ({
                    id: `primitive:${primitive.id}`,
                    label: L(primitive.label, primitive.label),
                })),
                { id: 'source', label: L('Imported STEP or STL') },
                { id: 'boolean', label: L('Boolean result') },
            ];
            for (const item of items) {
                if (query && !`${item.label} ${item.id}`.toLowerCase().includes(query)) continue;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'palette-item';
                const strong = document.createElement('strong');
                strong.textContent = item.label;
                button.append(strong);
                button.addEventListener('click', () => {
                    addSceneItem(item.id);
                    closePalette();
                });
                grid.append(button);
            }
            section.append(grid);
            hintElement.textContent = grid.childElementCount ? L('Add a body to the scene.') : L('No matching bodies.');
            return;
        }
        const groups = new Map();
        for (const operation of isSceneMode() ? state.sceneActions : state.operations) {
            if (operation.mode !== state.mode && operation.mode !== 'both') continue;
            const group = isSceneMode() ? 'actions' :
                operation.op === 'layer'
                    ? 'layer'
                    : ['requirements', 'table', 'requirements_edit', 'table_edit'].includes(operation.op)
                      ? 'annotate'
                      : [
                              'move',
                              'rotate',
                              'scale',
                              'mirror',
                              'offset',
                              'trim',
                              'fillet',
                              'chamfer',
                              'join',
                              'delete',
                          ].includes(operation.op)
                        ? 'modify'
                        : 'geometry';
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(operation);
        }
        const names = {
            actions: L('Actions'),
            geometry: L('Create geometry'),
            modify: L('Modify geometry'),
            annotate: L('Annotations'),
            layer: L('Create layer'),
        };
        let shown = 0;
        for (const [group, operations] of groups) {
            const section = groupHeading(container, names[group]);
            const grid = document.createElement('div');
            grid.className = 'palette-grid';
            for (const operation of operations) {
                const label = L(operation.label, operation.label);
                const description = L(operation.description, operation.description);
                if (query && !`${label} ${description} ${operation.op}`.toLowerCase().includes(query)) continue;
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'palette-item';
                const strong = document.createElement('strong');
                strong.textContent = label;
                button.append(strong);
                if (description !== label) {
                    const span = document.createElement('span');
                    span.textContent = description;
                    button.append(span);
                }
                button.addEventListener('click', () => {
                    addOperation(operation.op);
                    closePalette();
                });
                grid.append(button);
                shown += 1;
            }
            if (grid.childElementCount) section.append(grid);
            else section.remove();
        }
        hintElement.textContent = shown
            ? L('Insert after the selected operation.')
            : L('No operations match the search.');
    }
    function addOperation(op) {
        const definition = opDef(op);
        if (!definition) return;
        const action = { op };
        for (const field of definition.fields) {
            if (field.default !== undefined) action[field.key] = clone(field.default);
            else if (field.kind === 'vertices')
                action[field.key] = [
                    [0, 0, 0],
                    [50, 0, 0],
                ];
        }
        const targetLayer = (state.currentLayer || '').trim();
        if (!isSceneMode() && targetLayer && targetLayer !== '0' && definition.fields.some((field) => field.key === 'layer')) action.layer = targetLayer;
        const useSelection = canAppendUsingSelection() && state.picked.size && definition.fields.some(({ key }) => key === 'select');
        if (useSelection && (!['hatch_edit', 'table_edit', 'requirements_edit', 'text_edit'].includes(op) || state.picked.size === 1)) {
            action.select = { handles: [...state.picked] };
        }
        const at = isCadMode() || state.selected < 0 ? state.actions.length : state.selected + 1;
        if (isCadMode()) setTool('select');
        state.tab = 'params';
        commit(() => state.actions.splice(at, 0, action), at);
        const field = isCadMode() && initialCadField(action);
        if (field) beginCadPicking(action, field);
        status(L('Operation added.'));
    }
    function uniqueName() {
        const names = new Set(state.objects.map((item) => item?.name));
        let index = 1;
        while (names.has(`Body ${index}`)) index += 1;
        return `Body ${index}`;
    }
    function addSceneItem(id) {
        const at = state.objects.length;
        let object;
        if (id === 'source') object = { name: uniqueName(), source: '' };
        else if (id === 'boolean') {
            if (state.objects.length < 2) {
                status(L('Add at least two bodies before creating a boolean body.'), 'error');
                return;
            }
            object = {
                name: uniqueName(),
                boolean: 'union',
                base: state.objects[0]?.name ?? '',
                tool: state.objects[1]?.name ?? '',
            };
        } else {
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
        if (state.selected < 0 || target < 0 || target >= list.length) return;
        commit(() => {
            const [item] = list.splice(state.selected, 1);
            list.splice(target, 0, item);
        }, target);
    }
    function duplicateItem() {
        if (isProfileMode()) return;
        const list = currentList();
        const item = list[state.selected];
        if (!item) return;
        const copy = clone(item);
        if (isBodyList()) copy.name = uniqueName();
        commit(() => list.splice(state.selected + 1, 0, copy), state.selected + 1);
    }
    function deleteItem() {
        if (isProfileMode() || state.selected < 0) return;
        const list = currentList();
        commit(() => list.splice(state.selected, 1), Math.min(state.selected, list.length - 2));
    }

    function deleteSelection() {
        if (isCadMode() && state.picked.size) {
            if (!canAppendUsingSelection()) {
                status(L('Select objects in the MiniCAD result before editing the drawing.'), 'error');
                return;
            }
            const action = { op: 'delete', select: { handles: [...state.picked] } };
            const at = state.actions.length;
            state.tab = 'params';
            commit(() => state.actions.push(action), at);
            return;
        }
        if (!isCadMode()) deleteItem();
    }

    function editAnnotation() {
        const picked = pickedCadEntities();
        if (picked.length !== 1 || !canAppendUsingSelection() || state.annotationRequest) return;
        const { handle } = picked[0];
        const id = ++state.nativePreviewId;
        state.annotationRequest = { id, snapshot: documentSnapshot(), handle };
        updateButtons();
        post({ type: 'annotation', id, handle, document: documentValue() });
    }

    /* --------------------------------------------------------------- output */
    function validateProfileLocal() {
        const profile = state.profile ?? {};
        const errors = [];
        const handles = Array.isArray(profile.handles) ? profile.handles : [];
        if (!handles.length) errors.push(L('Select at least one profile.'));
        else if (!handles.every((handle) => typeof handle === 'string' && /^[0-9A-F]+$/i.test(handle))) {
            errors.push(L('Profile handles must be hexadecimal entity handles.'));
        }
        if (state.mode === 'extrude') {
            if (!(Number(profile.thickness) > 0)) errors.push(L('Enter a positive extrusion depth.'));
        } else {
            if (profile.axis !== 'X' && profile.axis !== 'Y') errors.push(L('The revolution axis must be X or Y.'));
            if (!(Number(profile.angle) > 0 && Number(profile.angle) <= 360)) {
                errors.push(L('Enter a revolution angle greater than 0 and at most 360 degrees.'));
            }
        }
        return errors;
    }
    function apply() {
        if (state.loading || state.applyRequest) return;
        flushEdit();
        const errors = isProfileMode() ? validateProfileLocal() : [];
        if (errors.length) {
            status(errors.join('\n'), 'error');
            return;
        }
        const id = ++state.nativePreviewId;
        state.applyRequest = { id, snapshot: documentSnapshot(), base: state.recipeBase };
        updateButtons();
        status(L('Applying…'));
        post({ type: 'apply', id, document: documentValue(), base: state.recipeBase });
    }
    function save() {
        if (isProfileMode()) return;
        flushEdit();
        post({ type: 'save', document: documentValue(), base: state.recipeBase });
    }
    function openRecipe() {
        if (isProfileMode()) return;
        if (state.dirty) {
            confirmDialog(L('Discard unsaved changes?'), () => post({ type: 'open' }));
            return;
        }
        post({ type: 'open' });
    }

    /* --------------------------------------------------------------- events */
    for (const button of document.querySelectorAll('[data-tool]'))
        button.addEventListener('click', () => setTool(button.dataset.tool));
    for (const button of document.querySelectorAll('[data-tab]'))
        button.addEventListener('click', () => setTab(button.dataset.tab));
    $('undo').addEventListener('click', undo);
    $('redo').addEventListener('click', redo);
    $('delete').addEventListener('click', deleteSelection);
    $('fillet-tool').addEventListener('click', () => addOperation('fillet'));
    $('chamfer-tool').addEventListener('click', () => addOperation('chamfer'));
    $('cad-pick-done').addEventListener('click', finishCadPicking);
    $('cad-pick-cancel').addEventListener('click', () => setTool('select'));
    $('cad-fix-step').addEventListener('click', () => {
        if (state.cadFrame?.key === state.cadDesired?.key && state.cadFrame?.error) select(state.cadFrame.completed);
    });
    $('corner-add').addEventListener('click', addCornerOperation);
    $('corner-close').addEventListener('click', () => {
        clearCornerTool();
        status('');
        draw();
    });
    $('corner-cancel').addEventListener('click', () => {
        clearCornerTool();
        status('');
        draw();
    });
    $('corner-size').addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            addCornerOperation();
        }
    });
    $('zoom-in').addEventListener('click', () => zoom(1.2));
    $('zoom-out').addEventListener('click', () => zoom(1 / 1.2));
    $('zoom-fit').addEventListener('click', () => {
        state.cadAutoFit = true;
        if (isSceneMode()) fit3d();
        else fit();
    });
    $('add-item').addEventListener('click', () => openPalette());
    $('palette-close').addEventListener('click', closePalette);
    $('palette-cancel').addEventListener('click', closePalette);
    $('palette').addEventListener('click', (event) => {
        if (event.target === $('palette')) closePalette();
    });
    $('palette-search').addEventListener('input', renderPalette);
    $('duplicate-item').addEventListener('click', duplicateItem);
    $('move-up').addEventListener('click', () => moveItem(-1));
    $('move-down').addEventListener('click', () => moveItem(1));
    $('delete-item').addEventListener('click', deleteItem);
    $('copy-json').addEventListener('click', async () => {
        const text = $('json').value;
        try {
            if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
            await navigator.clipboard.writeText(text);
            status(L('Recipe JSON copied.'), 'ok');
        } catch {
            try {
                $('json').focus();
                $('json').select();
                document.execCommand('copy');
                status(L('Recipe JSON copied.'), 'ok');
            } catch {
                status(L('Copy failed.'), 'error');
            }
        }
    });
    $('open-recipe').addEventListener('click', openRecipe);
    $('apply').addEventListener('click', apply);
    $('edit-annotation').addEventListener('click', editAnnotation);
    $('dimensions').addEventListener('click', () => {
        flushEdit();
        post({ type: 'dimensions', document: documentValue() });
    });
    $('scene-list').addEventListener('change', (event) => {
        flushEdit();
        state.sceneList = event.target.value;
        state.selected = -1;
        renderAll();
    });
    $('save').addEventListener('click', save);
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
    $('snap').addEventListener('click', () => {
        state.snap = !state.snap;
        $('snap').setAttribute('aria-pressed', String(state.snap));
        $('snap').classList.toggle('active', state.snap);
        persistDraft();
        draw();
    });
    $('closed').addEventListener('click', () => {
        const next = $('closed').getAttribute('aria-pressed') !== 'true';
        $('closed').setAttribute('aria-pressed', String(next));
        $('closed').classList.toggle('active', next);
    });
    $('grid-size').addEventListener('change', () => {
        state.gridSize = Number($('grid-size').value) || 0;
        persistDraft();
        draw();
    });
    $('layer-search').addEventListener('input', renderLayerList);
    canvas.addEventListener('pointerdown', (event) => {
        pointerDown.active = true;
        pointerDown.x = event.clientX;
        pointerDown.y = event.clientY;
        pointerDown.button = event.button;
        pointerDown.moved = false;
        pointerDown.id = event.pointerId;
        if (event.button === 1 || event.button === 2) event.preventDefault();
        try {
            canvas.setPointerCapture(event.pointerId);
        } catch {
            // Pointer capture is best effort.
        }
    });
    canvas.addEventListener('pointermove', (event) => {
        if (pointerDown.active && (pointerDown.button === 1 || pointerDown.button === 2)) {
            state.cadAutoFit = false;
            state.pan.x -= (event.clientX - pointerDown.x) / state.scale;
            state.pan.y -= (event.clientY - pointerDown.y) / state.scale;
            pointerDown.x = event.clientX;
            pointerDown.y = event.clientY;
            pointerDown.moved = true;
            draw();
            return;
        }
        if (pointerDown.active && Math.hypot(event.clientX - pointerDown.x, event.clientY - pointerDown.y) > 4)
            pointerDown.moved = true;
        state.pointer = snap(toWorld(event.clientX, event.clientY), event);
        $('coords').textContent = `${state.pointer.x.toFixed(2)}, ${state.pointer.y.toFixed(2)}`;
        if (state.pickMode && state.pendingPicks.length < 2) {
            const world = toWorld(event.clientX, event.clientY);
            if (state.pickKind === 'auto') {
                const native = hitEntityEdge(world, true);
                const generated = hitActionEdge(world);
                const distance = (edge) => edge ? Math.hypot(world.x - edge.point[0], world.y - edge.point[1]) : Infinity;
                state.hoverEdge = distance(generated) < distance(native)
                    ? generated
                    : native ? { handle: native.entity.handle, segmentIndex: native.segmentIndex, point: native.point } : null;
            } else if (state.pickKind === 'actions') {
                const edge = hitActionEdge(world);
                state.hoverEdge = edge ? { action: edge.action, segment: edge.segment, point: edge.point } : null;
            } else {
                const edge = hitEntityEdge(world, true);
                state.hoverEdge = edge
                    ? { handle: edge.entity.handle, segmentIndex: edge.segmentIndex, point: edge.point }
                    : null;
            }
        } else if (state.hoverEdge) {
            state.hoverEdge = null;
        }
        draw();
    });
    canvas.addEventListener('pointerup', (event) => {
        const active = pointerDown.active;
        const moved = pointerDown.moved;
        const button = pointerDown.button;
        pointerDown.active = false;
        pointerDown.id = -1;
        if (active && button !== 1 && button !== 2 && !moved) click(event);
    });
    canvas.addEventListener('pointercancel', () => {
        pointerDown.active = false;
        pointerDown.id = -1;
    });
    canvas.addEventListener('lostpointercapture', () => {
        pointerDown.active = false;
        pointerDown.id = -1;
    });
    canvas.addEventListener('pointerleave', () => {
        state.pointer = null;
        state.hoverEdge = null;
        draw();
    });
    canvas.addEventListener('dblclick', (event) => {
        event.preventDefault();
        finishDraft();
    });
    canvas.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault();
            state.cadAutoFit = false;
            const before = toWorld(event.clientX, event.clientY);
            state.scale = Math.max(1e-4, Math.min(200, state.scale * (event.deltaY < 0 ? 1.12 : 1 / 1.12)));
            const after = toWorld(event.clientX, event.clientY);
            state.pan.x += before.x - after.x;
            state.pan.y += before.y - after.y;
            state.pointer = toWorld(event.clientX, event.clientY);
            draw();
        },
        { passive: false },
    );
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());

    function updateCornerPanel() {
        const panel = $('corner');
        if (!state.pickMode) {
            panel.hidden = true;
            return;
        }
        panel.hidden = false;
        const count = state.pendingPicks.length;
        if (count >= 2) state.hoverEdge = null;
        $('corner-title').textContent = state.pickMode === 'fillet' ? L('Fillet') : L('Chamfer');
        $('corner-size-label').textContent = state.pickMode === 'fillet' ? L('Fillet radius') : L('Chamfer distance');
        $('corner-state').textContent =
            count === 0
                ? L('Pick 1/2: click the first edge')
                : count === 1
                  ? L('Pick 2/2: click the second edge')
                  : L('Ready. Set the size and add the operation.');
        $('corner-add').disabled = count !== 2;
    }
    function roundOneCorner(vertices, closed, index, mode, size) {
        const count = vertices.length;
        if (!closed && (index <= 0 || index >= count - 1)) {
            return { error: L('Only interior corners of an open polyline can be rounded.') };
        }
        const previous = vertices[(index - 1 + count) % count];
        const vertex = vertices[index];
        const next = vertices[(index + 1) % count];
        if ((Number(previous[2]) || 0) !== 0 || (Number(vertex[2]) || 0) !== 0) {
            return { error: L('Only corners between straight edges can be rounded locally.') };
        }
        const inLength = Math.hypot(vertex[0] - previous[0], vertex[1] - previous[1]);
        const outLength = Math.hypot(next[0] - vertex[0], next[1] - vertex[1]);
        if (inLength < 1e-9 || outLength < 1e-9) {
            return { error: L('Only corners between straight edges can be rounded locally.') };
        }
        const inDirection = [(vertex[0] - previous[0]) / inLength, (vertex[1] - previous[1]) / inLength];
        const outDirection = [(next[0] - vertex[0]) / outLength, (next[1] - vertex[1]) / outLength];
        const dot = Math.max(-1, Math.min(1, inDirection[0] * outDirection[0] + inDirection[1] * outDirection[1]));
        const angle = Math.acos(dot);
        if (angle < 1e-3 || Math.PI - angle < 1e-3) {
            return { error: L('Only corners between straight edges can be rounded locally.') };
        }
        const tangent = mode === 'fillet' ? size * Math.tan(angle / 2) : size;
        if (!Number.isFinite(tangent) || tangent <= 0 || tangent >= inLength || tangent >= outLength) {
            return { error: L('Corner size is too large for this step.') };
        }
        const cross = inDirection[0] * outDirection[1] - inDirection[1] * outDirection[0];
        const start = [vertex[0] - inDirection[0] * tangent, vertex[1] - inDirection[1] * tangent];
        const end = [vertex[0] + outDirection[0] * tangent, vertex[1] + outDirection[1] * tangent];
        const bulge = mode === 'fillet' ? Math.sign(cross) * Math.tan(angle / 4) : 0;
        const result = [];
        for (let position = 0; position < count; position += 1) {
            if (position !== index) {
                result.push(vertices[position]);
                continue;
            }
            result.push([start[0], start[1], bulge]);
            result.push([end[0], end[1], Number(vertex[2]) || 0]);
        }
        return { vertices: result };
    }
    function roundActionCorner(mode, size) {
        const picks = state.pendingPicks;
        if (picks.length !== 2) return false;
        if (picks[0].action !== picks[1].action) {
            status(L('Pick two adjacent edges of the same step.'), 'error');
            return false;
        }
        const index = picks[0].action;
        const action = state.actions[index];
        if (!action || typeof action !== 'object') {
            status(L('The selected step is no longer available.'), 'error');
            return false;
        }
        let vertices;
        let closed;
        if (action.op === 'rectangle') {
            if (!isPoint(action.start) || !isPoint(action.end)) {
                status(L('The selected step has no editable corners.'), 'error');
                return false;
            }
            const [a, b] = [action.start, action.end];
            vertices = [
                [a[0], a[1], 0],
                [b[0], a[1], 0],
                [b[0], b[1], 0],
                [a[0], b[1], 0],
            ];
            closed = true;
        } else if (action.op === 'lwpolyline') {
            vertices = (Array.isArray(action.vertices) ? action.vertices : [])
                .filter((vertex) => Array.isArray(vertex) && vertex.length >= 2)
                .map((vertex) => [Number(vertex[0]), Number(vertex[1]), Number(vertex[2]) || 0]);
            closed = action.closed === true;
        } else {
            status(L('The selected step has no editable corners.'), 'error');
            return false;
        }
        const count = vertices.length;
        const first = picks[0].segment;
        const second = picks[1].segment;
        if (!Number.isInteger(first) || !Number.isInteger(second)) {
            status(L('Pick two adjacent edges of the same step.'), 'error');
            return false;
        }
        const segmentCount = closed ? count : count - 1;
        if (first < 0 || second < 0 || first >= segmentCount || second >= segmentCount) {
            status(L('Pick two adjacent edges of the same step.'), 'error');
            return false;
        }
        let corner;
        if (closed) {
            if ((first + 1) % count === second) corner = (first + 1) % count;
            else if ((second + 1) % count === first) corner = (second + 1) % count;
        } else if (second === first + 1) corner = second;
        else if (first === second + 1) corner = first;
        if (corner === undefined) {
            status(L('Pick two adjacent edges of the same step.'), 'error');
            return false;
        }
        const result = roundOneCorner(vertices, closed, corner, mode, size);
        if (result.error) {
            status(result.error, 'error');
            return false;
        }
        const next = {
            op: 'lwpolyline',
            vertices: result.vertices,
            closed,
            ...(typeof action.layer === 'string' ? { layer: action.layer } : {}),
        };
        commit(() => {
            state.actions[index] = next;
        }, index);
        status(L('Corner operation applied.'));
        return true;
    }
    function reverseSegment(segment) {
        if (segment.kind === 'line') return { ...segment, start: segment.end, end: segment.start };
        return {
            ...segment,
            start: segment.end,
            end: segment.start,
            startAngle: segment.endAngle,
            endAngle: segment.startAngle,
            counterClockwise: !segment.counterClockwise,
        };
    }
    function arcBulge(segment) {
        const sweep = segment.counterClockwise
            ? (((segment.endAngle - segment.startAngle) % 360) + 360) % 360
            : -((((segment.startAngle - segment.endAngle) % 360) + 360) % 360);
        return Math.abs(sweep) < 1e-9 ? 0 : Math.tan((sweep * Math.PI) / 720);
    }
    function samePoint(a, b) {
        return Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6;
    }
    function blockChain(entities) {
        const items = [];
        for (const entity of entities) for (const segment of entity.segments ?? []) items.push(segment);
        if (!items.length) return undefined;
        const chain = [items[0]];
        const used = new Set([0]);
        while (used.size < items.length) {
            const end = chain[chain.length - 1].end;
            let found = -1;
            let reverse = false;
            for (let index = 0; index < items.length; index += 1) {
                if (used.has(index)) continue;
                const atStart = samePoint(items[index].start, end);
                const atEnd = samePoint(items[index].end, end);
                if (!atStart && !atEnd) continue;
                if (found >= 0 || (atStart && atEnd)) return undefined;
                found = index;
                reverse = atEnd;
            }
            if (found < 0) return undefined;
            used.add(found);
            chain.push(reverse ? reverseSegment(items[found]) : items[found]);
        }
        return samePoint(chain[chain.length - 1].end, chain[0].start) ? chain : undefined;
    }
    function blockVertices(chain) {
        if (chain.some((segment) => segment.kind === 'ellipse' ||
            (segment.kind === 'arc' && Math.abs(ellipseSweep(segment)) >= 360 - 1e-6))) return undefined;
        return chain.map((segment) => [
            segment.start[0],
            segment.start[1],
            segment.kind === 'arc' ? arcBulge(segment) : 0,
        ]);
    }
    function nearestChainSegment(chain, point) {
        let best = 0;
        let distance = Infinity;
        chain.forEach((segment, index) => {
            const near = nearestOnSegment(point, segment);
            const current = Math.hypot(near[0] - point.x, near[1] - point.y);
            if (current < distance) {
                distance = current;
                best = index;
            }
        });
        return best;
    }
    function flattenBlockCorner(handle, picks, mode, size) {
        const entities = entitiesByHandle(handle).filter((entity) => entity.exploded);
        if (!entities.length) return false;
        const chain = blockChain(entities);
        if (!chain) {
            status(L('The block does not contain a single closed contour.'), 'error');
            return false;
        }
        const vertices = blockVertices(chain);
        if (!vertices) {
            status(L('The block contains curves that cannot be represented by a bulge polyline.'), 'error');
            return false;
        }
        const count = vertices.length;
        const first = nearestChainSegment(chain, { x: picks[0].point[0], y: picks[0].point[1] });
        const second = nearestChainSegment(chain, { x: picks[1].point[0], y: picks[1].point[1] });
        let corner;
        if ((first + 1) % count === second) corner = (first + 1) % count;
        else if ((second + 1) % count === first) corner = (second + 1) % count;
        if (corner === undefined) {
            status(L('Pick two adjacent edges of the same step.'), 'error');
            return false;
        }
        const result = roundOneCorner(vertices, true, corner, mode, size);
        if (result.error) {
            status(result.error, 'error');
            return false;
        }
        const deleteAction = { op: 'delete', select: { handles: [handle] } };
        const polylineAction = {
            op: 'lwpolyline',
            vertices: result.vertices,
            closed: true,
            ...(typeof entities[0].layer === 'string' ? { layer: entities[0].layer } : {}),
        };
        const selectIndex = state.actions.length + 1;
        commit(() => {
            state.actions.push(deleteAction, polylineAction);
        }, selectIndex);
        status(L('Corner operation applied.'));
        return true;
    }
    function addCornerOperation() {
        if (!state.pickMode) return;
        const size = Number($('corner-size').value);
        if (!Number.isFinite(size) || size <= 0) {
            status(L('Enter a positive size.'), 'error');
            $('corner-size').focus();
            return;
        }
        if (state.pickKind === 'actions') {
            if (state.pendingPicks.length === 2) {
                if (roundActionCorner(state.pickMode, size)) {
                    clearCornerTool();
                    draw();
                } else {
                    state.pendingPicks = [];
                    state.pickKind = 'auto';
                    state.hoverEdge = null;
                    updateCornerPanel();
                    draw();
                }
            }
            return;
        }
        if (state.pendingPicks.length !== 2) return;
        const mode = state.pickMode;
        const picks = state.pendingPicks.map((pick) => ({ ...pick, point: [...pick.point] }));
        const result = resultGeometry();
        if (result.incomplete !== undefined) return;
        const sameBlock =
            picks[0].handle === picks[1].handle && entitiesByHandle(picks[0].handle, result.entities).some((entity) => entity.exploded);
        if (sameBlock) {
            if (flattenBlockCorner(picks[0].handle, picks, mode, size)) {
                clearCornerTool();
                draw();
            }
            return;
        }
        const action = mode === 'fillet' ? { op: 'fillet', radius: size, picks } : { op: 'chamfer', distance: size, picks };
        if (!cornerGeometry(action, result.entities)) {
            status(L('Corner size is too large for this step.'), 'error');
            return;
        }
        clearCornerTool();
        addAction(action);
        status(L('Operation added.'));
        draw();
    }
    function clearCornerTool() {
        state.pickMode = null;
        state.pickKind = null;
        state.pendingPicks = [];
        state.hoverEdge = null;
        const panel = $('corner');
        if (panel) panel.hidden = true;
        $('fillet-tool').classList.remove('active');
        $('chamfer-tool').classList.remove('active');
    }
    function startCornerTool(mode) {
        const result = resultGeometry();
        if (state.cadLoading || state.cadError || state.nativePreview || result.incomplete !== undefined) {
            status(L('Canvas picking is unavailable in this preview.'), 'error');
            return;
        }
        const visibleBase = result.entities.some((entity) => isNativeHandle(entity.handle) && !entity.locked && entity.localEditable !== false && entity.segments.some((segment) => segment.kind === 'line') && isLayerVisible(entity.layer));
        const drawableActions = result.entities.some((entity) =>
            entity.actionIndex !== undefined && !entity.modified && isLayerVisible(entity.layer) &&
            ['rectangle', 'lwpolyline'].includes(state.actions[entity.actionIndex]?.op));
        if (!visibleBase && !drawableActions) {
            status(L('Draw a rectangle or polyline, or open Edit Drawing Geometry.'));
            return;
        }
        setTool('select');
        state.pickKind = visibleBase && drawableActions ? 'auto' : visibleBase ? 'drawing' : 'actions';
        state.pickMode = mode;
        $('fillet-tool').classList.toggle('active', mode === 'fillet');
        $('chamfer-tool').classList.toggle('active', mode === 'chamfer');
        $('corner-size').value = '1';
        updateCornerPanel();
        status(L('Pick 1/2: click the first edge'));
        draw();
    }
    function setTool(tool) {
        stopCadPicking();
        state.tool = tool;
        state.draft = null;
        clearCornerTool();
        for (const button of document.querySelectorAll('[data-tool]'))
            button.classList.toggle('active', button.dataset.tool === tool);
        const hints = {
            select:
                state.mode === 'edit'
                    ? L('Select an edge, or use Fillet/Chamfer and pick two edges.')
                    : L('Select: click an entity; picked handles can be used by selection fields.'),
            line: L('Line: click start and end.'),
            polyline: L('Polyline: click vertices, Enter or double-click to finish.'),
            rectangle: L('Rectangle: click two opposite corners.'),
            circle: L('Circle: click the centre, then a point on the radius.'),
            arc: L('Arc: click the centre, start and end.'),
        };
        $('stage-hint').textContent = hints[tool] ?? '';
        syncCadStage();
        updateCadPickControls();
        draw();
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
        const search = $('palette-search');
        if (search) search.placeholder = L('Search');
        const layerSearch = $('layer-search');
        if (layerSearch) layerSearch.placeholder = L('Search');
    }

    function restoreDraft() {
        let saved;
        try {
            saved = vscode.getState();
        } catch {
            saved = undefined;
        }
        if (!saved || saved.version !== 1 || saved.mode !== state.mode || saved.source !== state.source) return false;
        const document = saved.document;
        if (!document || typeof document !== 'object') return false;
        if (isProfileMode()) {
            if (typeof document.operation !== 'string' || !Array.isArray(document.handles) || !document.handles.length)
                return false;
            state.profile = document;
        } else {
            if (document.version !== 1 || !Array.isArray(isSceneMode() ? document.objects : document.actions)) return false;
            setDocument(document);
            if (typeof saved.recipeBase === 'string') state.recipeBase = saved.recipeBase;
        }
        if (typeof saved.snap === 'boolean') state.snap = saved.snap;
        if (Number.isFinite(saved.gridSize)) state.gridSize = saved.gridSize;
        if (Array.isArray(saved.hiddenLayers)) {
            state.hiddenLayers = new Set(saved.hiddenLayers.filter((name) => typeof name === 'string'));
        }
        if (Array.isArray(saved.shownLayers)) {
            state.shownLayers = new Set(saved.shownLayers.filter((name) => typeof name === 'string'));
        }
        if (typeof saved.currentLayer === 'string') state.currentLayer = saved.currentLayer;
        state.savedSnapshot = typeof saved.savedSnapshot === 'string' ? saved.savedSnapshot : null;
        return true;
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

    const loadingTimer = setTimeout(() => {
        if (!state.loading) return;
        $('loading').hidden = true;
        status(L('The editor did not receive the drawing in time.'), 'error');
    }, 15000);

    window.addEventListener('message', ({ data }) => {
        if (!data || typeof data.type !== 'string') return;
        if (data.type === 'init') {
            clearTimeout(loadingTimer);
            state.loading = false;
            $('loading').hidden = true;
            state.mode = data.mode;
            state.locale = data.locale || 'en';
            document.documentElement.lang = state.locale;
            state.labels = data.labels && typeof data.labels === 'object' ? data.labels : {};
            state.operations = Array.isArray(data.catalog?.operations) ? data.catalog.operations : [];
            state.primitives = data.catalog?.primitives ?? [];
            state.sceneActions = data.catalog?.sceneActions ?? [];
            state.contourFields = data.catalog?.contourFields ?? [];
            state.topologySelectors = data.catalog?.topologySelectors ?? {};
            state.transform = data.catalog?.transform;
            state.recipeBase = data.recipeBase ?? '';
            $('dimensions').hidden = !data.dimensions || state.mode !== 'edit';
            document.title = data.title || L('Recipe editor');
            state.profile = data.profile && typeof data.profile === 'object' ? data.profile : null;
            state.source = typeof data.source === 'string' ? data.source : '';
            const base = data.base && typeof data.base === 'object' ? data.base : {};
            state.base = {
                entities: Array.isArray(base.entities) ? base.entities : [],
                bounds: base.bounds,
                layers: Array.isArray(base.layers) ? base.layers : [],
                profiles: Array.isArray(base.profiles) ? base.profiles : [],
                warnings: Array.isArray(base.warnings) ? base.warnings : [],
            };
            state.baseBytes = typeof base.bytes === 'string' ? base.bytes : '';
            state.cadUri = typeof data.cad === 'string' ? data.cad : '';
            state.drawingAdapter = typeof data.drawingAdapter === 'string' ? data.drawingAdapter : '';
            if (state.source && !isSceneMode() && !state.baseBytes) state.cadError = state.base.warnings.join('; ') || L('The source drawing could not be read for the canvas.');
            state.threeUri = typeof data.three === 'string' ? data.three : '';
            state.cubeUri = typeof data.cube === 'string' ? data.cube : '';
            applyLabels();
            document.body.dataset.viewCube = L('View cube');
            state.savedSnapshot = documentSnapshot();
            const restored = restoreDraft();
            state.restoredLayers = restored;
            $('grid-size').value = String(state.gridSize);
            $('snap').setAttribute('aria-pressed', String(state.snap));
            $('snap').classList.toggle('active', state.snap);
            state.selected = -1;
            state.tab = 'list';
            state.history.length = 0;
            state.future.length = 0;
            if (isSceneMode()) {
                state.tool = 'select';
                $('stage-hint').textContent = '';
            } else {
                setTool('select');
            }
            renderAll();
            refreshDirty();
            if (isSceneMode()) void setup3d();
            else if (!state.baseBytes) fit();
            const warnings = [...new Set(state.base.warnings ?? [])];
            if (restored) {
                status(
                    [L('Restored unsaved changes.'), ...(warnings.length ? [warnings.join('; ')] : [])].join(' '),
                    warnings.length ? 'error' : 'ok',
                );
            } else if (warnings.length) status(warnings.join('; '), 'error');
            else if (state.source && !state.baseBytes) {
                const count = state.base.entities?.length ?? 0;
                status(
                    count
                        ? `${L('Source')}: ${count} ${L('entities')} · ${state.actions.length} ${L('actions')}`
                        : L('The source drawing has no drawable entities for the canvas.'),
                    count ? 'ok' : 'error',
                );
            }
            return;
        }
        if (data.type === 'profiles') {
            state.profileReport = Array.isArray(data.profiles) ? data.profiles : [];
            applyProfileReport();
            renderAll();
            return;
        }
        if (data.type === 'cad-stage') {
            receiveCadStage(data);
            return;
        }
        if (data.type === 'native-preview' && isSceneMode()) {
            const request = state.nativePreviewRequest;
            if (!request || request.id !== data.id) return;
            state.nativePreviewRequest = null;
            updateButtons();
            if (request.snapshot !== documentSnapshot() || request.base !== state.recipeBase) {
                status(L('The recipe changed; the preview was discarded.'));
                return;
            }
            if (data.error) {
                status(String(data.error), 'error');
                return;
            }
            clearCornerTool();
            clearGeometrySelection();
            state.draft = null;
            state.nativePreview = { meshes: data.meshes ?? [], report: data.report };
            renderAll();
            sync3d(true);
            status(data.meshes?.length ? L('Native MiniCAD result') : L('No visible bodies in the MiniCAD result.'));
            return;
        }
        if (data.type === 'topology') {
            const request = state.topologyRequest;
            if (!request || request.id !== data.id) return;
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
            return;
        }
        if (data.type === 'annotation') {
            const request = state.annotationRequest;
            if (!request || request.id !== data.id) return;
            state.annotationRequest = null;
            updateButtons();
            if (request.snapshot !== documentSnapshot() || !state.picked.has(request.handle)) return;
            if (data.error) {
                status(String(data.error), 'error');
                return;
            }
            const at = state.actions.length;
            state.tab = 'params';
            const action = { op: data.op, select: { handles: [request.handle] } };
            if (data.op === 'text_edit') action.text = data.fields.text;
            commit(() => state.actions.push(action), at);
            state.annotationFields = { action, fields: data.fields, multiline: data.multiline };
            renderForm();
            status('');
            return;
        }
        if (data.type === 'loaded') {
            if (isProfileMode() || (data.kind !== 'cad' && data.kind !== 'scene')) {
                status(L('This recipe does not match the editor mode.'), 'error');
                return;
            }
            const mismatch =
                (data.kind === 'cad' && !(state.mode === 'create' || state.mode === 'edit')) ||
                (data.kind === 'scene' && !isSceneMode());
            if (mismatch) {
                status(L('This recipe does not match the editor mode.'), 'error');
                return;
            }
            flushEdit();
            setDocument(data.document);
            state.recipeBase = data.base ?? state.recipeBase;
            state.selected = -1;
            clearGeometrySelection();
            state.history.length = 0;
            state.future.length = 0;
            state.savedSnapshot = documentSnapshot();
            state.tab = 'list';
            renderAll();
            refreshDirty();
            if (isSceneMode()) sync3d(true);
            else fit();
            persistDraft();
            const errors = Array.isArray(data.errors) ? data.errors : [];
            status(errors.length ? errors.join('\n') : L('Recipe loaded.'), errors.length ? 'error' : 'ok');
            return;
        }
        if (data.type === 'invalid' || data.type === 'error') {
            status(String(data.message ?? ''), 'error');
            return;
        }
        if (data.type === 'apply-checked') {
            const request = state.applyRequest;
            if (!request || request.id !== data.id) return;
            state.applyRequest = null;
            updateButtons();
            if (request.snapshot !== documentSnapshot() || request.base !== state.recipeBase) {
                status(L('The recipe changed during validation. Apply again.'));
            } else if (data.error) {
                status(String(data.error), 'error');
            } else {
                post({ type: 'confirm-apply', id: data.id });
            }
            return;
        }
        if (data.type === 'fastener-catalog') {
            state.fasteners = data.standards ?? null;
            state.fastenerError = data.error ?? '';
            if (!isSceneMode() && currentList()[state.selected]?.op === 'fastener') renderForm();
            return;
        }
        if (data.type === 'saved') {
            state.savedSnapshot = data.snapshot;
            refreshDirty();
            updateButtons();
            persistDraft();
            status(template('Saved JSON to {0}', data.path), 'ok');
        }
    });

    window.addEventListener('keydown', (event) => {
        const target = event.target;
        const typing =
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable);
        if (event.key === 'Escape') {
            if (!$('confirm').hidden) {
                closeConfirm(false);
                return;
            }
            if (!$('palette').hidden) {
                closePalette();
                return;
            }
            if (state.cadPicker) {
                setTool('select');
                return;
            }
            if (state.pickMode) {
                clearCornerTool();
                status('');
                draw();
                return;
            }
            if (state.draft) {
                state.draft = null;
                draw();
                return;
            }
            if (state.tool !== 'select') setTool('select');
            else {
                state.selected = -1;
                clearGeometrySelection();
                renderAll();
            }
            return;
        }
        if (!$('palette').hidden && event.key === 'Tab') {
            trapFocus($('palette').querySelector('.modal-card'), event);
            return;
        }
        if (!$('confirm').hidden && event.key === 'Tab') {
            trapFocus($('confirm').querySelector('.modal-card'), event);
            return;
        }
        if (typing) return;
        const interactive = target instanceof Element && target.closest('button, a, [role="button"]');
        if (event.key === 'Enter') {
            if (interactive) return;
            event.preventDefault();
            if (state.cadPicker) finishCadPicking();
            else finishDraft();
            return;
        }
        if (event.key === 'Delete' || event.key === 'Backspace') {
            if (state.selected >= 0 || (isCadMode() && state.picked.size)) {
                event.preventDefault();
                deleteSelection();
            }
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            event.shiftKey ? redo() : undo();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
            event.preventDefault();
            redo();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault();
            save();
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'o') {
            event.preventDefault();
            openRecipe();
        } else if (!event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'f') {
            event.preventDefault();
            isSceneMode() ? fit3d() : fit();
        } else if (
            target === canvas &&
            ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '-', '='].includes(event.key)
        ) {
            event.preventDefault();
            state.cadAutoFit = false;
            const step = 40 / state.scale;
            if (event.key === 'ArrowLeft') state.pan.x -= step;
            else if (event.key === 'ArrowRight') state.pan.x += step;
            else if (event.key === 'ArrowUp') state.pan.y += step;
            else if (event.key === 'ArrowDown') state.pan.y -= step;
            else if (event.key === '+' || event.key === '=') state.scale = Math.min(200, state.scale * 1.15);
            else state.scale = Math.max(1e-4, state.scale / 1.15);
            draw();
        }
    });

    new MutationObserver(() => {
        state.theme = null;
        draw();
    }).observe(document.body, { attributes: true, attributeFilter: ['class'] });

    window.addEventListener('resize', () => {
        state.theme = null;
        draw();
    });
    window.addEventListener('beforeunload', persistDraft);
    post({ type: 'ready' });
})();
