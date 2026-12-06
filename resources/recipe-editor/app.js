const vscode = acquireVsCodeApi();
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const cursor = document.getElementById('cursor');
const coords = document.getElementById('coords');
const json = document.getElementById('json');
const message = document.getElementById('message');
const snapInput = document.getElementById('snap');
const closedInput = document.getElementById('closed');
const layerInput = document.getElementById('layer');

const state = {
    tool: 'line',
    actions: [],
    base: [],
    source: '',
    mode: 'create',
    draft: null,
    selected: -1,
    selectedBase: -1,
    history: [],
    future: [],
    scale: 6,
    pan: { x: 0, y: 0 },
    pointer: null,
};
let pointerDown;

function snapshot() {
    state.history.push(JSON.stringify(state.actions));
    if (state.history.length > 100) state.history.shift();
    state.future.length = 0;
}

function pairValue(pairs, code) {
    return pairs.find(([key]) => key === code)?.[1];
}

function pairValues(pairs, code) {
    return pairs.filter(([key]) => key === code).map(([, value]) => value);
}

function parseDxf(text) {
    const lines = text.split(/\r?\n/);
    const pairs = [];
    for (let index = 0; index + 1 < lines.length; index += 2) {
        const code = Number(lines[index].trim());
        if (Number.isInteger(code)) pairs.push([code, lines[index + 1].trim()]);
    }
    const entities = [];
    let section = '';
    let current = null;
    const flush = () => {
        if (!current) return;
        const pairs = current.pairs;
        const type = current.type;
        const handle = pairValue(pairs, 5)?.toUpperCase();
        const layer = pairValue(pairs, 8) || '0';
        const number = (code) => Number(pairValue(pairs, code));
        const point = (xCode, yCode) => {
            const x = number(xCode);
            const y = number(yCode);
            return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : undefined;
        };
        if (!handle) return;
        if (type === 'LINE') {
            const start = point(10, 20);
            const end = point(11, 21);
            if (start && end) entities.push({ handle, type, layer, start, end });
        } else if (type === 'CIRCLE') {
            const center = point(10, 20);
            const radius = number(40);
            if (center && Number.isFinite(radius)) entities.push({ handle, type, layer, center, radius });
        } else if (type === 'ARC') {
            const center = point(10, 20);
            const radius = number(40);
            const start = number(50);
            const end = number(51);
            if (center && Number.isFinite(radius)) {
                entities.push({ handle, type, layer, center, radius, start_angle: start, end_angle: end });
            }
        } else if (type === 'LWPOLYLINE') {
            const xs = pairValues(pairs, 10).map(Number);
            const ys = pairValues(pairs, 20).map(Number);
            const vertices = xs.map((x, index) => [x, ys[index]]).filter(([, y]) => Number.isFinite(y));
            if (vertices.length >= 2) {
                entities.push({ handle, type, layer, vertices, closed: (Number(pairValue(pairs, 70)) & 1) === 1 });
            }
        } else if (type === 'TEXT' || type === 'MTEXT') {
            const insert = point(10, 20);
            const content = pairValue(pairs, 1) ?? pairValues(pairs, 3).join('');
            if (insert) {
                entities.push({
                    handle,
                    type,
                    layer,
                    insert,
                    text: content,
                    height: number(40) || 2.5,
                    rotation: number(50) || 0,
                });
            }
        } else if (type === 'INSERT') {
            const insert = point(10, 20);
            if (insert) entities.push({ handle, type, layer, insert, name: pairValue(pairs, 2) || '' });
        }
        current = null;
    };
    for (const [code, value] of pairs) {
        if (code === 0 && value === 'SECTION') {
            section = '';
            continue;
        }
        if (code === 2 && !current && section === '') {
            section = value;
            continue;
        }
        if (code === 0 && value === 'ENDSEC') {
            flush();
            section = '';
            continue;
        }
        if (code === 0 && section === 'ENTITIES') {
            flush();
            current = { type: value, pairs: [] };
            continue;
        }
        if (code === 2 && section === '' && !current) {
            section = value;
            continue;
        }
        if (current) current.pairs.push([code, value]);
    }
    flush();
    return entities;
}

function requestBase() {
    vscode.postMessage({ type: 'ready' });
}

function recipe() {
    return { version: 1, actions: state.actions };
}

