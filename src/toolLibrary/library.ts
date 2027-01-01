import '../preview/webview/ui/operation-diagnostics.js';
import { navigateRows, libraryShortcuts } from '../libraryUi/navigation';
// Tool library frontend. Uses VS Code webview styling; tool silhouettes are
// ported from the MiniCAD / Easy G-Code Plot preview geometry.
/* eslint-disable @typescript-eslint/no-explicit-any -- Native MiniCAD tool records are dynamic JSON. */
import { libraryButton, libraryHeader, librarySearch } from '../libraryUi/controls';
import { t } from '../libraryUi/localization';
import { drawCanvas } from './toolPreview';
import { newTool as createTool } from '../preview/webview/cam/tool-model.js';
import { toolSearch } from './toolSearch';

export type Kind = 'milling' | 'turning';
export type Tool = Record<string, any>;
type Entry = {
    key: string;
    kind: Kind;
    tool: Tool;
    fingerprint?: string;
};
type State = { tools: Entry[]; database?: string };
type Editing = {
    mode: 'new' | 'edit';
    kind: Kind;
    entry?: Entry;
    draft: Tool;
    dirty: string;
};
type LibraryVsCodeApi = { postMessage(message: unknown): void };

const vscode = acquireVsCodeApi() as unknown as LibraryVsCodeApi;
const root = document.getElementById('root')!;
const node = <Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    text?: string,
    cls?: string,
): HTMLElementTagNameMap[Tag] => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (cls) el.className = cls;
    return el;
};
const button = (text: string, fn: () => void, primary = false) => libraryButton(t(text), fn, primary);
const millTypes: Record<string, string> = {
    mill_flat: 'Flat Mill',
    mill_bull: 'Bull Mill',
    mill_ball: 'Ball Mill',
    taper_ball_mill: 'Taper Ball Mill',
    face_mill: 'Face Mill',
    slot_mill: 'Slot Mill',
    chamfer_mill: 'Chamfer Mill',
    drill: 'Drill',
    tap: 'Tap',
    thread_mill: 'Thread mill',
};
const insertTypes: Record<string, string> = {
    diamond_80: 'Diamond 80',
    diamond_35: 'Diamond 35',
    groove: 'Groove',
    thread: 'Thread',
    drill: 'Drill',
};
const apps: Record<string, string> = { od: 'Outside diameter', id: 'Inside diameter', face: 'Face' };
const orientations: Record<string, Record<string, number[]>> = {
    diamond_80: { od: [3, 4], id: [2, 1] },
    diamond_35: { od: [3, 4, 7, 8], id: [2, 1, 6, 7] },
    groove: { od: [3, 4], id: [2, 1], face: [3, 2] },
    thread: { od: [8], id: [6] },
    drill: { id: [2] },
};
const choices = (obj: Record<string, string>): [string, string][] => Object.entries(obj);
const numbered = (arr: number[]): [number, string][] => arr.map((v) => [v, String(v)]);
const fields: Record<string, string> = {
    number: 'Tool number',
    name: 'Name',
    type: 'Tool type',
    spindle_direction: 'Spindle direction',
    diameter: 'Diameter (mm)',
    z: 'Number of teeth',
    fz: 'Maximum feed per tooth (mm/tooth)',
    h: 'H offset',
    d: 'D offset',
    length: 'Total length (mm)',
    flute_length: 'Flute length (mm)',
    body_length: 'Body length (mm)',
    shank_diameter: 'Shank diameter (mm)',
    corner_radius: 'Corner radius (mm)',
    tip_diameter: 'Tip diameter (mm)',
    tool_angle: 'Tool angle (°)',
    tip_angle: 'Tip angle (°)',
    taper_angle: 'Taper angle (°)',
    thread_root_diameter: 'Thread root diameter (mm)',
    thread_angle: 'Thread angle (°)',
    thread_tip_width: 'Thread tip width (mm)',
    shape: 'Insert shape',
    application: 'Application',
    nose_radius: 'Nose radius (mm)',
    insert_length: 'Insert length (mm)',
    groove_width: 'Groove width (mm)',
    orientation: 'Tip orientation',
    drill_diameter: 'Drill diameter (mm)',
};

