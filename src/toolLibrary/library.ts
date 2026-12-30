// Tool library frontend. Uses VS Code webview styling; tool silhouettes are
// ported from the MiniCAD / Easy G-Code Plot preview geometry.
/* eslint-disable @typescript-eslint/no-explicit-any -- Native MiniCAD tool records are dynamic JSON. */
import { libraryButton, libraryHeader, librarySearch } from '../libraryUi/controls';
import { millingToolProfile, turningToolPolygon } from './tool-geometry.js';

type Kind = 'milling' | 'turning';
type Tool = Record<string, any>;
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
const translations = JSON.parse(document.getElementById('translations')!.textContent ?? '{}') as Record<string, string>;
const t = (value: string): string => translations[value] || value;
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
let kindFilter = '';
let selectedKey: string | undefined;
let editing: Editing | undefined;
const zoom: Record<Kind, number> = { milling: 1, turning: 1 };
const kinds: Kind[] = ['milling', 'turning'];

function startNewTool() {
    if (busy) return;
    const kind = kindFilter === 'turning' ? 'turning' : 'milling';
    selectedKey = undefined;
    editing = {
        mode: 'new',
        kind,
        entry: undefined,
        draft: newTool(kind),
        dirty: '',
    };
    setStatus('');
    renderAll();
}

// Header
const addButton = button('Add', startNewTool, true);
const duplicateButton = button('Duplicate', () => {
    if (editing?.entry) send('copy', requestFor(editing.entry));
});
const removeButton = button('Remove', () => {
    if (editing?.entry) send('delete', requestFor(editing.entry));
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
const { search, searchBox } = librarySearch(t('Search tools'), t('Clear search'));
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
sidebar.append(searchBox, kindSelect, toolList);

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
    const entry = state.tools.find((item) => item.key === selectedKey) || state.tools[0];
    selectEntry(entry);
});
detailFooter.append(saveButton, discardButton);
detailPane.append(detailHead, detailMeta, detailBody, detailFooter);
layout.append(sidebar, previewPane, detailPane);
const status = node('div', undefined, 'status');
status.setAttribute('role', 'status');
status.hidden = true;
root.replaceChildren(header, layout, status);

search.oninput = () => {
    searchText = search.value;
    renderList();
};
kindSelect.onchange = () => {
    kindFilter = kindSelect.value;
    renderList();
};

function setStatus(text: string, error = false): void {
    status.hidden = !text;
    status.textContent = text;
    status.className = 'status' + (error ? ' error' : '');
}
function libraryEntries(kind: Kind): Entry[] {
    return state.tools
        .filter((entry) => entry.kind === kind)
        .sort((a, b) => String(a.key).localeCompare(String(b.key), undefined, { numeric: true }));
}
function allEntries(): Entry[] {
    return kinds.flatMap((kind) => libraryEntries(kind));
}
function currentEntry(): Entry | undefined {
    return selectedKey === undefined ? undefined : state.tools.find((entry) => entry.key === selectedKey);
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
    selectedKey = entry?.key;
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
}
function mark(area: string): void {
    if (!editing) return;
    editing.dirty = area;
    setStatus(t('Unsaved geometry'));
    saveButton.hidden = false;
    discardButton.hidden = false;
}
function setBusyUi(): void {
    addButton.disabled = busy;
    duplicateButton.disabled = busy || !editing?.entry;
    removeButton.disabled = busy || !editing?.entry;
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
    if (shape === 'thread') {
        return `P${insert.orientation}  EX0.8`;
    }
    return `P${insert.orientation}  R${formatNumber(insert.nose_radius)}  L${formatNumber(insert.insert_length)}`;
}
function matches(entry: Entry): boolean {
    const tool = entry.tool;
    const text = [entry.key, tool.name, typeLabel(entry.kind, tool), geometryText(entry.kind, tool)]
        .join(' ')
        .toLowerCase();
    return String(searchText)
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean)
        .every((token) => text.includes(token));
}
function renderList(): void {
    toolList.replaceChildren();
    let count = 0;
    for (const kind of kinds) {
        if (kindFilter && kindFilter !== kind) continue;
        const entries = libraryEntries(kind).filter(matches);
        if (!entries.length) continue;
        toolList.append(node('div', t(kind === 'milling' ? 'Milling' : 'Turning').toUpperCase(), 'list-group-title'));
        for (const entry of entries) {
            count += 1;
            const row = node('button', undefined, 'tool-row' + (entry.key === selectedKey ? ' selected' : ''));
            row.type = 'button';
            row.dataset.key = entry.key;
            row.dataset.kind = entry.kind;
            const text = node('div', undefined, 'tool-row-text');
            text.append(
                node('div', entry.tool.name || entry.key, 'tool-row-name'),
                node('div', `${typeLabel(kind, entry.tool)} · ${geometryText(kind, entry.tool)}`, 'tool-row-meta'),
            );
            row.append(text);
            row.onclick = () => selectEntry(entry);
            toolList.append(row);
        }
    }
    if (!count) {
        toolList.append(node('div', t(searchText ? 'No matching tools' : 'The tool library is empty'), 'empty'));
    }
}