function basePoints(entity) {
    switch (entity.type) {
        case 'LINE':
            return [entity.start, entity.end];
        case 'CIRCLE':
        case 'ARC':
            return [entity.center];
        case 'LWPOLYLINE':
            return entity.vertices;
        case 'TEXT':
        case 'MTEXT':
        case 'INSERT':
            return [entity.insert];
        default:
            return [];
    }
}

function baseAt(point) {
    for (let index = state.base.length - 1; index >= 0; index--) {
        const entity = state.base[index];
        if (entity.type === 'LINE' && lineDistance(point, entity.start, entity.end) <= 8 / state.scale) return index;
        if (entity.type === 'CIRCLE' && Math.abs(Math.hypot(point.x - entity.center[0], point.y - entity.center[1]) - entity.radius) <= 8 / state.scale) return index;
        if (entity.type === 'ARC' && Math.abs(Math.hypot(point.x - entity.center[0], point.y - entity.center[1]) - entity.radius) <= 8 / state.scale) return index;
        if (entity.type === 'LWPOLYLINE' && entity.vertices.some((vertex, i) => {
            if (!i && !entity.closed) return false;
            return lineDistance(point, entity.vertices[(i - 1 + entity.vertices.length) % entity.vertices.length], vertex) <= 8 / state.scale;
        })) return index;
    }
    return -1;
}

function baseSegment(entity, point) {
    if (entity.type !== 'LWPOLYLINE') return undefined;
    let best = Infinity;
    let index;
    const count = entity.vertices.length;
    for (let next = 1; next < count + (entity.closed ? 1 : 0); next++) {
        const a = entity.vertices[next - 1];
        const b = entity.vertices[next % count];
        const distance = lineDistance(point, a, b);
        if (distance < best) {
            best = distance;
            index = next - 1;
        }
    }
    return index;
}

function drawBase(entity, selected) {
    ctx.strokeStyle = selected
        ? getComputedStyle(document.body).getPropertyValue('--vscode-charts-orange') || '#f90'
        : getComputedStyle(document.body).getPropertyValue('--vscode-editor-foreground') || '#ddd';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = selected ? 2.5 : 1.1;
    if (entity.type === 'LINE') {
        strokePoints([entity.start, entity.end]);
    } else if (entity.type === 'LWPOLYLINE') {
        strokePoints(entity.vertices, entity.closed);
    } else if (entity.type === 'CIRCLE') {
        const center = toScreen(entity.center[0], entity.center[1]);
        ctx.beginPath();
        ctx.arc(center.x, center.y, entity.radius * state.scale, 0, Math.PI * 2);
        ctx.stroke();
    } else if (entity.type === 'ARC') {
        const center = toScreen(entity.center[0], entity.center[1]);
        const start = (-entity.start_angle * Math.PI) / 180;
        const end = (-entity.end_angle * Math.PI) / 180;
        ctx.beginPath();
        ctx.arc(center.x, center.y, entity.radius * state.scale, start, end);
        ctx.stroke();
    } else if (entity.type === 'TEXT' || entity.type === 'MTEXT') {
        const point = toScreen(entity.insert[0], entity.insert[1]);
        const family = getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-family') || 'monospace';
        ctx.font = `${Math.max(9, entity.height * state.scale)}px ${family}`;
        ctx.fillText(entity.text, point.x, point.y);
    } else if (entity.type === 'INSERT') {
        const point = toScreen(entity.insert[0], entity.insert[1]);
        ctx.beginPath();
        ctx.arc(point.x, point.y, 3, 0, Math.PI * 2);
        ctx.stroke();
    }
}

function publish() {
    json.value = JSON.stringify(recipe(), null, 2);
    document.getElementById('undo').disabled = !state.history.length;
    document.getElementById('redo').disabled = !state.future.length;
    document.getElementById('delete').disabled = state.selected < 0;
}

function setMessage(text) {
    message.textContent = text || '';
}

function size() {
    const rect = canvas.getBoundingClientRect();
    const ratio = devicePixelRatio || 1;
    if (canvas.width !== Math.round(rect.width * ratio) || canvas.height !== Math.round(rect.height * ratio)) {
        canvas.width = Math.max(1, Math.round(rect.width * ratio));
        canvas.height = Math.max(1, Math.round(rect.height * ratio));
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { width: rect.width, height: rect.height };
}

function toWorld(clientX, clientY) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: (clientX - rect.left - rect.width / 2) / state.scale + state.pan.x,
        y: -(clientY - rect.top - rect.height / 2) / state.scale + state.pan.y,
    };
}