let state: State = { tools: [], database: '' };
let busy = true;
let searchText = '';
let match = toolSearch('');
const grouped = new Map<Kind, Entry[]>();
let kindFilter = '';
let previousEntry: Entry | undefined;
let editing: Editing | undefined;
const zoom: Record<Kind, number> = { milling: 1, turning: 1 };
const kinds: Kind[] = ['milling', 'turning'];

function leave(next: () => void) {
    if (busy) return;
    if (!editing?.dirty) return next();
    const discard = button('Discard', next);
    const cancel = button('Cancel', () => setStatus(t('Unsaved geometry')));
    setStatus(t('Discard changes?'));
    status.append(discard, cancel);
    cancel.focus();
}
function startNewTool() {
    if (busy) return;
    const kind = kindFilter === 'turning' || (!kindFilter && editing?.kind === 'turning') ? 'turning' : 'milling';
    previousEntry = editing?.entry ?? previousEntry;
    editing = {
        mode: 'new',
        kind,
        entry: undefined,
        draft: newTool(kind),
        dirty: 'geometry',
    };
    setStatus(t('Unsaved geometry'));
    renderAll();
    detailBody.querySelector('input')?.select();
}

// Header
const addButton = button('Add', () => leave(startNewTool), true);
const duplicateButton = button('Duplicate', () => {
    if (editing?.entry) send('copy', requestFor(editing.entry));
});
const removeButton = button('Remove', () => {
    if (!editing?.entry) return;
    if (location.protocol === 'http:' && !window.confirm(t('Remove') + ' ' + editing.entry.tool.name + '?')) return;
    send('delete', requestFor(editing.entry));
});
const header = libraryHeader(
    t('Tool Library'),
    t('MiniCAD · Milling and turning tools'),
    addButton,
    duplicateButton,
    removeButton,
);

// Left pane: search, filter and grouped tool list
const layout = node('div', undefined, 'library-layout');
const sidebar = node('aside', undefined, 'tool-sidebar');
const { search, searchBox, searchClear } = librarySearch(t('Search tools'), t('Clear search'));
const kindSelect = node('select');
kindSelect.setAttribute('aria-label', t('Type'));
for (const [key, label] of [
    ['', 'All tools'],
    ['milling', 'Milling'],
    ['turning', 'Turning'],
]) {
    const op = node('option', t(label));
    op.value = key;
    kindSelect.append(op);
}
const toolList = node('div', undefined, 'tool-list');
const syncRows = navigateRows(toolList, '.tool-row');
const searchHelp = node('div', 'T1   Ø10   FL>=20   Z4', 'tool-search-help');
searchHelp.id = 'tool-query';
search.setAttribute('aria-describedby', searchHelp.id);
sidebar.append(searchBox, kindSelect, searchHelp, toolList);

// Centre: actual tool geometry
const previewPane = node('section', undefined, 'preview-pane');
const previewTitle = node('h2', t('Tool geometry'), 'pane-title');
const previewViewport = node('div', undefined, 'preview-viewport');
const previewCanvas = node('canvas');
previewCanvas.setAttribute('aria-label', t('Tool preview'));
previewViewport.append(previewCanvas);
const previewFooter = node('div', undefined, 'preview-footer');
const legend = node('span', t('Red cross: trace point'), 'trace-legend');
const previewControls = node('div', undefined, 'preview-controls');
const zoomButton = (label: string, text: string, fn: () => void): HTMLButtonElement => {
    const el = node('button', t(text), 'zoom-button');
    el.type = 'button';
    el.title = t(label);
    el.setAttribute('aria-label', t(label));
    el.onclick = fn;
    return el;
};
previewControls.append(
    zoomButton('Zoom out', '−', () => setZoom(zoom[editing?.kind || 'milling'] - 0.25)),
    zoomButton('Fit preview', 'Fit', () => setZoom(1)),
    zoomButton('Zoom in', '+', () => setZoom(zoom[editing?.kind || 'milling'] + 0.25)),
);
previewFooter.append(legend, previewControls);
previewPane.append(previewTitle, previewViewport, previewFooter);