function setZoom(value: number): void {
    const kind = editing?.kind || 'milling';
    zoom[kind] = Math.min(4, Math.max(0.25, value));
    drawPreview();
}
function drawMessage(c: CanvasRenderingContext2D, w: number, h: number, text: string): void {
    c.save();
    c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--vscode-foreground').trim() || '#ddd';
    c.font = '13px ' + getComputedStyle(document.documentElement).getPropertyValue('--vscode-font-family').trim();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, w / 2, h / 2);
    c.restore();
}
function tracePoint(c: CanvasRenderingContext2D, x: number, y: number): void {
    c.save();
    c.fillStyle = '#e02020';
    c.strokeStyle = '#9d0000';
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(x, y, 4.5, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.beginPath();
    c.moveTo(x - 9, y);
    c.lineTo(x + 9, y);
    c.moveTo(x, y - 9);
    c.lineTo(x, y + 9);
    c.stroke();
    c.restore();
}
function tracePath(c: CanvasRenderingContext2D, points: [number, number][]): void {
    c.beginPath();
    points.forEach(([x, y], index) => (index ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
}
function drawMilling(
    c: CanvasRenderingContext2D,
    w: number,
    h: number,
    tool: Tool,
    scaleZoom: number,
    withTrace: boolean,
): void {
    const profile = millingToolProfile(tool);
    if (!profile.length) throw Error('Invalid tool geometry');
    const length = Math.max(...profile.map(([z]) => z));
    const radius = Math.max(...profile.map(([, r]) => r));
    const span = Math.max(length, radius * 2, 1);
    const scale = (Math.min(w, h) * 0.8 * scaleZoom) / span;
    const height = length * scale;
    const cx = w / 2;
    const cy = h / 2 + height / 2;
    const left = profile.map(([z, r]): [number, number] => [cx - r * scale, cy - z * scale]);
    const right = profile
        .slice()
        .reverse()
        .map(([z, r]): [number, number] => [cx + r * scale, cy - z * scale]);
    const outline = left.concat(right);
    tracePath(c, outline);
    c.lineJoin = 'round';
    c.lineWidth = 2;
    c.strokeStyle = '#9a6500';
    c.fillStyle = '#e3aa37';
    c.fill();
    c.stroke();
    const body = Number(tool.body_length) || 0;
    const flute = Number(tool.flute_length) || 0;
    if (body > 0) {
        c.save();
        c.beginPath();
        c.rect(cx - radius * scale - 2, cy - height - 2, radius * scale * 2 + 4, height - flute * scale + 2);
        c.clip();
        tracePath(c, outline);
        c.fillStyle = '#94999f';
        c.strokeStyle = '#555b62';
        c.fill();
        c.stroke();
        c.restore();
    }
    if (withTrace) tracePoint(c, cx, cy);
}
function drawTurning(
    c: CanvasRenderingContext2D,
    w: number,
    h: number,
    tool: Tool,
    scaleZoom: number,
    withTrace: boolean,
): void {
    const points = turningToolPolygon(tool.insert, 50);
    if (!points.length) throw Error('Invalid tool geometry');
    const projected = points.map(([radius, z]): [number, number] => [z, -radius]);
    const minX = Math.min(...projected.map(([x]) => x));
    const maxX = Math.max(...projected.map(([x]) => x));
    const minY = Math.min(...projected.map(([, y]) => y));
    const maxY = Math.max(...projected.map(([, y]) => y));
    const span = Math.max(maxX - minX, maxY - minY, 1);
    const scale = (Math.min(w, h) * 0.8 * scaleZoom) / span;
    const cx = w / 2 - ((minX + maxX) / 2) * scale;
    const cy = h / 2 - ((minY + maxY) / 2) * scale;
    tracePath(
        c,
        projected.map(([x, y]): [number, number] => [cx + x * scale, cy + y * scale]),
    );
    c.lineJoin = 'round';
    c.lineWidth = 2;
    c.strokeStyle = '#9a6500';
    c.fillStyle = '#e3aa37';
    c.fill();
    c.stroke();
    if (withTrace) tracePoint(c, cx, cy);
}
function drawCanvas(
    canvas: HTMLCanvasElement,
    kind: Kind,
    tool: Tool | undefined,
    scaleZoom: number,
    withTrace = true,
): void {
    const parent = canvas.parentElement;
    const width = parent?.clientWidth || 0;
    const height = parent?.clientHeight || 0;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
    }
    const c = canvas.getContext('2d');
    if (!c) return;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, width, height);
    if (!tool) {
        if (withTrace) drawMessage(c, width, height, t('Select a tool to preview'));
        return;
    }
    try {
        if (kind === 'milling') drawMilling(c, width, height, tool, scaleZoom, withTrace);
        else drawTurning(c, width, height, tool, scaleZoom, withTrace);
    } catch {
        if (withTrace) drawMessage(c, width, height, t('Invalid tool geometry'));
    }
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
    const number = 1;
    return kind === 'milling'
        ? {
              number,
              name: 'Tool 1',
              type: 'mill_flat',
              diameter: 10,
              h: number,
              d: number,
              tool_angle: 90,
              tip_diameter: 0,
              length: 50,
              flute_length: 30,
              body_length: 20,
              shank_diameter: 10,
              corner_radius: 0,
              taper_angle: 6,
              tip_angle: 118,
              thread_root_diameter: 8,
              thread_angle: 60,
              thread_tip_width: 0.1,
              spindle_direction: 'cw',
          }
        : {
              number,
              name: 'Tool 1',
              spindle_direction: 'cw',
              insert: {
                  number,
                  shape: 'diamond_80',
                  application: 'od',
                  nose_radius: 0.4,
                  insert_length: 12,
                  groove_width: 3,
                  orientation: 3,
                  drill_diameter: 10,
              },
          };
}
function control(
    parent: HTMLElement,
    object: Record<string, any>,
    key: string,
    options: [string | number, string][] | null,
    area = 'geometry',
    numeric = false,
    onChange?: () => void,
): HTMLInputElement | HTMLSelectElement {
    const id = 'field-' + Math.random().toString(36).slice(2);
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
            field.step = 'any';
        }
        input = field;
    }
    input.value = object[key] === undefined || object[key] === null ? '' : String(object[key]);
    const update = () => {
        object[key] = numeric ? (input.value === '' ? undefined : Number(input.value)) : input.value;
        mark(area);
        onChange?.();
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
    const redraw = () => requestAnimationFrame(drawPreview);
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
    } else {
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
    requestAnimationFrame(drawPreview);
}
function saveDraft(): void {
    if (busy || !editing) return;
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
    requestAnimationFrame(drawPreview);
}
const observer = new ResizeObserver(() => drawPreview());
observer.observe(previewViewport);
window.addEventListener('message', ({ data }) => {
    if (data?.type === 'state') {
        const focus = data.value.focus || {};
        state = data.value;
        busy = false;
        setStatus('');
        if (focus?.key && state.tools.some((entry) => entry.key === focus.key && entry.kind === focus.kind)) {
            selectedKey = focus.key;
        } else if (!state.tools.some((entry) => entry.key === selectedKey)) {
            selectedKey = allEntries()[0]?.key;
        }
        let entry = currentEntry();
        if (focus?.key && state.tools.some((item) => item.key === focus.key && item.kind === focus.kind)) {
            const found = state.tools.find((item) => item.key === focus.key && item.kind === focus.kind);
            if (found) {
                entry = found;
                selectedKey = found.key;
            }
        }
        editing = entry
            ? {
                  mode: 'edit',
                  kind: entry.kind,
                  entry,
                  draft: structuredClone(entry.tool),
                  dirty: '',
              }
            : undefined;
        renderAll();
    } else if (data?.type === 'error') {
        busy = false;
        setStatus(data.message, true);
        setBusyUi();
        renderDetail();
    }
});
renderAll();
vscode.postMessage({ action: 'ready' });