function toScreen(x, y) {
    const rect = canvas.getBoundingClientRect();
    return {
        x: (x - state.pan.x) * state.scale + rect.width / 2,
        y: -(y - state.pan.y) * state.scale + rect.height / 2,
    };
}

function pointsOf(action) {
    switch (action.op) {
        case 'line':
            return [action.start, action.end];
        case 'rectangle':
            return [
                action.start,
                [action.end[0], action.start[1]],
                action.end,
                [action.start[0], action.end[1]],
            ];
        case 'circle':
        case 'arc':
            return [action.center];
        case 'lwpolyline':
            return action.vertices.map(([x, y]) => [x, y]);
        case 'text':
            return [action.insert];
        case 'hatch':
            return [action.point];
        default:
            return [];
    }
}

function contains(action, point) {
    if (action.op === 'rectangle') {
        const xs = [action.start[0], action.end[0]].sort((a, b) => a - b);
        const ys = [action.start[1], action.end[1]].sort((a, b) => a - b);
        return point.x >= xs[0] && point.x <= xs[1] && point.y >= ys[0] && point.y <= ys[1];
    }
    if (action.op === 'circle') {
        return Math.hypot(point.x - action.center[0], point.y - action.center[1]) <= action.radius;
    }
    if (action.op === 'lwpolyline' && action.closed) {
        let inside = false;
        const vertices = action.vertices;
        for (let i = 0, j = vertices.length - 1; i < vertices.length; j = i++) {
            const [xi, yi] = vertices[i];
            const [xj, yj] = vertices[j];
            if (yi > point.y !== yj > point.y && point.x < ((xj - xi) * (point.y - yi)) / (yj - yi) + xi) {
                inside = !inside;
            }
        }
        return inside;
    }
    return false;
}

function snap(point, event) {
    if (!snapInput.checked || event.altKey) return point;
    let best = point;
    let bestDistance = 10;
    for (const action of state.actions) {
        for (const candidate of pointsOf(action)) {
            const screen = toScreen(candidate[0], candidate[1]);
            const p = toScreen(point.x, point.y);
            const distance = Math.hypot(screen.x - p.x, screen.y - p.y);
            if (distance < bestDistance) {
                bestDistance = distance;
                best = { x: candidate[0], y: candidate[1] };
            }
        }
    }
    if (bestDistance < 10) return best;
    const step = 10;
    return { x: Math.round(point.x / step) * step, y: Math.round(point.y / step) * step };
}

function lineDistance(p, a, b) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = dx * dx + dy * dy;
    const t = length ? Math.max(0, Math.min(1, ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / length)) : 0;
    return Math.hypot(p.x - (a[0] + dx * t), p.y - (a[1] + dy * t));
}

function hit(point, action) {
    const tolerance = 8 / state.scale;
    switch (action.op) {
        case 'line':
            return lineDistance(point, action.start, action.end) <= tolerance;
        case 'rectangle': {
            const [a, b] = [action.start, action.end];
            const corners = [
                [a[0], a[1]],
                [b[0], a[1]],
                [b[0], b[1]],
                [a[0], b[1]],
            ];
            return corners.some((corner, index) => lineDistance(point, corner, corners[(index + 1) % 4]) <= tolerance);
        }
        case 'circle':
            return Math.abs(Math.hypot(point.x - action.center[0], point.y - action.center[1]) - action.radius) <= tolerance;
        case 'arc': {
            const radius = Math.hypot(point.x - action.center[0], point.y - action.center[1]);
            return Math.abs(radius - action.radius) <= tolerance;
        }
        case 'lwpolyline':
            return action.vertices.some((vertex, index) => {
                if (!index && !action.closed) return false;
                const previous = action.vertices[(index - 1 + action.vertices.length) % action.vertices.length];
                return lineDistance(point, previous, vertex) <= tolerance;
            });
        case 'text':
            return Math.hypot(point.x - action.insert[0], point.y - action.insert[1]) <= Math.max(tolerance, 2);
        default:
            return false;
    }
}

function entityAt(point) {
    for (let index = state.actions.length - 1; index >= 0; index--) {
        if (hit(point, state.actions[index])) return index;
    }
    return -1;
}