// Right pane: actual tool database fields
const detailPane = node('aside', undefined, 'detail-pane');
const detailHead = node('div', undefined, 'detail-head');
const detailTitle = node('h2', t('Select a tool'), 'detail-title');
detailHead.append(detailTitle);
const detailMeta = node('div', undefined, 'detail-meta');
const detailBody = node('div', undefined, 'detail-body');
const detailFooter = node('div', undefined, 'detail-footer');
const saveButton = button('Save tool', () => saveDraft(), true);
const discardButton = button('Discard', () => {
    const item = editing?.entry ?? previousEntry;
    selectEntry(item && visible(item) ? item : allEntries().find(visible));
});
detailFooter.append(saveButton, discardButton);
detailPane.append(detailHead, detailMeta, detailBody, detailFooter);
layout.append(sidebar, previewPane, detailPane);
const status = node('div', undefined, 'status');
status.setAttribute('role', 'status');
status.hidden = true;
root.replaceChildren(header, layout, status);

libraryShortcuts(search, () => {
    if (editing?.dirty) saveDraft();
});
function applyFilter() {
    if (!busy && !editing?.dirty && (!editing?.entry || !visible(editing.entry))) {
        selectEntry(allEntries().find(visible));
    } else {
        renderList();
        setBusyUi();
    }
    toolList.scrollTop = 0;
}
search.oninput = () => {
    searchText = search.value.trim();
    match = toolSearch(searchText);
    applyFilter();
};
kindSelect.onchange = () => {
    kindFilter = kindSelect.value;
    applyFilter();
};

function setStatus(text: string, error = false): void {
    status.hidden = !text;
    status.textContent = text;
    status.className = 'status' + (error ? ' error' : '');
}
function libraryEntries(kind: Kind): Entry[] {
    return grouped.get(kind) ?? [];
}
function indexEntries() {
    for (const kind of kinds)
        grouped.set(
            kind,
            state.tools
                .filter((entry) => entry.kind === kind)
                .sort(
                    (a, b) =>
                        a.tool.number - b.tool.number ||
                        String(a.key).localeCompare(String(b.key), undefined, { numeric: true }),
                ),
        );
}
function allEntries(): Entry[] {
    return kinds.flatMap((kind) => libraryEntries(kind));
}
function requestFor(entry: Entry): Record<string, unknown> {
    return {
        kind: entry.kind,
        key: entry.key,
        fingerprint: entry.fingerprint,
    };
}
function selectEntry(entry: Entry | undefined): void {
    if (busy) return;
    previousEntry = undefined;
    editing = entry
        ? {
              mode: 'edit',
              kind: entry.kind,
              entry,
              draft: structuredClone(entry.tool),
              dirty: '',
          }
        : undefined;
    setStatus('');
    renderAll();
    detailBody.scrollTop = 0;
}
function mark(area: string): void {
    if (!editing) return;
    editing.dirty = area;
    detailTitle.textContent = editing.draft.name || t('New tool');
    detailMeta.textContent = typeLabel(editing.kind, editing.draft) + ' · ' + geometryText(editing.kind, editing.draft);
    setBusyUi();
    setStatus(t('Unsaved geometry'));
    saveButton.hidden = false;
    discardButton.hidden = false;
}
function setBusyUi(): void {
    detailBody.inert = busy;
    sidebar.inert = busy;
    root.setAttribute('aria-busy', String(busy));
    addButton.disabled = busy;
    duplicateButton.disabled = busy || !editing?.entry || !!editing.dirty;
    removeButton.disabled = busy || !editing?.entry || !!editing.dirty;
    saveButton.disabled = busy || !editing;
    discardButton.disabled = busy;
}
function send(action: string, extra: Record<string, unknown> = {}): void {
    if (busy) return;
    busy = true;
    setStatus(t('Waiting for MiniCAD…'));
    setBusyUi();
    vscode.postMessage({ action, ...extra });
}