function addAction(action) {
    snapshot();
    const layer = layerInput.value.trim();
    state.actions.push({ ...action, ...(layer ? { layer } : {}) });
    state.selected = state.actions.length - 1;
    state.draft = null;
    publish();
    draw();
}

function angle(center, point) {
    return (Math.atan2(point.y - center[1], point.x - center[0]) * 180) / Math.PI;
}

function finishDraft() {
    const draft = state.draft;
    if (!draft) return;
    if (draft.tool === 'polyline') {
        if (draft.points.length < 2) return cancelDraft();
        addAction({
            op: 'lwpolyline',
            vertices: draft.points.map(({ x, y }) => [x, y, 0]),
            closed: closedInput.checked,
        });
        return;
    }
}

function cancelDraft() {
    state.draft = null;
    setMessage('');
    draw();
}

function click(event) {
    if (event.button !== 0) return;
    const point = snap(toWorld(event.clientX, event.clientY), event);
    if (state.tool === 'select') {
        state.selected = entityAt(point);
        state.selectedBase = state.selected < 0 ? baseAt(point) : -1;
        publish();
        draw();
        return;
    }
    if (state.tool === 'fillet' || state.tool === 'chamfer') {
        if (!state.draft || state.draft.tool !== state.tool) state.draft = { tool: state.tool, picks: [] };
        const entityIndex = baseAt(point);
        if (entityIndex < 0) {
            setMessage('Click an edge of the drawing.');
            return;
        }
        const entity = state.base[entityIndex];
        const segment = baseSegment(entity, point);
        if (state.draft.picks.some((pick) => pick.handle === entity.handle && pick.segment === segment)) return;
        state.draft.picks.push({ handle: entity.handle, point: [point.x, point.y], ...(segment === undefined ? {} : { segment }) });
        state.selectedBase = entityIndex;
        draw();
        if (state.draft.picks.length === 2) {
            const value = Number(window.prompt(state.tool === 'fillet' ? 'Fillet radius (mm)' : 'Chamfer distance (mm)', '1'));
            if (!Number.isFinite(value) || value <= 0) {
                state.draft = null;
                draw();
                return;
            }
            addAction({
                op: state.tool,
                picks: state.draft.picks,
                [state.tool === 'fillet' ? 'radius' : 'distance']: value,
            });
            state.selectedBase = -1;
        }
        return;
    }
    if (state.tool === 'text') {
        const text = window.prompt('Text');
        if (!text) return;
        const input = window.prompt('Text height (mm)', '2.5');
        const height = Number(input);
        addAction({
            op: 'text',
            text,
            insert: [point.x, point.y],
            height: Number.isFinite(height) && height > 0 ? height : 2.5,
            rotation: 0,
        });
        return;
    }
    if (state.tool === 'hatch') {
        const profile = state.actions.find((action) => contains(action, point));
        if (!profile) {
            setMessage('Hatch: click inside a closed rectangle, circle, or polyline.');
            return;
        }
        const pattern = window.prompt('Hatch pattern', 'ANSI31');
        if (pattern === null) return;
        const scale = Number(window.prompt('Hatch scale', '1'));
        const angle = Number(window.prompt('Hatch angle (degrees)', '0'));
        addAction({
            op: 'hatch',
            select: { outer: true },
            point: [point.x, point.y],
            pattern: pattern || 'ANSI31',
            scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
            angle: Number.isFinite(angle) ? angle : 0,
        });
        return;
    }
    if (!state.draft) state.draft = { tool: state.tool, points: [] };
    state.draft.points.push(point);
    const points = state.draft.points;
    switch (state.tool) {
        case 'line':
            if (points.length === 2) {
                if (Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y) > 1e-9) {
                    addAction({ op: 'line', start: [points[0].x, points[0].y], end: [points[1].x, points[1].y] });
                } else {
                    cancelDraft();
                }
            }
            break;
        case 'rectangle':
            if (points.length === 2) {
                if (Math.abs(points[1].x - points[0].x) > 1e-9 && Math.abs(points[1].y - points[0].y) > 1e-9) {
                    addAction({
                        op: 'rectangle',
                        start: [points[0].x, points[0].y],
                        end: [points[1].x, points[1].y],
                    });
                } else {
                    cancelDraft();
                }
            }
            break;
        case 'circle':
            if (points.length === 2) {
                const radius = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
                if (radius > 1e-9) addAction({ op: 'circle', center: [points[0].x, points[0].y], radius });
                else cancelDraft();
            }
            break;
        case 'arc':
            if (points.length === 3) {
                const center = points[0];
                const radius = Math.hypot(points[1].x - center.x, points[1].y - center.y);
                const start = angle([center.x, center.y], points[1]);
                let sweep = angle([center.x, center.y], points[2]) - start;
                while (sweep <= -180) sweep += 360;
                while (sweep > 180) sweep -= 360;
                if (radius > 1e-9 && Math.abs(sweep) > 1e-9) {
                    addAction({
                        op: 'arc',
                        center: [center.x, center.y],
                        radius,
                        start_angle: start,
                        sweep,
                    });
                } else {
                    cancelDraft();
                }
            }
            break;
        default:
            break;
    }
    draw();
}

function drawGrid(width, height) {
    const step = state.scale < 2 ? 50 : 10;
    const min = toWorld(0, height);
    const max = toWorld(width, 0);
    ctx.lineWidth = 1;
    ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--vscode-panel-border') || '#333';
    ctx.beginPath();
    for (let x = Math.ceil(min.x / step) * step; x <= max.x; x += step) {
        const p = toScreen(x, 0);
        ctx.moveTo(p.x, 0);
        ctx.lineTo(p.x, height);
    }
    for (let y = Math.ceil(min.y / step) * step; y <= max.y; y += step) {
        const p = toScreen(0, y);
        ctx.moveTo(0, p.y);
        ctx.lineTo(width, p.y);
    }
    ctx.stroke();
    ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--vscode-focusBorder') || '#007fd4';
    ctx.beginPath();
    const origin = toScreen(0, 0);
    ctx.moveTo(origin.x, 0);
    ctx.lineTo(origin.x, height);
    ctx.moveTo(0, origin.y);
    ctx.lineTo(width, origin.y);
    ctx.stroke();
}

function strokePoints(points, closed = false) {
    if (!points.length) return;
    ctx.beginPath();
    points.forEach((point, index) => {
        const screen = toScreen(point[0], point[1]);
        if (index) ctx.lineTo(screen.x, screen.y);
        else ctx.moveTo(screen.x, screen.y);
    });
    if (closed) ctx.closePath();
    ctx.stroke();
}

function drawAction(action, selected) {
    ctx.strokeStyle = selected
        ? getComputedStyle(document.body).getPropertyValue('--vscode-charts-orange') || '#f90'
        : getComputedStyle(document.body).getPropertyValue('--vscode-editor-foreground') || '#ddd';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = selected ? 2.5 : 1.25;
    switch (action.op) {
        case 'line':
            strokePoints([action.start, action.end]);
            break;
        case 'rectangle': {
            const [a, b] = [action.start, action.end];
            strokePoints(
                [
                    [a[0], a[1]],
                    [b[0], a[1]],
                    [b[0], b[1]],
                    [a[0], b[1]],
                ],
                true,
            );
            break;
        }
        case 'circle': {
            const center = toScreen(action.center[0], action.center[1]);
            ctx.beginPath();
            ctx.arc(center.x, center.y, action.radius * state.scale, 0, Math.PI * 2);
            ctx.stroke();
            break;
        }
        case 'arc': {
            const center = toScreen(action.center[0], action.center[1]);
            const start = (-action.start_angle * Math.PI) / 180;
            const end = (-(action.start_angle + action.sweep) * Math.PI) / 180;
            ctx.beginPath();
            ctx.arc(center.x, center.y, action.radius * state.scale, start, end, action.sweep < 0);
            ctx.stroke();
            break;
        }
        case 'lwpolyline':
            strokePoints(
                action.vertices.map(([x, y]) => [x, y]),
                action.closed,
            );
            break;
        case 'text': {
            const point = toScreen(action.insert[0], action.insert[1]);
            const family =
                getComputedStyle(document.body).getPropertyValue('--vscode-editor-font-family') || 'monospace';
            ctx.font = `${Math.max(9, action.height * state.scale)}px ${family}`;
            ctx.fillText(action.text, point.x, point.y);
            break;
        }
        default:
            break;
    }
}