function formatNumber(value: unknown): string {
    const number = Number(value);
    if (!Number.isFinite(number)) return '0';
    return Number(number.toPrecision(6)).toString();
}
function typeLabel(kind: Kind, tool: Tool): string {
    const type = kind === 'milling' ? tool.type : tool.insert?.shape;
    return t((kind === 'milling' ? millTypes : insertTypes)[type] || type || '');
}
function geometryText(kind: Kind, tool: Tool): string {
    if (kind === 'milling') {
        const diameter = Number(tool.diameter) || 0;
        const radius = Number(tool.corner_radius) || 0;
        const flute = Number(tool.flute_length) || 0;
        const body = Number(tool.body_length) || 0;
        const length = Number.isFinite(Number(tool.length)) ? Number(tool.length) : flute + body;
        return `D${formatNumber(diameter)}  R${formatNumber(radius)}  FL${formatNumber(flute)}  BL${formatNumber(body)}  L${formatNumber(length)}`;
    }
    const insert = tool.insert || {};
    const shape = insert.shape;
    if (shape === 'drill' || shape === 'tap') {
        return `D${formatNumber(insert.drill_diameter)}  L${formatNumber(insert.insert_length)}`;
    }
    if (shape === 'groove') {
        return `W${formatNumber(insert.groove_width)}  R${formatNumber(insert.nose_radius)}`;
    }
    return `P${insert.orientation}  R${formatNumber(insert.nose_radius)}  L${formatNumber(insert.insert_length)}`;
}
function visible(entry: Entry) {
    return (!kindFilter || kindFilter === entry.kind) && matches(entry);
}
function matches(entry: Entry): boolean {
    const tool = entry.tool;
    const text = [
        entry.key,
        'T' + tool.number,
        tool.name,
        tool.type,
        tool.z ? 'Z' + tool.z : '',
        typeLabel(entry.kind, tool),
        geometryText(entry.kind, tool),
    ]
        .join(' ')
        .toLowerCase();
    return match(tool, text);
}
function renderList(): void {
    toolList.replaceChildren();
    let count = 0;
    for (const kind of kinds) {
        if (kindFilter && kindFilter !== kind) continue;
        const entries = libraryEntries(kind).filter(matches);
        if (!entries.length) continue;
        toolList.append(
            node('div', t(kind === 'milling' ? 'Milling' : 'Turning') + ' · ' + entries.length, 'list-group-title'),
        );
        for (const entry of entries) {
            count += 1;
            const selected = editing?.entry === entry;
            const row = node('button', undefined, 'tool-row' + (selected ? ' selected' : ''));
            row.setAttribute('aria-pressed', String(selected));
            const number = node('span', 'T' + entry.tool.number, 'tool-number');
            row.append(number);
            row.type = 'button';
            row.dataset.key = entry.key;
            row.dataset.kind = entry.kind;
            row.title = [entry.tool.name, typeLabel(kind, entry.tool), geometryText(kind, entry.tool)].join(' · ');
            const text = node('div', undefined, 'tool-row-text');
            text.append(
                node('div', entry.tool.name || entry.key, 'tool-row-name'),
                node('div', typeLabel(kind, entry.tool), 'tool-row-meta'),
            );
            text.append(
                node(
                    'div',
                    geometryText(kind, entry.tool) + (entry.tool.z ? '  Z' + entry.tool.z : ''),
                    'tool-row-size',
                ),
            );
            row.append(text);
            row.onclick = () => {
                if (selected) return;
                leave(() => {
                    selectEntry(entry);
                    toolList.querySelector<HTMLElement>('.selected')?.focus();
                });
            };
            toolList.append(row);
        }
    }
    syncRows();
    if (!count) {
        toolList.append(node('div', t(searchText ? 'No matching tools' : 'The tool library is empty'), 'empty'));
    }
}

function setZoom(value: number): void {
    const kind = editing?.kind || 'milling';
    zoom[kind] = Math.min(4, Math.max(0.25, value));
    drawPreview();
}
function drawPreview(): void {
    const kind = editing?.kind || 'milling';
    drawCanvas(previewCanvas, kind, editing?.draft, zoom[kind], true);
}
previewViewport.addEventListener(
    'wheel',
    (event) => {
        if (!editing) return;
        event.preventDefault();
        setZoom(zoom[editing.kind] * 1.25 ** (event.deltaY / -120));
    },
    { passive: false },
);

function newTool(kind: Kind): Tool {
    const used = new Set(libraryEntries(kind).map((entry) => entry.tool.number));
    let number = 1;
    while (used.has(number) && number < (kind === 'turning' ? 99 : 9999)) number++;
    const tool = createTool(kind === 'turning', number);
    tool.name = t('Tool') + ' ' + number;
    return tool;
}
function control(
    parent: HTMLElement,
    object: Record<string, any>,
    key: string,
    options: [string | number, string][] | null,
    area = 'geometry',
    numeric = false,
    onChange?: () => void,
    optional = false,
): HTMLInputElement | HTMLSelectElement {
    const id = 'tool-field-' + key;
    const label = node('label', t(fields[key] || key));
    label.htmlFor = id;
    let input: HTMLInputElement | HTMLSelectElement;
    if (options) {
        const select = node('select');
        select.id = id;
        select.dataset.area = area;
        for (const [v, name] of options) {
            const op = node('option', t(name));
            op.value = String(v);
            select.append(op);
        }
        input = select;
    } else {
        const field = node('input');
        field.id = id;
        field.dataset.area = area;
        if (numeric) {
            field.type = 'number';
            field.step = ['z', 'number'].includes(key) ? '1' : 'any';
            field.required = !optional;
            if (key === 'z' || key === 'number') field.min = '1';
            if (key === 'number') field.max = editing?.kind === 'turning' ? '99' : '9999';
            if (['body_length', 'corner_radius', 'nose_radius', 'tip_diameter', 'h', 'd'].includes(key))
                field.min = '0';
            if (
                [
                    'fz',
                    'diameter',
                    'shank_diameter',
                    'flute_length',
                    'insert_length',
                    'groove_width',
                    'drill_diameter',
                ].includes(key)
            )
                field.oninput = () =>
                    field.setCustomValidity(
                        field.value && field.valueAsNumber <= 0 ? t('Enter a positive value.') : '',
                    );
        }
        if (key === 'name') {
            field.required = true;
            field.oninput = () => field.setCustomValidity(field.value.trim() ? '' : t('Enter a name.'));
        }
        input = field;
    }
    input.value = object[key] === undefined || object[key] === null ? '' : String(object[key]);
    const update = () => {
        if (optional && input.value === '') delete object[key];
        else object[key] = numeric ? (input.value === '' ? undefined : Number(input.value)) : input.value;
        onChange?.();
        mark(area);
    };
    input.addEventListener(options ? 'change' : 'input', update);
    parent.append(label, input);
    return input;
}
function renderFields(container: HTMLElement): void {
    const current = editing;
    if (!current) return;
    const grid = node('div', undefined, 'fields');
    container.append(grid);
    const redraw = schedulePreview;
    const section = (title: string) => grid.append(node('h3', t(title), 'field-section'));
    control(grid, current.draft, 'name', null, 'geometry', false, redraw);
    control(grid, current.draft, 'number', null, 'geometry', true, () => {
        if (current.draft.insert) current.draft.insert.number = current.draft.number;
        redraw();
    });
    control(
        grid,
        current.draft,
        'spindle_direction',
        choices({ cw: 'Clockwise', ccw: 'Counterclockwise' }),
        'geometry',
        false,
        redraw,
    );
    if (current.kind === 'milling') {
        control(grid, current.draft, 'type', choices(millTypes), 'geometry', false, () => {
            if (current.draft.type === 'mill_ball') current.draft.corner_radius = current.draft.diameter / 2;
            if (
                ['face_mill', 'slot_mill'].includes(current.draft.type) &&
                current.draft.shank_diameter >= current.draft.diameter
            )
                current.draft.shank_diameter = current.draft.diameter * 0.6;
            renderDetail();
            redraw();
        });
        section('Geometry');
        for (const key of ['diameter', 'h', 'd', 'flute_length', 'body_length', 'shank_diameter'])
            control(grid, current.draft, key, null, 'geometry', true, () => {
                if (key === 'diameter' && current.draft.type === 'mill_ball')
                    current.draft.corner_radius = current.draft.diameter / 2;
                if (key === 'flute_length' || key === 'body_length')
                    current.draft.length = Number(current.draft.flute_length) + Number(current.draft.body_length);
                redraw();
            });
        const extra =
            (
                {
                    mill_bull: ['corner_radius'],
                    chamfer_mill: ['tool_angle', 'tip_diameter'],
                    drill: ['tip_angle'],
                    taper_ball_mill: ['taper_angle'],
                    thread_mill: ['thread_root_diameter', 'thread_angle', 'thread_tip_width'],
                } as Record<string, string[]>
            )[current.draft.type] || [];
        for (const key of extra) control(grid, current.draft, key, null, 'geometry', true, redraw);
        for (const key of ['z', 'fz']) control(grid, current.draft, key, null, 'geometry', true, undefined, true);
    } else {
        section('Geometry');
        const insert = current.draft.insert;
        const normalize = () => {
            const applications = orientations[insert.shape];
            if (!applications[insert.application]) insert.application = Object.keys(applications)[0];
            if (!applications[insert.application].includes(insert.orientation))
                insert.orientation = applications[insert.application][0];
            renderDetail();
            redraw();
        };
        control(grid, insert, 'shape', choices(insertTypes), 'geometry', false, normalize);
        control(
            grid,
            insert,
            'application',
            Object.keys(orientations[insert.shape]).map((k) => [k, apps[k]]),
            'geometry',
            false,
            normalize,
        );
        control(
            grid,
            insert,
            'orientation',
            numbered(orientations[insert.shape][insert.application]),
            'geometry',
            true,
            redraw,
        );
        for (const key of [
            'insert_length',
            ...(insert.shape === 'drill'
                ? ['drill_diameter']
                : ['nose_radius', ...(insert.shape === 'groove' ? ['groove_width'] : [])]),
        ])
            control(grid, insert, key, null, 'geometry', true, redraw);
    }
}
function renderDetail(): void {
    detailBody.replaceChildren();
    if (!editing) {
        detailTitle.textContent = t('Select a tool');
        detailMeta.textContent = '';
        detailMeta.hidden = true;
        detailBody.append(node('div', t('Select a tool or create one.'), 'empty'));
        saveButton.hidden = true;
        discardButton.hidden = true;
        setBusyUi();
        return;
    }
    detailTitle.textContent = editing.mode === 'new' ? t('New tool') : editing.draft.name || editing.entry?.key || '';
    detailMeta.hidden = false;
    detailMeta.textContent = `${typeLabel(editing.kind, editing.draft)} · ${geometryText(editing.kind, editing.draft)}`;
    renderFields(detailBody);
    saveButton.textContent = t('Save tool');
    saveButton.hidden = !editing.dirty;
    discardButton.hidden = !editing.dirty;
    setBusyUi();
}
function saveDraft(): void {
    if (busy || !editing) return;
    for (const field of detailBody.querySelectorAll('input')) if (!field.reportValidity()) return;
    send(editing.mode === 'new' ? 'new' : 'save', {
        ...(editing.entry ? requestFor(editing.entry) : {}),
        kind: editing.kind,
        tool: editing.draft,
    });
}
function renderAll(): void {
    setBusyUi();
    renderList();
    renderDetail();
    schedulePreview();
}
let previewFrame = 0;
function schedulePreview() {
    if (previewFrame) return;
    previewFrame = requestAnimationFrame(() => {
        previewFrame = 0;
        drawPreview();
    });
}
const observer = new ResizeObserver(schedulePreview);
observer.observe(previewViewport);
window.addEventListener('message', ({ data }) => {
    if (data?.type === 'state') {
        const focus = data.value.focus || {};
        state = data.value;
        indexEntries();
        busy = false;
        setStatus('');
        const target = focus.key ? focus : editing?.entry;
        const entry = state.tools.find((item) => item.key === target?.key && item.kind === target?.kind);
        if (entry && !matches(entry)) {
            search.value = searchText = '';
            match = toolSearch('');
            searchClear.hidden = true;
        }
        if (entry && kindFilter && kindFilter !== entry.kind) kindSelect.value = kindFilter = entry.kind;
        selectEntry(entry ?? allEntries().find(visible));
        toolList.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
    } else if (data?.type === 'error') {
        busy = false;
        setStatus(data.message, true);
        setBusyUi();
    }
});
renderAll();
vscode.postMessage({ action: 'ready' });