function drawDraft() {
    const draft = state.draft;
    if (!draft || !draft.points.length) return;
    const points = draft.points;
    const preview = [...points];
    if (state.pointer) preview.push(state.pointer);
    ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--vscode-charts-blue') || '#3794ff';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    if (draft.tool === 'rectangle' && preview.length >= 2) {
        const [a] = preview;
        const b = preview[preview.length - 1];
        strokePoints(
            [
                [a.x, a.y],
                [b.x, a.y],
                [b.x, b.y],
                [a.x, b.y],
            ],
            true,
        );
    } else if (draft.tool === 'circle' && preview.length >= 2) {
        const center = toScreen(preview[0].x, preview[0].y);
        const radius = Math.hypot(preview[1].x - preview[0].x, preview[1].y - preview[0].y);
        ctx.beginPath();
        ctx.arc(center.x, center.y, radius * state.scale, 0, Math.PI * 2);
        ctx.stroke();
    } else {
        strokePoints(preview.map(({ x, y }) => [x, y]));
    }
    ctx.setLineDash([]);
    for (const point of points) {
        const screen = toScreen(point.x, point.y);
        ctx.fillStyle = getComputedStyle(document.body).getPropertyValue('--vscode-charts-orange') || '#f90';
        ctx.beginPath();
        ctx.arc(screen.x, screen.y, 3.5, 0, Math.PI * 2);
        ctx.fill();
    }
}

function draw() {
    const { width, height } = size();
    ctx.clearRect(0, 0, width, height);
    drawGrid(width, height);
    state.base.forEach((entity, index) => {
        const picked = state.draft?.picks?.some((pick) => pick.handle === entity.handle);
        drawBase(entity, index === state.selectedBase || picked);
    });
    state.actions.forEach((action, index) => {
        if (action.op !== 'fillet' && action.op !== 'chamfer') drawAction(action, index === state.selected);
    });
    drawDraft();
    if (state.pointer) {
        const screen = toScreen(state.pointer.x, state.pointer.y);
        ctx.strokeStyle = getComputedStyle(document.body).getPropertyValue('--vscode-focusBorder') || '#007fd4';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(screen.x - 8, screen.y);
        ctx.lineTo(screen.x + 8, screen.y);
        ctx.moveTo(screen.x, screen.y - 8);
        ctx.lineTo(screen.x, screen.y + 8);
        ctx.stroke();
        cursor.hidden = false;
        cursor.style.left = `${screen.x}px`;
        cursor.style.top = `${screen.y}px`;
    }
}

function setPointer(event) {
    const point = snap(toWorld(event.clientX, event.clientY), event);
    state.pointer = point;
    coords.textContent = `${point.x.toFixed(2)}, ${point.y.toFixed(2)}`;
    draw();
}

canvas.addEventListener('pointerdown', (event) => {
    pointerDown = { x: event.clientX, y: event.clientY, button: event.button };
    if (event.button === 1 || event.button === 2) {
        event.preventDefault();
        canvas.setPointerCapture(event.pointerId);
    }
});
canvas.addEventListener('pointermove', (event) => {
    if (pointerDown && (pointerDown.button === 1 || pointerDown.button === 2)) {
        state.pan.x -= (event.clientX - pointerDown.x) / state.scale;
        state.pan.y += (event.clientY - pointerDown.y) / state.scale;
        pointerDown = { ...pointerDown, x: event.clientX, y: event.clientY };
        draw();
        return;
    }
    setPointer(event);
});
canvas.addEventListener('pointerup', (event) => {
    if (pointerDown && (pointerDown.button === 1 || pointerDown.button === 2)) {
        pointerDown = undefined;
        return;
    }
    pointerDown = undefined;
});
canvas.addEventListener('click', click);
canvas.addEventListener('dblclick', (event) => {
    event.preventDefault();
    finishDraft();
});
canvas.addEventListener('wheel', (event) => {
    event.preventDefault();
    const before = toWorld(event.clientX, event.clientY);
    const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
    state.scale = Math.max(0.2, Math.min(100, state.scale * factor));
    const after = toWorld(event.clientX, event.clientY);
    state.pan.x += before.x - after.x;
    state.pan.y += before.y - after.y;
    setPointer(event);
});
canvas.addEventListener('contextmenu', (event) => event.preventDefault());

function fit() {
    const points = [...state.actions.flatMap((action) => pointsOf(action)), ...state.base.flatMap((entity) => basePoints(entity))];
    if (!points.length) {
        state.scale = 6;
        state.pan = { x: 0, y: 0 };
    } else {
        const xs = points.map(([x]) => x);
        const ys = points.map(([, y]) => y);
        const width = Math.max(100, Math.max(...xs) - Math.min(...xs));
        const height = Math.max(100, Math.max(...ys) - Math.min(...ys));
        state.scale = Math.max(0.2, Math.min(30, Math.min(canvas.clientWidth / (width * 1.4), canvas.clientHeight / (height * 1.4))));
        state.pan = { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 };
    }
    draw();
}

function setTool(tool) {
    state.tool = tool;
    state.draft = null;
    state.selected = -1;
    document.querySelectorAll('[data-tool]').forEach((button) => {
        button.classList.toggle('active', button.dataset.tool === tool);
    });
    setMessage(
        tool === 'polyline'
            ? 'Polyline: click points, Enter or double-click to finish.'
            : tool === 'text'
              ? 'Text: click the insertion point.'
              : tool === 'fillet' || tool === 'chamfer'
                ? `${tool === 'fillet' ? 'Fillet' : 'Chamfer'}: click two edges in order.`
                : tool === 'hatch'
                  ? 'Hatch: click inside a closed profile.'
                  : tool === 'select'
                    ? 'Select: click an entity; Delete removes a new action.'
                    : `${tool[0].toUpperCase() + tool.slice(1)}: click the required points.`,
    );
    publish();
    draw();
}

function undo() {
    if (!state.history.length) return;
    state.future.push(JSON.stringify(state.actions));
    state.actions = JSON.parse(state.history.pop());
    state.selected = -1;
    publish();
    draw();
}

function redo() {
    if (!state.future.length) return;
    state.history.push(JSON.stringify(state.actions));
    state.actions = JSON.parse(state.future.pop());
    state.selected = -1;
    publish();
    draw();
}

function removeSelected() {
    if (state.selected < 0) return;
    snapshot();
    state.actions.splice(state.selected, 1);
    state.selected = -1;
    publish();
    draw();
}

document.querySelectorAll('[data-tool]').forEach((button) => {
    button.addEventListener('click', () => setTool(button.dataset.tool));
});
document.getElementById('undo').addEventListener('click', undo);
document.getElementById('redo').addEventListener('click', redo);
document.getElementById('delete').addEventListener('click', removeSelected);
document.getElementById('fit').addEventListener('click', fit);
document.getElementById('apply').addEventListener('click', () => {
    if (!state.actions.length) {
        setMessage('Draw at least one action before applying.');
        return;
    }
    vscode.postMessage({ type: 'apply', recipe: recipe() });
});
document.getElementById('save').addEventListener('click', () => {
    if (!state.actions.length) {
        setMessage('Draw at least one action before saving.');
        return;
    }
    vscode.postMessage({ type: 'save', recipe: recipe() });
});
document.getElementById('copy').addEventListener('click', async () => {
    try {
        await navigator.clipboard.writeText(json.value);
        setMessage('Recipe JSON copied.');
    } catch (error) {
        setMessage(String(error));
    }
});
document.getElementById('cancel').addEventListener('click', () => vscode.postMessage({ type: 'cancel' }));

window.addEventListener('message', ({ data }) => {
    if (data?.type === 'saved' && typeof data.path === 'string') setMessage(`Saved ${data.path}`);
    if (data?.type === 'base' && typeof data.text === 'string') {
        state.mode = 'edit';
        state.source = typeof data.source === 'string' ? data.source : '';
        state.base = parseDxf(data.text);
        setTool('select');
        fit();
        setMessage(`Editing ${state.source}: select an entity, or use Fillet/Chamfer.`);
    }
});
window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
        if (state.draft) cancelDraft();
        else if (state.tool !== 'select') setTool('select');
        else {
            state.selected = -1;
            draw();
        }
    } else if (event.key === 'Enter') {
        event.preventDefault();
        finishDraft();
    } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (state.selected >= 0) {
            event.preventDefault();
            removeSelected();
        }
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        event.shiftKey ? redo() : undo();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        redo();
    } else if (event.key.toLowerCase() === 'f') {
        fit();
    }
});
window.addEventListener('resize', draw);
setTool('line');
publish();
fit();
requestBase();
