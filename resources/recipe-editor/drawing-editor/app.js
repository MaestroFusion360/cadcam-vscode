import { Geometry } from './geometry.js';
import { addControlIcon } from '../control-icons.js';
import { Construction } from './construction.js';
import { Snapping } from './snapping.js';
import { ICONS } from './icons.js';
import { isModelEntity, mergeDxfDrawing, readDxfDocument, tagValue } from './dxf-document.js';
import { createNativeDrawingView } from './native-view.js';
import { hatchRegion } from './hatch-region.js';
import { circularArrayAngles, rectangularArrayOffsets } from './array.js';
import { leaderDefaults, leaderParts, leaderPlacement } from './leader.js';
import { createSnapIndex, snapAt, snapButtons } from './snap-index.js';
import { dimensionDefaults, dimensionParts, dimensionTolerance, linearDimensionFromDxf } from './dimension.js';
import { decodeMText, encodeMText, textArea, wrapText } from './text.js';
import { annotationApp, annotationData, annotationTags } from './annotation-data.js';

const G = Geometry,
    C = Construction,
    S = Snapping,
    $ = (id) => document.getElementById(id),
    cv = $('canvas'),
    ctx = cv.getContext('2d');
const clone = (x) => JSON.parse(JSON.stringify(x)),
    { dist, add, sub, mul, dot, cross, mod, radians, degrees, TAU } = G,
    mag = (v) => Math.hypot(...v),
    clamp = (x, a, b) => Math.max(a, Math.min(b, x)),
    unit = (v) => {
        let l = mag(v);
        if (l < 1e-8) throw Error('Points must be distinct');
        return mul(v, 1 / l);
    },
    rot = (v, a) => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a)],
    angle = (v) => Math.atan2(v[1], v[0]),
    fmt = (x) => Number(x.toFixed(5)).toString(),
    vtx = (p) => [...p, 0];
let doc = { entities: [], layers: { 0: { color: '#e4e6eb', visible: true, locked: false } } },
    imported,
    nextId = 1,
    selected = new Set(),
    undo = [],
    redo = [],
    mode = 'Select',
    pts = [],
    picks = [],
    drag = null,
    mouse = null,
    rawMouse = null,
    snapPoint = null,
    snapIndex,
    textDraft,
    displayUnit = 'mm',
    dimensionOptions,
    toleranceTarget,
    zoom = 4,
    ox = 0,
    oy = 0,
    W = 0,
    H = 0,
    activeLayer = '0',
    clip = null,
    dirty = false;
const ents = () => doc.entities,
    get = (id) => ents().find((e) => e.id === id),
    visible = (e) => doc.layers[e.layer]?.visible !== false,
    editable = (e) => visible(e) && !doc.layers[e.layer]?.locked,
    sel = () => ents().filter((e) => selected.has(e.id) && editable(e)),
    val = () => (dimensionlessValue() ? numberField('value') : lengthField('value')),
    val2 = () => Number($('value2').value),
    nval = () => Number($('count').value),
    cp = () => $('copy').checked;
const nativeDrawing = createNativeDrawingView($('native-drawing'), () => render());
const snapEnabled = new Set(S.SNAP_KINDS);
const displayMillimeters = { mm: 1, in: 25.4 };
const dxfMillimeters = {
    1: 25.4,
    2: 304.8,
    3: 1609344,
    4: 1,
    5: 10,
    6: 1000,
    7: 1000000,
    8: 0.0000254,
    9: 0.0254,
    10: 914.4,
    13: 0.001,
    14: 100,
    15: 10000,
    16: 100000,
};
const modelMillimeters = () => dxfMillimeters[doc.units] ?? 1;
const displayFactor = () => modelMillimeters() / displayMillimeters[displayUnit];
const lengthField = (id) => numberField(id) / displayFactor();
const mmToModel = (value) => value / modelMillimeters();
const lengthText = (value, power = 1) => fmt(value * displayFactor() ** power);
const fieldValue = (value) => Number(value.toPrecision(14));
const setLengthField = (id, value) => ($(id).value = fieldValue(value * displayFactor()));
const dimensionlessValue = () => ['Rotate', 'Scale'].includes(mode);
const dimensionFactor = (entity) => Number(entity?.annotation?.dimlfac) || 1;
const leaderSizes = () => ({
    ...leaderDefaults,
    height: mmToModel(leaderDefaults.height),
    arrowLength: mmToModel(leaderDefaults.arrowLength),
    arrowWidth: mmToModel(leaderDefaults.arrowWidth),
});

function setDisplayUnit(unit) {
    if (!Object.hasOwn(displayMillimeters, unit) || unit === displayUnit) return;
    const ratio = displayMillimeters[displayUnit] / displayMillimeters[unit];
    const fields = [
        'gridStep',
        'spacing-x',
        'spacing-y',
        'center-x',
        'center-y',
        'text-height',
        'leader-length',
        'leader-width',
        'tolerance-upper',
        'tolerance-lower',
    ];
    if (!dimensionlessValue()) fields.push('value');
    for (const id of fields) {
        const value = numberField(id);
        if (Number.isFinite(value)) $(id).value = fieldValue(value * ratio);
        if ($(id).min) $(id).min = fieldValue(Number($(id).min) * ratio);
    }
    const coordinate = $('coordinate');
    const draft = parseCoordinate(coordinate.value);
    if (draft)
        coordinate.value =
            (draft.relative ? '@' : '') + draft.point.map((value) => fieldValue(value * ratio)).join(',');
    displayUnit = unit;
    for (const label of document.querySelectorAll('[data-length-label]'))
        label.textContent = label.dataset.lengthLabel + ' (' + displayUnit + ')';
    $('unit-status').textContent = 'Local geometry · ' + displayUnit;
    updateToleranceFields();
    if (rawMouse) mouse = snap(rawMouse);
    updateCoordinates(mouse ?? [0, 0]);
    refresh();
}

function updateCoordinates([x, y]) {
    $('coords').textContent = `X ${lengthText(x)}   Y ${lengthText(y)} ${displayUnit}`;
}

function dimensionFields() {
    const factor = displayFactor();
    const fields = {
        ...dimensionDefaults,
        height: val(),
        arrowSize: mmToModel(dimensionDefaults.arrowSize),
        arrowWidth: mmToModel(dimensionDefaults.arrowWidth),
    };
    if (factor !== 1 || displayUnit === 'in') {
        fields.annotation = { dimlfac: factor };
        if (displayUnit === 'in') Object.assign(fields.annotation, { unit: 'in', tolerance_decimals: 6 });
    }
    if (dimensionOptions) {
        const { format, upper, lower } = dimensionOptions;
        fields.tolerance = dimensionTolerance(format, upper * factor, lower * factor);
    }
    return fields;
}
function tell(t, bad = false) {
    $('status').textContent = t;
    $('status').classList.toggle('error', bad);
}
function remember() {
    undo.push(clone(doc));
    if (undo.length > 150) undo.shift();
    redo = [];
    dirty = true;
}
function change(fn) {
    let before = clone(doc),
        prior = new Set(selected);
    try {
        fn();
        if (JSON.stringify(before) !== JSON.stringify(doc)) {
            snapIndex = undefined;
            undo.push(before);
            if (undo.length > 150) undo.shift();
            redo = [];
            dirty = true;
        }
        refresh();
    } catch (e) {
        doc = before;
        snapIndex = undefined;
        selected = prior;
        refresh();
        throw e;
    }
}
function history(back) {
    let a = back ? undo : redo,
        b = back ? redo : undo;
    if (!a.length) return;
    b.push(clone(doc));
    doc = a.pop();
    snapIndex = undefined;
    selected.clear();
    cancel();
    refresh();
    dirty = true;
}
function put(e, layer = activeLayer) {
    if (doc.layers[layer]?.locked) throw Error('Layer is locked');
    let o = { ...clone(e), id: nextId++, layer };
    ents().push(o);
    return o;
}
function remove(ids) {
    doc.entities = ents().filter((e) => !ids.includes(e.id));
    ids.forEach((i) => selected.delete(i));
}
const contour = (e) => new G.Contour(e.vertices, e.closed),
    ce = (c, kind = 'polyline') => ({ kind, vertices: clone(c.vertices), closed: c.closed });
function segmentEntity(s) {
    return {
        kind: Math.abs(s.bulge) > 1e-12 ? 'arc' : 'line',
        vertices: [
            [...s.start, s.bulge],
            [...s.end, 0],
        ],
        closed: false,
    };
}
function makeArc(c, r, a, s) {
    if (!(r > 1e-6 && Math.abs(s) > 1e-8 && Math.abs(s) < TAU - 1e-8)) throw Error('Invalid arc');
    return {
        kind: 'arc',
        vertices: [
            [...add(c, rot([r, 0], a)), Math.tan(s / 4)],
            [...add(c, rot([r, 0], a + s)), 0],
        ],
        closed: false,
    };
}
function makeCircle(c, r) {
    return ce(G.circle_contour(c, r), 'circle');
}
function fromSpec([t, a]) {
    if (t === 'LINE') return segmentEntity(new G.Segment(...a));
    if (t === 'CIRCLE') return makeCircle(...a);
    if (t === 'ARC') return makeArc(a[0], a[1], radians(a[2]), radians(mod(a[3] - a[2], 360)));
    if (t === 'LWPOLYLINE')
        return ce(
            new G.Contour(
                a[0].map((v) => (v.length === 2 ? vtx(v) : v)),
                a[1],
            ),
        );
    if (t === 'ELLIPSE') return { kind: 'ellipse', center: a[0], major: a[1], ratio: a[2] };
    if (t === 'SPLINE') return { kind: 'spline', points: a[0] };
    throw Error('Unsupported entity ' + t);
}
function segs(e) {
    return e.vertices ? [...contour(e).segments()] : [];
}
function curvePoints(e) {
    if (e.vertices) {
        let a = [];
        for (let s of segs(e)) {
            let n = Math.abs(s.bulge) > 1e-12 ? Math.max(4, Math.ceil(Math.abs(4 * Math.atan(s.bulge)) * 24)) : 1;
            for (let i = 0; i < n; i++) a.push(G.segment_point(s, i / n));
            a.push(s.end);
        }
        return a;
    }
    if (e.kind === 'ellipse')
        return Array.from({ length: 129 }, (_, i) =>
            add(
                e.center,
                add(
                    mul(e.major, Math.cos((i * TAU) / 128)),
                    mul(rot(e.major, Math.PI / 2), e.ratio * Math.sin((i * TAU) / 128)),
                ),
            ),
        );
    return [];
}
// Clamped cubic B-spline, matching the control-point construction in MiniCAD.
function splineEvaluator(p) {
    const n = p.length - 1;
    const k = 3;
    const U = Array.from({ length: n + k + 2 }, (_, i) => (i <= k ? 0 : i >= n + 1 ? 1 : (i - k) / (n + 1 - k)));
    return (t) => {
        if (t === 1) return p[n];
        let j = k;
        while (j < n && t >= U[j + 1]) j++;
        let d = Array.from({ length: k + 1 }, (_, r) => p[j - k + r].slice());
        for (let r = 1; r <= k; r++)
            for (let q = k; q >= r; q--) {
                let a = (t - U[j - k + q]) / (U[j + 1 + q - r] - U[j - k + q]);
                d[q] = add(mul(d[q - 1], 1 - a), mul(d[q], a));
            }
        return d[k];
    };
}
function splinePoints(p) {
    const evaluate = splineEvaluator(p);
    const segments = Math.max(80, (p.length - 1) * 16);
    return Array.from({ length: segments + 1 }, (_, i) => evaluate(i / segments));
}
function textBox(e) {
    const h = e.height || 3;
    const lines = textLines(e);
    const w = e.width || Math.max(h * 0.4, ...lines.map((l) => l.length * h * 0.65));
    const b = lines.length * h * 1.25;
    const dx = e.width ? 0 : e.align === 'center' ? -w / 2 : e.align === 'right' ? -w : 0;
    const top = e.top ? 0 : h;
    return [
        [dx, top],
        [dx + w, top],
        [dx + w, top - b],
        [dx, top - b],
    ].map((p) => add(e.p, rot(p, e.angle || 0)));
}
function outlines(e) {
    if (e.kind === 'reference') return e.paths;
    if (e.kind === 'spline') return [splinePoints(e.points)];
    if (e.vertices || e.kind === 'ellipse') return [curvePoints(e)];
    if (e.kind === 'point') return [[e.p]];
    if (e.kind === 'text') return [textBox(e)];
    if (e.kind === 'dimension') {
        const d = dimensionParts(e);
        return [...d.lines, ...d.arrows, textBox(d.text)];
    }
    if (e.kind === 'hatch') return e.loops.map((c) => curvePoints(c));
    if (e.kind === 'leader') {
        const { lines, head, text } = leaderDrawing(e);
        return [...lines, head, textBox(text)];
    }
    return [];
}
function bounds(e) {
    if (e.vertices) return contour(e).bounds();
    if (e.kind === 'ellipse') {
        let v = rot(e.major, Math.PI / 2),
            x = Math.hypot(e.major[0], v[0] * e.ratio),
            y = Math.hypot(e.major[1], v[1] * e.ratio);
        return [e.center[0] - x, e.center[1] - y, e.center[0] + x, e.center[1] + y];
    }
    let p = outlines(e).flat();
    return p.length
        ? [
              Math.min(...p.map((v) => v[0])),
              Math.min(...p.map((v) => v[1])),
              Math.max(...p.map((v) => v[0])),
              Math.max(...p.map((v) => v[1])),
          ]
        : [0, 0, 0, 0];
}
function unionBounds(es) {
    let b = es.map(bounds);
    return [
        Math.min(...b.map((x) => x[0])),
        Math.min(...b.map((x) => x[1])),
        Math.max(...b.map((x) => x[2])),
        Math.max(...b.map((x) => x[3])),
    ];
}
function nearestSeg(s, p) {
    return G.segment_point(s, clamp(G.segment_parameter(s, p), 0, 1));
}
function hit(p, onlySegments = false) {
    let best = null,
        dd = 9 / zoom;
    for (let e of ents().slice().reverse()) {
        if (!visible(e)) continue;
        let ss = segs(e);
        if (!ss.length && !onlySegments) {
            ss = outlines(e)
                .flatMap((a) => a.slice(1).map((b, i) => new G.Segment(a[i], b)))
                .filter((s) => dist(s.start, s.end) > 1e-8);
            if (
                e.kind === 'hatch' &&
                e.loops.filter((c) => pointIn(curvePoints(c), p)).length % 2 === 1 &&
                best === null &&
                !onlySegments
            ) {
                best = { e, p, i: 0 };
                dd = 9 / zoom;
            }
            if (e.kind === 'text' && pointIn(textBox(e), p) && best === null && !onlySegments) {
                best = { e, p, i: 0 };
                dd = 9 / zoom;
            }
            if (e.kind === 'point' && dist(p, e.p) < dd) {
                dd = dist(p, e.p);
                best = { e, p: e.p, i: 0 };
            }
        }
        for (let [i, s] of ss.entries()) {
            if (dist(s.start, s.end) < 1e-8) continue;
            let q = nearestSeg(s, p),
                d = dist(q, p);
            if (d < dd) {
                dd = d;
                best = { e, s, i, p: q };
            }
        }
    }
    return best;
}
function screen(p) {
    return [ox + p[0] * zoom, oy - p[1] * zoom];
}
function world(p) {
    return [(p[0] - ox) / zoom, (oy - p[1]) / zoom];
}
function canvasPt(e) {
    let r = cv.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
}
function path(e) {
    if (!e.vertices) return;
    let ss = segs(e);
    if (!ss.length) return;
    ctx.moveTo(...screen(ss[0].start));
    for (let s of ss) {
        if (Math.abs(s.bulge) < 1e-12) ctx.lineTo(...screen(s.end));
        else {
            let a = G.arc_from_bulge(s.start, s.end, s.bulge);
            ctx.arc(...screen(a.center), a.radius * zoom, -a.start_angle, -(a.start_angle + a.sweep), a.sweep > 0);
        }
    }
    if (e.closed) ctx.closePath();
}
function strokeLine(a, b) {
    ctx.beginPath();
    ctx.moveTo(...screen(a));
    ctx.lineTo(...screen(b));
    ctx.stroke();
}
function fillTriangle([a, b, c]) {
    ctx.beginPath();
    ctx.moveTo(...screen(a));
    ctx.lineTo(...screen(b));
    ctx.lineTo(...screen(c));
    ctx.closePath();
    ctx.fill();
}
function textLines(e) {
    ctx.save();
    ctx.font = e.height + 'px Arial';
    const lines = wrapText(e.text, e.width, (line) => ctx.measureText(line).width);
    ctx.restore();
    return lines;
}
function textDraw(e) {
    const lines = textLines(e);
    const offset = (e.width || 0) * (e.align === 'center' ? 0.5 : e.align === 'right' ? 1 : 0);
    ctx.save();
    ctx.translate(...screen(e.p));
    ctx.rotate(-(e.angle || 0));
    ctx.font = `${Math.max(0.5, e.height * zoom)}px Arial`;
    ctx.fillStyle = ctx.strokeStyle;
    ctx.textAlign = e.align || 'left';
    ctx.textBaseline = e.top ? 'top' : e.attachment === 5 ? 'middle' : 'alphabetic';
    const stack = e.stack;
    if (stack) {
        const base = ctx.font;
        const side = ctx.measureText(stack.end).width;
        const body = ctx.measureText(lines[0]).width;
        const h = Math.max(0.5, e.height * stack.scale * zoom);
        ctx.font = h + 'px Arial';
        const column = Math.max(ctx.measureText(stack.top).width, ctx.measureText(stack.bottom).width);
        const x = -(body + column + side) / 2;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const dy = e.attachment === 5 ? 0 : (-e.height * zoom) / 2;
        ctx.fillText(stack.top, x + body, dy - h * 0.53);
        ctx.fillText(stack.bottom, x + body, dy + h * 0.53);
        ctx.font = base;
        ctx.fillText(lines[0], x, dy);
        ctx.fillText(stack.end, x + body + column, dy);
        ctx.textAlign = 'center';
        lines.slice(1).forEach((line, index) => ctx.fillText(line, 0, dy + (index + 1) * e.height * 1.25 * zoom));
    } else lines.forEach((l, i) => ctx.fillText(l, offset * zoom, i * e.height * 1.25 * zoom));
    ctx.restore();
}
function leaderDrawing(e) {
    if (e.arrowLength === undefined) {
        return {
            lines: e.points.slice(1).map((end, index) => [e.points[index], end]),
            head: [],
            text: { p: e.points.at(-1), height: e.height, text: e.text, angle: e.angle || 0 },
        };
    }
    const { lines, head, shelfEnd } = leaderParts(e.points, e.arrowLength, e.arrowWidth);
    const [elbow] = lines[1];
    const direction = unit(sub(shelfEnd, elbow));
    const normal = direction[0] < 0 ? [direction[1], -direction[0]] : [-direction[1], direction[0]];
    return {
        lines,
        head,
        headStyle: e.headStyle ?? 'filled',
        text: {
            p: add(mul(add(elbow, shelfEnd), 0.5), mul(normal, e.height * 0.2)),
            height: e.height,
            text: e.text,
            angle: e.angle || 0,
            align: 'center',
        },
    };
}
function draw(e, highlight = false, ghost = false) {
    ctx.save();
    ctx.strokeStyle = ghost ? '#4ed9fe' : highlight ? '#64b5ff' : doc.layers[e.layer]?.color || '#ddd';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = highlight ? 2 : 1.15;
    if (ghost) ctx.setLineDash([6, 4]);
    if (e.vertices) {
        ctx.beginPath();
        path(e);
        ctx.stroke();
    } else if (e.kind === 'ellipse' || e.kind === 'spline') {
        ctx.beginPath();
        let ps = e.kind === 'ellipse' ? curvePoints(e) : splinePoints(e.points);
        ctx.moveTo(...screen(ps[0]));
        ps.slice(1).forEach((p) => ctx.lineTo(...screen(p)));
        ctx.stroke();
    } else if (e.kind === 'point') {
        let [x, y] = screen(e.p);
        ctx.beginPath();
        ctx.moveTo(x - 4, y);
        ctx.lineTo(x + 4, y);
        ctx.moveTo(x, y - 4);
        ctx.lineTo(x, y + 4);
        ctx.stroke();
    } else if (e.kind === 'text') textDraw(e);
    else if (e.kind === 'dimension') {
        const d = dimensionParts(e);
        d.lines.forEach((l) => strokeLine(...l));
        d.arrows.forEach(fillTriangle);
        textDraw(d.text);
    } else if (e.kind === 'leader') {
        const { lines, head, headStyle, text } = leaderDrawing(e);
        for (const [start, end] of lines) strokeLine(start, end);
        if (head.length) {
            const [tip, left, right] = head;
            if (headStyle === 'filled') fillTriangle(head);
            else if (headStyle === 'dot') {
                ctx.beginPath();
                ctx.arc(...screen(tip), (e.arrowWidth * zoom) / 2, 0, TAU);
                ctx.fill();
            } else if (headStyle !== 'none') {
                strokeLine(tip, left);
                strokeLine(tip, right);
                if (headStyle === 'closed') strokeLine(left, right);
            }
        }
        textDraw(text);
    } else if (e.kind === 'hatch') {
        ctx.beginPath();
        e.loops.forEach(path);
        if (e.solid) {
            ctx.globalAlpha = 0.35;
            ctx.fill('evenodd');
            ctx.globalAlpha = 1;
        } else {
            ctx.save();
            ctx.clip('evenodd');
            let [x0, y0, x1, y1] = bounds(e),
                cen = [(x0 + x1) / 2, (y0 + y1) / 2],
                r = Math.hypot(x1 - x0, y1 - y0) / 2,
                step = Math.max(e.spacing, 3 / zoom),
                u = rot([1, 0], e.angle || 0),
                n = rot(u, Math.PI / 2);
            for (let t = -r; t <= r; t += step) {
                let p = add(cen, mul(n, t));
                strokeLine(add(p, mul(u, -r)), add(p, mul(u, r)));
            }
            ctx.restore();
        }
        if (highlight) {
            ctx.beginPath();
            e.loops.forEach(path);
            ctx.stroke();
        }
    }
    if (highlight && mode === 'Select') {
        let ps = e.vertices ? e.vertices.map((v) => v.slice(0, 2)) : e.p ? [e.p] : e.points || [];
        ctx.fillStyle = '#64b5ff';
        for (let p of ps) {
            let [x, y] = screen(p);
            ctx.fillRect(x - 3, y - 3, 6, 6);
        }
    }
    ctx.restore();
}
function grid() {
    let step = lengthField('gridStep');
    if (!(step > 0 && Number.isFinite(step))) step = mmToModel(10);
    let display = step;
    while (display * zoom < 14) display *= 2;
    while (display * zoom > 100) display /= 2;
    ctx.strokeStyle = '#282d35';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = mod(ox, display * zoom); x < W; x += display * zoom) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
    }
    for (let y = mod(oy, display * zoom); y < H; y += display * zoom) {
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
    }
    ctx.stroke();
    ctx.strokeStyle = '#523d3d';
    ctx.beginPath();
    ctx.moveTo(0, oy);
    ctx.lineTo(W, oy);
    ctx.stroke();
    ctx.strokeStyle = '#365443';
    ctx.beginPath();
    ctx.moveTo(ox, 0);
    ctx.lineTo(ox, H);
    ctx.stroke();
}
function resize() {
    let r = cv.getBoundingClientRect(),
        d = devicePixelRatio || 1;
    if (!W) {
        ox = r.width / 2;
        oy = r.height / 2;
    }
    W = r.width;
    H = r.height;
    cv.width = Math.round(W * d);
    cv.height = Math.round(H * d);
    ctx.setTransform(d, 0, 0, d, 0, 0);
    render();
}
function fit() {
    let es = [...ents(), ...(imported?.references ?? [])].filter(visible);
    if (!es.length) {
        zoom = 4;
        ox = W / 2;
        oy = H / 2;
    } else {
        let [a, b, c, d] = unionBounds(es);
        zoom = clamp(Math.min((W - 100) / Math.max(c - a, 1), (H - 100) / Math.max(d - b, 1)), 0.0001, 5000);
        ox = W / 2 - ((a + c) / 2) * zoom;
        oy = H / 2 + ((b + d) / 2) * zoom;
    }
    render();
}
function snap(p) {
    if (
        ['Select', 'Hatch', 'Trim', 'Trim segment', 'Fillet', 'Chamfer'].includes(mode) ||
        (mode === 'Measure' && $('measure-kind').value !== 'distance') ||
        !snapEnabled.size
    ) {
        snapPoint = null;
        return p;
    }
    snapIndex ??= createSnapIndex(
        [
            ...ents().flatMap((entity) => {
                if (!['leader', 'dimension'].includes(entity.kind)) return [entity];
                const { lines } = entity.kind === 'leader' ? leaderDrawing(entity) : dimensionParts(entity);
                return lines
                    .filter(([a, b]) => dist(a, b) > G.TOL)
                    .map(([a, b]) => ({ ...segmentEntity(new G.Segment(a, b)), layer: entity.layer }));
            }),
            ...(imported?.references ?? []).filter(visible).flatMap((reference) => reference.snapShapes),
        ].filter(visible),
        splineEvaluator,
    );
    const step = lengthField('gridStep');
    snapPoint = snapAt(snapIndex, p, 10 / zoom, snapEnabled, pts, $('grid').checked ? step : 0);
    return snapPoint?.point ?? p;
}
function setSnap(kind) {
    if (kind === 'All') S.SNAP_KINDS.forEach((value) => snapEnabled.add(value));
    else if (kind === 'None') snapEnabled.clear();
    else if (!snapEnabled.delete(kind)) snapEnabled.add(kind);
    if ((kind === 'Grid' || kind === 'All') && snapEnabled.has('Grid')) $('grid').checked = true;
    for (const button of $('snap-tools').children) {
        const type = button.dataset.snap;
        if (!S.SNAP_KINDS.includes(type)) continue;
        const enabled = snapEnabled.has(type);
        button.classList.toggle('active', enabled);
        button.setAttribute('aria-pressed', String(enabled));
    }
    if (rawMouse) mouse = snap(rawMouse);
    render();
}
const tools = [
    [
        'Draw',
        [
            ['Line', 'line_2p'],
            ['Horizontal', 'line_horizontal'],
            ['Vertical', 'line_vertical'],
            ['Polyline', 'polylines_polyline'],
            ['Rectangle', 'line_rectangle'],
            ['Rectangle from center', 'line_rectangle_cen'],
            ['Regular polygon', 'line_polygon_cen_cor'],
            ['Circle', 'circle_center_radius'],
            ['Circle 2 points', 'circle_2_points'],
            ['Circle 3 points', 'circle_3_points'],
            ['Arc 3 points', 'arc_3_points'],
            ['Arc 2 points + R', 'arc_3_points'],
            ['Arc angles', 'arc_center_point_angle'],
            ['Ellipse', 'ellipse_center_3_points'],
            ['Spline', 'spline_points'],
            ['Point', 'points'],
            ['Tangent line', 'line_tangent_pc'],
            ['Parallel line', 'line_parallel_p'],
            ['Perpendicular line', 'line_perpendicular'],
        ],
    ],
    [
        'Modify',
        [
            ['Move', 'move_copy'],
            ['Rotate', 'rotate'],
            ['Scale', 'scale'],
            ['Mirror', 'mirror'],
            ['Offset', 'offset'],
            ['Trim', 'trim'],
            ['Trim segment', 'break_out_trim'],
            ['Break element', 'split'],
            ['Join', 'merge'],
            ['Fillet', 'fillet'],
            ['Chamfer', 'bevel'],
            ['Rectangular Array', 'array-rectangular'],
            ['Circular Array', 'array-circular'],
            ['Delete', 'delete'],
        ],
    ],
    [
        'Annotations',
        [
            ['Text', 'text'],
            ['Hatch', 'hatch'],
            ['Dimension', 'dim_aligned'],
            ['Horizontal dimension', 'dim_horizontal'],
            ['Vertical dimension', 'dim_horizontal'],
            ['Leader', 'arrow'],
            ['Measure', 'distance_point_to_point'],
        ],
    ],
];
const draws = new Set(tools[0][1].map((x) => x[0])),
    transforms = new Set(['Move', 'Rotate', 'Scale', 'Mirror', 'Rectangular Array', 'Circular Array']),
    triple = new Set([
        'Circle 3 points',
        'Arc 3 points',
        'Ellipse',
        'Dimension',
        'Horizontal dimension',
        'Vertical dimension',
    ]),
    variable = new Set(['Polyline', 'Spline']);
function params() {
    return new C.ConstructionParameters({
        value: val(),
        start_angle: val2(),
        sweep: Number($('sweep').value),
        count: nval(),
        side: Number($('arc-side').value),
    });
}
function construct(ps, closed = false) {
    if (mode === 'Point') return { kind: 'point', p: ps[0] };
    return fromSpec(C.geometry_spec(mode, ps, params(), closed));
}
function transform(e, f, k = 1, mir = false, theta = 0) {
    let a = clone(e);
    if (a.vertices) a.vertices = a.vertices.map((v) => [...f(v.slice(0, 2)), v[2] * (mir ? -1 : 1)]);
    if (a.kind === 'ellipse') {
        a.center = f(e.center);
        a.major = sub(f(add(e.center, e.major)), a.center);
    }
    if (a.points) a.points = a.points.map(f);
    if (a.p) a.p = f(a.p);
    if (a.a) a.a = f(a.a);
    if (a.b) a.b = f(a.b);
    if (a.textPosition) {
        const position = a.textPosition;
        a.textPosition = f(position);
        const direction = sub(f(add(position, rot([1, 0], a.textAngle || 0))), a.textPosition);
        a.textAngle = angle(direction);
    }
    if (a.loops) a.loops = a.loops.map((c) => transform(c, f, k, mir, theta));
    if (a.height) a.height *= k;
    if (a.spacing) a.spacing *= k;
    if (a.arrowLength) a.arrowLength *= k;
    if (a.arrowSize) a.arrowSize *= k;
    if (a.arrowWidth) a.arrowWidth *= k;
    if (a.width) a.width *= k;
    if (a.kind === 'text' || a.kind === 'hatch' || a.kind === 'leader') {
        let v = rot([1, 0], e.angle || 0);
        a.angle = angle(sub(f(add([0, 0], v)), f([0, 0])));
    }
    if (a.kind === 'dimension' && theta !== 0) a.dim = 'aligned';
    return a;
}
function transformation(ps) {
    let [a, b, c] = ps;
    if (mode === 'Move') return { f: (p) => add(p, sub(b, a)) };
    if (mode === 'Rotate') {
        let t = ps.length >= 3 ? angle(sub(c, a)) - angle(sub(b, a)) : radians(val());
        return { f: (p) => add(a, rot(sub(p, a), t)), theta: t };
    }
    if (mode === 'Scale') {
        let k = ps.length >= 3 ? dist(a, c) / dist(a, b) : val();
        if (!(k > 0 && Number.isFinite(k))) throw Error('Scale factor must be positive');
        return { f: (p) => add(a, mul(sub(p, a), k)), k };
    }
    if (mode === 'Mirror') {
        let u = unit(sub(b, a));
        return { f: (p) => add(a, sub(mul(u, 2 * dot(sub(p, a), u)), sub(p, a))), mir: true, theta: 1 };
    }
}
function transformed(ps) {
    let t = transformation(ps);
    return sel().map((e) => transform(e, t.f, t.k, t.mir, t.theta));
}
function applyTransform(ps) {
    let a = transformed(ps);
    if (!a.length) throw Error('Select entities first');
    change(() => {
        if (cp()) {
            selected.clear();
            a.forEach((e) => selected.add(put(e, e.layer).id));
        } else a.forEach((e) => Object.assign(get(e.id), e));
    });
    finish('Transformation complete');
}
function finish(t) {
    pts = [];
    picks = [];
    tell(t || promptFor());
    render();
}
function cancel() {
    if ($('text-dialog').open) $('text-dialog').close();
    if ($('tolerance-dialog').open) $('tolerance-dialog').close();
    textDraft = undefined;
    mode = 'Select';
    pts = [];
    picks = [];
    drag = null;
    updateTool();
    render();
}
function promptFor() {
    if (mode === 'Select')
        return $('mode') ? 'Select entities. Drag left to right: window; right to left: crossing.' : '';
    if (transforms.has(mode) && !sel().length) return 'Select entities, then press Enter or click the command again.';
    if (mode === 'Join') return 'Select connected entities and press Enter.';
    if (mode === 'Trim') return picks.length ? 'Pick the cutting segment.' : 'Pick the segment on the side to KEEP.';
    if (mode === 'Trim segment') return 'Click the portion to remove; all other visible curves act as cutters.';
    if (['Fillet', 'Chamfer'].includes(mode))
        return picks.length ? 'Pick the second kept segment.' : 'Pick the first kept segment.';
    if (mode === 'Offset') return 'Pick a curve, then the offset side. Set distance in Value.';
    if (mode === 'Hatch') return 'Click inside a closed boundary. Set spacing and angle.';
    if (mode === 'Text')
        return pts.length ? 'Pick the opposite corner of the text area.' : 'Pick the first corner of the text area.';
    if (mode === 'Leader')
        return ['Pick the arrow tip.', 'Pick the elbow.', 'Pick the shelf end.'][Math.min(pts.length, 2)];
    if (mode === 'Measure' && $('measure-kind').value !== 'distance') return 'Pick an object to measure.';
    if (mode === 'Circular Array') return 'Pick or enter the center, then finish the array.';
    if (mode === 'Rectangular Array') return 'Set the spacing or pick two points, then finish the array.';
    if (mode === 'Break element') return 'Pick a segment at the break point.';
    if (['Parallel line', 'Perpendicular line', 'Tangent line'].includes(mode))
        return picks.length ? 'Pick insertion point.' : 'Pick the reference curve.';
    if (variable.has(mode)) return 'Pick points; Enter finishes, C closes a polyline.';
    if (mode === 'Move' || mode === 'Mirror')
        return pts.length ? 'Pick destination / axis end.' : 'Pick base point / axis start.';
    if (mode === 'Rotate' || mode === 'Scale')
        return !pts.length
            ? 'Pick center.'
            : pts.length === 1
              ? 'Pick reference point, or Enter uses numeric Value.'
              : 'Pick new direction / distance.';
    return `Pick point ${pts.length + 1}${triple.has(mode) ? ' of 3' : ''}.`;
}
function updateTool() {
    document.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    const indicator = $('mode');
    if (indicator) indicator.textContent = mode;
    else $('coordinate-field').hidden = mode === 'Select';
    const parameterModes = {
        'value-field': [
            'Rotate',
            'Scale',
            'Fillet',
            'Chamfer',
            'Hatch',
            'Offset',
            'Arc angles',
            'Arc 2 points + R',
            'Tangent line',
            'Parallel line',
            'Perpendicular line',
            'Dimension',
            'Horizontal dimension',
            'Vertical dimension',
        ],
        'angle-field': ['Hatch', 'Arc angles'],
        'sweep-field': ['Arc angles', 'Circular Array'],
        'count-field': ['Rectangular Array', 'Circular Array', 'Regular polygon'],
        'rows-field': ['Rectangular Array'],
        'spacing-x-field': ['Rectangular Array'],
        'spacing-y-field': ['Rectangular Array'],
        'center-x-field': ['Circular Array'],
        'center-y-field': ['Circular Array'],
        'measure-kind-field': ['Measure'],
        'arc-side-field': ['Arc 2 points + R'],
        'offset-corner-field': ['Offset'],
        'copy-field': ['Move', 'Rotate', 'Scale', 'Mirror', 'Offset'],
        'solid-field': ['Hatch'],
        'trim-both-field': ['Trim'],
        'rotate-items-field': ['Circular Array'],
        closePoly: ['Polyline'],
        'tolerance-setup': ['Dimension', 'Horizontal dimension', 'Vertical dimension'],
        apply: ['Polyline', 'Spline', 'Join', 'Rotate', 'Scale', 'Rectangular Array', 'Circular Array'],
    };
    for (const [id, modes] of Object.entries(parameterModes)) $(id).hidden = !modes.includes(mode);
    $('count-label').textContent =
        mode === 'Rectangular Array' ? 'Columns' : mode === 'Regular polygon' ? 'Sides' : 'Count';
    $('count').min = mode === 'Regular polygon' ? '3' : mode === 'Rectangular Array' ? '1' : '2';
    $('valueLabel').textContent =
        mode === 'Scale'
            ? 'Factor'
            : mode === 'Rotate'
              ? 'Angle'
              : mode === 'Fillet'
                ? 'Radius'
                : mode === 'Chamfer'
                  ? 'Distance'
                  : mode.includes('dimension') || mode === 'Dimension'
                    ? 'Text height'
                    : mode === 'Hatch'
                      ? 'Spacing'
                      : mode === 'Offset'
                        ? 'Distance'
                        : mode === 'Arc angles' || mode === 'Arc 2 points + R'
                          ? 'Radius'
                          : 'Length';
    tell(promptFor());
}
function activate(m) {
    if (m === 'Delete') {
        if (sel().length) change(() => remove(sel().map((e) => e.id)));
        return;
    }
    if (m === 'Join' && sel().length >= 2) {
        doJoin();
        return;
    }
    if (mode !== m) {
        mode = m;
        pts = [];
        picks = [];
        if (m === 'Dimension' || m.includes('dimension')) {
            setLengthField('value', mmToModel(dimensionDefaults.height));
            dimensionOptions = undefined;
        }
        if (
            [
                'Offset',
                'Fillet',
                'Chamfer',
                'Tangent line',
                'Parallel line',
                'Perpendicular line',
                'Arc angles',
                'Arc 2 points + R',
            ].includes(m)
        )
            setLengthField('value', mmToModel(5));
        if (m === 'Scale') $('value').value = 2;
        if (m === 'Rotate') $('value').value = 45;
        if (m === 'Circular Array') $('sweep').value = 360;
        if (['Move', 'Rotate', 'Scale', 'Mirror', 'Offset'].includes(m))
            $('copy').checked = m === 'Mirror' || m === 'Offset';
        if (m === 'Hatch') {
            setLengthField('value', mmToModel(3));
            $('value2').value = 45;
        }
    }
    updateTool();
    render();
}
function doJoin() {
    const es = sel();
    if (es.length < 2 || es.some((e) => !e.vertices || e.closed)) throw Error('Select at least two open curves');
    if (new Set(es.map((e) => e.layer.toLowerCase())).size !== 1)
        throw Error('Join requires objects on the same layer');
    const { contours, junctions, dropped } = G.build_chains(es.flatMap(segs));
    if (junctions.length || dropped) throw Error('Select one chain without branches or zero-length segments');
    const joined =
        contours.length === 2 && contours.every((c) => !c.closed)
            ? G.join_open_corner(...contours)
            : contours.length === 1
              ? contours[0]
              : undefined;
    if (!joined) throw Error('Select one connected chain or two open chains meeting at a corner');
    change(() => {
        remove(es.map((e) => e.id));
        put(ce(joined), es[0].layer);
    });
    finish('Joined');
}
function splitReplace(h, parts, replacements = new Map([[h.i, parts]])) {
    let cs = G.replace_contour_segments(contour(h.e), replacements);
    remove([h.e.id]);
    cs.forEach((c) =>
        put(
            ce(c, c.segment_count === 1 ? (Math.abs(c.vertices[0][2]) > 1e-12 ? 'arc' : 'line') : 'polyline'),
            h.e.layer,
        ),
    );
}
function retained(s, a, b) {
    let t0 = G.segment_parameter(s, a),
        t1 = G.segment_parameter(s, b);
    if (Math.abs(t0 - t1) < 1e-8) throw Error('Zero-length result');
    if (!s.bulge) return t0 < t1 ? new G.Segment(a, b) : new G.Segment(b, a);
    return G.segment_slice(s, Math.min(t0, t1), Math.max(t0, t1));
}
function corner(h, j) {
    if (h.e.id === j.e.id) {
        if (h.i === j.i) throw Error('Pick two different segments');
    }
    let k = G.corner_between_lines(h.s, j.s, h.p, j.p, val(), { fillet: mode === 'Fillet' }),
        a = retained(h.s, ...k.first),
        b = retained(j.s, ...k.second),
        c = G.corner_connector(k);
    change(() => {
        if (h.e.id === j.e.id) {
            let es = [...contour(h.e).segments()],
                n = es.length;
            let i = h.i,
                l = j.i;
            const next = (index) => (h.e.closed ? (index + 1) % n : index + 1);
            if (next(i) !== l && next(l) !== i) throw Error('Select adjacent contour segments');
            if (next(l) === i) {
                [i, l] = [l, i];
                [a, b] = [b, a];
                c = c.flipped();
            }
            if (dist(a.end, c.start) > dist(a.end, c.end)) c = c.flipped();
            if (dist(a.end, c.start) > 1e-5 || dist(c.end, b.start) > 1e-5)
                throw Error('Pick the sides away from the corner');
            es[i] = a;
            es[l] = b;
            es.splice(i + 1, 0, c);
            if (l === 0 && i === n - 1) {
                /* connector closes the contour */
            }
            let cc = new G.Contour(
                [...es.map((s) => [...s.start, s.bulge]), ...(!h.e.closed ? [[...es.at(-1).end, 0]] : [])],
                h.e.closed,
            );
            Object.assign(h.e, ce(cc));
        } else {
            splitReplace(h, [a]);
            splitReplace(j, [b]);
            put(segmentEntity(c), h.e.layer);
        }
    });
}
function pointIn(ps, p) {
    let inside = false;
    for (let i = 0, j = ps.length - 1; i < ps.length; j = i++) {
        let a = ps[i],
            b = ps[j];
        if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0])
            inside = !inside;
    }
    return inside;
}
function hatchAt(p) {
    const loops = hatchRegion(ents().filter(visible).flatMap(segs), p);
    let spacing = val();
    if (!(spacing > 0)) throw Error('Spacing must be positive');
    change(() =>
        put({
            kind: 'hatch',
            loops: loops.map((contour) => ce(contour)),
            spacing,
            angle: radians(val2()),
            solid: $('solid').checked,
        }),
    );
    finish('Hatch created');
}
function* arrayCopies(es, cursor) {
    if (!es.length) throw Error('Select entities');
    const count = nval();
    if (mode === 'Circular Array') {
        const pivot = cursor ?? [lengthField('center-x'), lengthField('center-y')];
        if (!pivot.every(Number.isFinite)) throw Error('Enter a finite array center');
        const rotateItems = $('rotate-items').checked;
        const [x0, y0, x1, y1] = unionBounds(es);
        const center = [(x0 + x1) / 2, (y0 + y1) / 2];
        for (const angle of circularArrayAngles(count, numberField('sweep'), es.length)) {
            const theta = radians(angle);
            const rotate = (point) => add(pivot, rot(sub(point, pivot), theta));
            const displacement = sub(rotate(center), center);
            for (const entity of es)
                yield transform(
                    entity,
                    rotateItems ? rotate : (point) => add(point, displacement),
                    1,
                    false,
                    rotateItems ? theta : 0,
                );
        }
    } else {
        const [dx, dy] =
            cursor && pts.length ? sub(cursor, pts[0]) : [lengthField('spacing-x'), lengthField('spacing-y')];
        const offsets = rectangularArrayOffsets(numberField('rows'), count, dx, dy, es.length);
        for (const offset of offsets) for (const entity of es) yield transform(entity, (point) => add(point, offset));
    }
}
function numberField(id) {
    const value = String($(id).value).trim();
    return value ? Number(value) : NaN;
}
function applyArray() {
    if (mode === 'Rectangular Array' && pts.length) throw Error('Pick the second spacing point');
    const copies = [...arrayCopies(sel())];
    change(() => copies.forEach((entity) => put(entity, entity.layer)));
    cancel();
    finish('Array created');
}
function measureObject(entity, kind) {
    if (!entity) throw Error('Pick an object to measure');
    const shape = entity.vertices ? contour(entity) : undefined;
    if (kind === 'area') {
        const area =
            entity.kind === 'ellipse'
                ? Math.PI * mag(entity.major) ** 2 * entity.ratio
                : shape?.closed
                  ? Math.abs(shape.signed_area())
                  : undefined;
        if (area === undefined) throw Error('Area requires a closed contour');
        return `Area ${lengthText(area, 2)} ${displayUnit}²`;
    }
    if (entity.kind === 'circle' || entity.kind === 'arc') {
        const [edge] = shape.segments();
        const radius = G.arc_from_bulge(edge.start, edge.end, edge.bulge).radius;
        const diameter = `Diameter ${lengthText(radius * 2)} ${displayUnit}`;
        return kind === 'diameter'
            ? diameter
            : `Radius ${lengthText(radius)} ${displayUnit} | ${diameter} | Length ${lengthText(shape.length())} ${displayUnit}`;
    }
    if (kind === 'diameter') throw Error('Diameter requires a circle or arc');
    if (entity.kind === 'line') {
        const [edge] = shape.segments();
        return `Length ${lengthText(shape.length())} ${displayUnit} | Angle ${fmt(degrees(angle(sub(edge.end, edge.start))))} deg`;
    }
    if (shape) return `Length ${lengthText(shape.length())} ${displayUnit} | ${shape.closed ? 'Closed' : 'Open'}`;
    if (entity.kind === 'point') return `X ${lengthText(entity.p[0])} | Y ${lengthText(entity.p[1])} ${displayUnit}`;
    throw Error('This object has no supported measurement');
}
function openText(draft) {
    textDraft = draft;
    const leader = draft.kind === 'leader';
    const title = leader ? 'Leader' : 'Text';
    $('text-title').textContent = draft.id ? 'Edit ' + title : title;
    $('text-insert').textContent = draft.id ? 'Apply' : 'Insert';
    $('text-dialog-error').textContent = '';
    $('text-content').value = draft.text ?? '';
    $('text-content').setCustomValidity('');
    setLengthField('text-height', draft.height ?? mmToModel(5));
    $('text-angle').value = degrees(draft.angle ?? 0);
    $('text-alignment').value = draft.align ?? 'left';
    $('text-rotation-field').hidden = $('text-alignment-field').hidden = leader;
    $('leader-fields').hidden = !leader;
    $('leader-head').value = draft.headStyle ?? leaderDefaults.headStyle;
    setLengthField('leader-length', draft.arrowLength ?? mmToModel(leaderDefaults.arrowLength));
    setLengthField('leader-width', draft.arrowWidth ?? mmToModel(leaderDefaults.arrowWidth));
    $('text-dialog').showModal();
    $('text-content').focus();
    if (leader) $('text-content').select();
    render();
}
function updateToleranceFields() {
    const format = $('tolerance-format').value;
    $('tolerance-upper-field').hidden = format === 'none';
    $('tolerance-lower-field').hidden = format === 'symmetric' || format === 'none';
    $('tolerance-upper-label').textContent =
        (format === 'symmetric' ? 'Deviation' : 'Upper deviation') + ' (' + displayUnit + ')';
    $('tolerance-error').textContent = '';
}
function openTolerance(entity) {
    toleranceTarget = entity?.id;
    const { format, upper, lower } = (entity ? entity.tolerance : dimensionOptions) ?? dimensionTolerance('none');
    $('tolerance-format').value = format;
    setLengthField('tolerance-upper', upper / dimensionFactor(entity));
    setLengthField('tolerance-lower', lower / dimensionFactor(entity));
    updateToleranceFields();
    $('tolerance-dialog').showModal();
    $('tolerance-format').focus();
}
$('tolerance-setup').onclick = () => openTolerance();
$('tolerance-format').onchange = updateToleranceFields;
$('tolerance-cancel').onclick = () => $('tolerance-dialog').close();
$('tolerance-form').onsubmit = (event) => {
    event.preventDefault();
    try {
        const entity = toleranceTarget ? get(toleranceTarget) : undefined;
        const factor = dimensionFactor(entity);
        const tolerance = dimensionTolerance(
            $('tolerance-format').value,
            lengthField('tolerance-upper') * factor,
            lengthField('tolerance-lower') * factor,
        );
        if (toleranceTarget) {
            if (!entity || !editable(entity)) throw Error('Layer is locked');
            change(() => (entity.tolerance = tolerance));
        } else {
            dimensionOptions = tolerance;
            render();
        }
        $('tolerance-dialog').close();
        tell(toleranceTarget ? 'Dimension tolerance updated' : 'Dimension tolerance set');
    } catch (error) {
        $('tolerance-error').textContent = error.message;
    }
};
function closeText() {
    cancel();
    cv.focus();
}
$('text-cancel').onclick = closeText;
$('text-dialog').addEventListener('cancel', (event) => {
    event.preventDefault();
    closeText();
});
$('text-content').addEventListener('input', () => $('text-content').setCustomValidity(''));
$('text-form').addEventListener('input', () => {
    if (textDraft?.kind === 'leader') render();
});
$('text-form').addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
        event.preventDefault();
        $('text-form').requestSubmit();
    }
});
$('text-form').onsubmit = (event) => {
    event.preventDefault();
    if (!textDraft) return;
    const text = $('text-content').value;
    if (!text.trim()) {
        $('text-content').setCustomValidity('Enter text.');
        $('text-content').reportValidity();
        return;
    }
    const height = lengthField('text-height');
    const angle = radians(Number($('text-angle').value));
    const align = $('text-alignment').value;
    const { p, width, id, kind } = textDraft;
    try {
        const leader = kind === 'leader';
        const arrow = {
            arrowLength: lengthField('leader-length'),
            arrowWidth: lengthField('leader-width'),
            headStyle: $('leader-head').value,
        };
        if (leader) {
            if (!Number.isFinite(height) || height <= 0) throw Error('Use a positive text height');
            leaderParts(textDraft.points, arrow.arrowLength, arrow.arrowWidth);
        }
        change(() => {
            if (id) {
                const entity = get(id);
                if (!editable(entity)) throw Error('Layer is locked');
                if (leader) Object.assign(entity, { height, text, ...arrow });
                else {
                    Object.assign(entity, { height, angle, align });
                    if (entity.text !== text) Object.assign(entity, { text, rawText: undefined });
                }
            } else if (leader) {
                put({ kind, points: textDraft.points, height, text, ...arrow });
            } else {
                put({ kind: 'text', p, width, text, height, angle, align, top: true });
            }
        });
        closeText();
        tell((leader ? 'Leader' : 'Text') + (id ? ' updated' : ' created'));
    } catch (error) {
        $('text-dialog-error').textContent = error.message;
    }
};
function pick(p, raw = p) {
    try {
        if (transforms.has(mode) && !sel().length) {
            let h = hit(raw);
            if (h && editable(h.e)) {
                selected.add(h.e.id);
                refresh();
                tell(promptFor());
            }
            return;
        }
        if (mode === 'Join') {
            let h = hit(raw);
            if (h && editable(h.e)) {
                selected.add(h.e.id);
                refresh();
            }
            return;
        }
        if (mode === 'Text') {
            if (!pts.length) {
                pts.push(p);
                tell(promptFor());
                render();
            } else {
                const area = textArea(pts[0], p);
                if (area.width < 1e-8 || area.boxHeight < 1e-8)
                    throw Error('Pick two opposite corners of the text area');
                openText(area);
            }
            return;
        }
        if (mode === 'Leader') {
            if (pts.length < 2) {
                if (pts.length && dist(pts[0], p) < 1e-9) throw Error('Pick an elbow distinct from the arrow tip');
                pts.push(p);
                tell(promptFor());
                render();
            } else {
                safe(() =>
                    openText({ ...leaderSizes(), kind: 'leader', points: leaderPlacement(...pts, p), text: 'A' }),
                );
            }
            return;
        }
        if (mode === 'Hatch') {
            hatchAt(raw);
            return;
        }
        if (mode === 'Measure' && $('measure-kind').value !== 'distance') {
            finish(measureObject(hit(raw)?.e, $('measure-kind').value));
            return;
        }
        if (
            [
                'Trim',
                'Trim segment',
                'Break element',
                'Fillet',
                'Chamfer',
                'Offset',
                'Parallel line',
                'Perpendicular line',
                'Tangent line',
            ].includes(mode)
        ) {
            if (mode === 'Offset' && picks.length) {
                let h = picks[0],
                    c = contour(h.e),
                    s = h.s,
                    t = G.segment_tangent(s),
                    side = cross(t, sub(raw, h.p)) >= 0 ? 'left' : 'right',
                    d = G.signed_distance(c, val(), side);
                let circ = G.circle_geometry(c);
                let o;
                if (circ) {
                    let r = circ[1] - d * (c.orientation === 'ccw' ? 1 : -1);
                    if (r <= 1e-6) throw Error('Offset radius collapses');
                    o = makeCircle(circ[0], r);
                } else {
                    for (let s of c.segments())
                        if (
                            Math.abs(s.bulge) > 1e-12 &&
                            G.arc_from_bulge(s.start, s.end, s.bulge).radius <= Math.sign(s.bulge) * d
                        )
                            throw Error('Offset collapses an arc');
                    const offset = G.raw_cut_offset(c, d, $('offset-corner').value);
                    if (c.closed && offset.orientation !== c.orientation) throw Error('Offset collapses the contour');
                    o = ce(offset);
                }
                change(() => {
                    if (!cp()) remove([h.e.id]);
                    put(o, h.e.layer);
                });
                finish('Offset created');
                return;
            }
            if (['Parallel line', 'Perpendicular line', 'Tangent line'].includes(mode) && picks.length) {
                let h = picks[0];
                if (mode === 'Tangent line' && Math.abs(h.s.bulge) < 1e-12)
                    throw Error('Select a circle or circular arc');
                if (mode !== 'Tangent line' && Math.abs(h.s.bulge) > 1e-12) throw Error('Select a straight segment');
                let a = Math.abs(h.s.bulge) > 1e-12 ? G.arc_from_bulge(h.s.start, h.s.end, h.s.bulge) : null;
                let ps = C.reference_line_points(mode, p, val(), {
                    direction: sub(h.s.end, h.s.start),
                    center: a?.center,
                    radius: a?.radius,
                });
                if (!ps) throw Error('Invalid reference');
                change(() => put(segmentEntity(new G.Segment(...ps))));
                finish('Line created');
                return;
            }
            let h = hit(raw, true);
            if (!h || !editable(h.e)) throw Error('Pick an editable curve');
            if (mode === 'Break element') {
                const breakPoint = nearestSeg(h.s, p);
                change(() => {
                    let cs = G.break_contour(contour(h.e), h.i, breakPoint);
                    remove([h.e.id]);
                    cs.forEach((c) => put(ce(c), h.e.layer));
                });
                finish('Broken');
                return;
            }
            if (mode === 'Trim segment') {
                const cutters = ents()
                    .filter(visible)
                    .flatMap((entity) => segs(entity).filter((_, index) => entity.id !== h.e.id || index !== h.i));
                let a = G.remove_segment_interval(h.s, cutters, h.p);
                change(() => splitReplace(h, a));
                finish('Trimmed');
                return;
            }
            if (!picks.length) {
                picks = [h];
                tell(promptFor());
                render();
                return;
            }
            let a = picks[0];
            if (mode === 'Trim') {
                if (a.e.id === h.e.id && a.i === h.i) throw Error('Pick a different cutting segment');
                const first = G.trim_segment_to_segment(a.s, h.s, a.p);
                const second = $('trim-both').checked ? G.trim_segment_to_segment(h.s, a.s, h.p) : undefined;
                change(() => {
                    if (second && a.e.id === h.e.id)
                        splitReplace(
                            a,
                            [],
                            new Map([
                                [a.i, [first]],
                                [h.i, [second]],
                            ]),
                        );
                    else {
                        splitReplace(a, [first]);
                        if (second) splitReplace(h, [second]);
                    }
                });
                finish('Trimmed');
                return;
            }
            corner(a, h);
            finish(mode + ' complete');
            return;
        }
        pts.push(p);
        if (mode === 'Measure' && pts.length === 2) {
            let d = sub(pts[1], pts[0]);
            finish(`Distance ${lengthText(mag(d))} ${displayUnit} | ΔX ${lengthText(d[0])} | ΔY ${lengthText(d[1])}`);
            return;
        }
        if (mode === 'Circular Array') {
            setLengthField('center-x', p[0]);
            setLengthField('center-y', p[1]);
            finish('Array center set. Finish applies the array.');
            return;
        }
        if (mode === 'Rectangular Array' && pts.length === 2) {
            const [dx, dy] = sub(pts[1], pts[0]);
            setLengthField('spacing-x', dx);
            setLengthField('spacing-y', dy);
            finish('Array spacing set. Finish applies the array.');
            return;
        }
        if (transforms.has(mode)) {
            if (
                ((mode === 'Move' || mode === 'Mirror') && pts.length === 2) ||
                ((mode === 'Rotate' || mode === 'Scale') && pts.length === 3)
            )
                applyTransform(pts);
            else tell(promptFor());
            render();
            return;
        }
        if (mode === 'Dimension' || mode.includes('dimension')) {
            if (pts.length === 3) {
                let [a, b, p] = pts;
                const dim =
                    mode === 'Horizontal dimension'
                        ? 'horizontal'
                        : mode === 'Vertical dimension'
                          ? 'vertical'
                          : 'aligned';
                const length =
                    dim === 'horizontal'
                        ? Math.abs(b[0] - a[0])
                        : dim === 'vertical'
                          ? Math.abs(b[1] - a[1])
                          : dist(a, b);
                if (length < 1e-8 || !Number.isFinite(val()) || val() <= 0) {
                    if (length < 1e-8) pts = [a];
                    else pts.pop();
                    throw Error('Pick two distinct dimension points and use a positive text height');
                }
                change(() =>
                    put({
                        ...dimensionFields(),
                        kind: 'dimension',
                        a,
                        b,
                        p,
                        dim,
                    }),
                );
                finish('Dimension created');
            } else tell(promptFor());
            render();
            return;
        }
        if (variable.has(mode)) {
            tell(promptFor());
            render();
            return;
        }
        if (mode === 'Point' || mode === 'Arc angles' || pts.length === (triple.has(mode) ? 3 : 2)) {
            let e = construct(pts);
            change(() => put(e));
            finish(mode + ' created');
        } else {
            tell(promptFor());
            render();
        }
    } catch (e) {
        tell(e.message, true);
        if (pts.length > 1) pts.pop();
        render();
    }
}
function complete(closed = false) {
    try {
        if (mode === 'Rectangular Array' || mode === 'Circular Array') {
            applyArray();
            return;
        }
        if (mode === 'Join') {
            doJoin();
            return;
        }
        if ((mode === 'Rotate' || mode === 'Scale') && pts.length === 1) {
            applyTransform(pts);
            return;
        }
        if (variable.has(mode)) {
            const entity = construct(pts, closed);
            change(() => put(entity));
            finish(mode + ' created');
            return;
        }
        if (!sel().length) tell(promptFor());
        else tell('Selection ready');
    } catch (e) {
        tell(e.message, true);
    }
}
function preview() {
    if (mode === 'Leader' && pts.length && (textDraft || mouse)) {
        try {
            const end = pts.length === 1 ? add(mouse, [mmToModel(20), 0]) : mouse;
            const points = textDraft?.points ?? leaderPlacement(pts[0], pts[1] ?? mouse, end);
            const leader = { ...leaderSizes(), kind: 'leader', points, text: 'A' };
            if (textDraft)
                Object.assign(leader, {
                    text: $('text-content').value,
                    headStyle: $('leader-head').value,
                    height: lengthField('text-height'),
                    arrowLength: lengthField('leader-length'),
                    arrowWidth: lengthField('leader-width'),
                });
            if (leader.height > 0) draw(leader, false, true);
        } catch {
            // The pointer can temporarily coincide with the last point.
        }
        return;
    }
    if (mode === 'Rectangular Array' || mode === 'Circular Array') {
        try {
            for (const entity of arrayCopies(sel(), mode === 'Rectangular Array' ? mouse : undefined))
                draw(entity, false, true);
        } catch {
            // Partial or invalid input has no preview.
        }
        return;
    }
    if (mode === 'Text' && pts.length && (textDraft || mouse)) {
        const { p, width, boxHeight } = textDraft ?? textArea(pts[0], mouse);
        ctx.save();
        ctx.strokeStyle = '#4ed9fe';
        ctx.setLineDash([6, 4]);
        ctx.strokeRect(...screen(p), width * zoom, boxHeight * zoom);
        ctx.restore();
        return;
    }
    if (!mouse) return;
    try {
        if (transforms.has(mode) && pts.length && sel().length && !mode.includes('Array')) {
            if (mode === 'Move' || mode === 'Mirror' || ((mode === 'Rotate' || mode === 'Scale') && pts.length === 2))
                transformed([...pts, mouse]).forEach((e) => draw(e, false, true));
            else if (mode === 'Rotate' || mode === 'Scale') transformed(pts).forEach((e) => draw(e, false, true));
            return;
        }
        if (
            draws.has(mode) &&
            pts.length &&
            !['Point', 'Arc angles', 'Parallel line', 'Perpendicular line', 'Tangent line'].includes(mode)
        ) {
            if ((mode === 'Spline' && pts.length < 3) || (triple.has(mode) && pts.length < 2)) {
                ctx.strokeStyle = '#58b6df';
                for (let i = 1; i < pts.length; i++) strokeLine(pts[i - 1], pts[i]);
                strokeLine(pts.at(-1), mouse);
            } else draw(construct([...pts, mouse]), false, true);
        }
        if (mode.includes('dimension') || mode === 'Dimension') {
            if (pts.length === 2)
                draw(
                    {
                        ...dimensionFields(),
                        kind: 'dimension',
                        a: pts[0],
                        b: pts[1],
                        p: mouse,
                        dim:
                            mode === 'Horizontal dimension'
                                ? 'horizontal'
                                : mode === 'Vertical dimension'
                                  ? 'vertical'
                                  : 'aligned',
                    },
                    false,
                    true,
                );
            else if (pts.length === 1) {
                ctx.strokeStyle = '#58b6df';
                strokeLine(pts[0], mouse);
            }
        }
        if (picks.length) {
            ctx.strokeStyle = '#ffd064';
            ctx.lineWidth = 3;
            let h = picks[0];
            draw(segmentEntity(h.s), true, true);
        }
    } catch {}
}
function render() {
    if (!W) return;
    const drawn = nativeDrawing.sync(doc, selected, { width: W, height: H, ox, oy, zoom });
    ctx.clearRect(0, 0, W, H);
    if (!drawn) {
        ctx.fillStyle = '#171b22';
        ctx.fillRect(0, 0, W, H);
    }
    if ($('grid').checked) {
        ctx.save();
        if (drawn) ctx.globalAlpha = 0.35;
        grid();
        ctx.restore();
    }
    for (const reference of drawn ? [] : (imported?.references ?? [])) {
        if (!visible(reference)) continue;
        ctx.strokeStyle = ctx.fillStyle = doc.layers[reference.layer]?.color ?? '#e4e6eb';
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (const points of reference.paths) {
            if (!points.length) continue;
            ctx.moveTo(...screen(points[0]));
            for (let index = 1; index < points.length; index += 1) ctx.lineTo(...screen(points[index]));
        }
        ctx.stroke();
        for (const text of reference.texts) textDraw(text);
    }
    for (let e of ents()) if (visible(e) && !drawn?.has(e.id)) draw(e, selected.has(e.id));
    preview();
    if (drag?.type === 'window') {
        let [x, y] = drag.start,
            [a, b] = drag.end;
        ctx.fillStyle = a >= x ? '#408ad32a' : '#48bc642a';
        ctx.strokeStyle = a >= x ? '#489eea' : '#6add87';
        ctx.setLineDash(a >= x ? [] : [5, 3]);
        ctx.fillRect(x, y, a - x, b - y);
        ctx.strokeRect(x, y, a - x, b - y);
        ctx.setLineDash([]);
    }
    if (mouse) {
        let [x, y] = screen(mouse);
        ctx.strokeStyle = '#7d8897';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x - 12, y);
        ctx.lineTo(x + 12, y);
        ctx.moveTo(x, y - 12);
        ctx.lineTo(x, y + 12);
        ctx.stroke();
        if (snapPoint) {
            ctx.strokeStyle = '#ffce55';
            ctx.strokeRect(x - 5, y - 5, 10, 10);
            ctx.font = '11px Arial';
            ctx.fillStyle = '#ffce55';
            ctx.fillText(snapPoint.kind, x + 10, y - 9);
        }
    }
}
function rectIntersects(e, b) {
    let z = bounds(e);
    if (z[2] < b[0] || z[0] > b[2] || z[3] < b[1] || z[1] > b[3]) return false;
    let inside = (p) => p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3];
    let corners = [
            [b[0], b[1]],
            [b[2], b[1]],
            [b[2], b[3]],
            [b[0], b[3]],
        ],
        edges = corners.map((a, i) => new G.Segment(a, corners[(i + 1) % 4]));
    if (e.vertices)
        return (
            e.vertices.some((v) => inside(v)) ||
            segs(e).some((s) => edges.some((t) => G.segment_intersections(s, t).length))
        );
    return outlines(e).some(
        (ps) =>
            ps.some(inside) ||
            ps
                .slice(1)
                .some((p, i) => edges.some((s) => G.line_intersection(ps[i], p, s.start, s.end, { finite: true }))),
    );
}
cv.addEventListener('pointerdown', (e) => {
    cv.focus();
    let p = canvasPt(e);
    if (e.button === 1 || e.button === 2) {
        drag = { type: 'pan', start: p, origin: [ox, oy] };
        cv.setPointerCapture(e.pointerId);
        e.preventDefault();
        return;
    }
    if (e.button !== 0) return;
    if (mode === 'Select' || (transforms.has(mode) && !sel().length) || mode === 'Join') {
        drag = { type: 'window', start: p, end: p, add: e.shiftKey || e.ctrlKey, subtract: e.altKey };
        cv.setPointerCapture(e.pointerId);
        return;
    }
    let q = world(p);
    pick(snap(q), q);
});
cv.addEventListener('pointermove', (e) => {
    let p = canvasPt(e);
    if (drag?.type === 'pan') {
        ox = drag.origin[0] + p[0] - drag.start[0];
        oy = drag.origin[1] + p[1] - drag.start[1];
    }
    if (drag?.type === 'window') drag.end = p;
    rawMouse = world(p);
    mouse = snap(rawMouse);
    updateCoordinates(mouse);
    render();
});
cv.addEventListener('pointerup', (e) => {
    if (!drag) return;
    let d = drag,
        p = canvasPt(e);
    drag = null;
    if (d.type === 'window') {
        if (!d.add && !d.subtract && mode !== 'Join') selected.clear();
        if (dist(d.start, p) < 4) {
            let h = hit(world(p));
            if (h) {
                if (d.subtract || (d.add && selected.has(h.e.id))) selected.delete(h.e.id);
                else selected.add(h.e.id);
            }
        } else {
            let a = world(d.start),
                b = world(p),
                bb = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
            for (let o of ents().filter(visible)) {
                let z = bounds(o),
                    ok =
                        p[0] >= d.start[0]
                            ? z[0] >= bb[0] && z[1] >= bb[1] && z[2] <= bb[2] && z[3] <= bb[3]
                            : rectIntersects(o, bb);
                if (ok) d.subtract ? selected.delete(o.id) : selected.add(o.id);
            }
        }
        refresh();
        tell(promptFor());
    }
    render();
});
cv.addEventListener('pointercancel', () => {
    drag = null;
    render();
});
cv.addEventListener('contextmenu', (e) => {
    e.preventDefault();
});
cv.addEventListener(
    'wheel',
    (e) => {
        e.preventDefault();
        let p = canvasPt(e),
            a = world(p);
        zoom = clamp(zoom * Math.exp(-e.deltaY * 0.0015), 0.0001, 5000);
        ox = p[0] - a[0] * zoom;
        oy = p[1] + a[1] * zoom;
        render();
    },
    { passive: false },
);
cv.addEventListener('dblclick', (e) => {
    if (variable.has(mode)) complete();
});
function layerUI() {
    let list = $('layers');
    list.replaceChildren();
    let select = $('layerSelect');
    select.replaceChildren();
    for (let [n, l] of Object.entries(doc.layers)) {
        let opt = new Option(n, n);
        select.add(opt);
        let row = document.createElement('div');
        row.className = 'layer';
        let vis = document.createElement('input');
        vis.type = 'checkbox';
        vis.checked = l.visible;
        vis.title = 'Visibility';
        vis.onchange = () => change(() => (l.visible = vis.checked));
        let lock = document.createElement('input');
        lock.type = 'checkbox';
        lock.checked = l.locked;
        lock.title = 'Lock';
        lock.onchange = () => change(() => (l.locked = lock.checked));
        let col = document.createElement('input');
        col.type = 'color';
        col.value = l.color;
        col.title = 'Color';
        col.onchange = () => change(() => (l.color = col.value));
        let name = document.createElement('button');
        name.textContent = n;
        name.className = n === activeLayer ? 'layerActive' : '';
        name.onclick = () => {
            activeLayer = n;
            refresh();
        };
        row.append(vis, lock, col, name);
        list.append(row);
    }
    if (!doc.layers[activeLayer]) activeLayer = '0';
    select.value = activeLayer;
}
function refresh() {
    layerUI();
    const total = ents().length + (imported?.retained.length ?? 0);
    $('selection').textContent = `${selected.size} selected / ${total} entities`;
    $('undo').disabled = !undo.length;
    $('redo').disabled = !redo.length;
    let p = $('properties');
    p.replaceChildren();
    let es = sel();
    if (es.length === 1) {
        let e = es[0];
        let title = document.createElement('div');
        title.textContent = e.kind.toUpperCase() + ' #' + e.id;
        p.append(title);
        if (e.vertices) {
            let c = contour(e);
            let info = document.createElement('div');
            info.textContent = `Length ${lengthText(c.length())} ${displayUnit}${c.closed ? ' | Area ' + lengthText(Math.abs(c.signed_area()), 2) + ' ' + displayUnit + '²' : ''}`;
            p.append(info);
            e.vertices.forEach((v, i) => {
                let r = document.createElement('div');
                r.className = 'propRow';
                let lab = document.createElement('span');
                lab.textContent = 'V' + (i + 1);
                r.append(lab);
                v.forEach((x, j) => {
                    let inp = document.createElement('input');
                    inp.type = 'number';
                    inp.step = 'any';
                    inp.value = j === 2 ? fmt(x) : lengthText(x);
                    inp.title = ['X', 'Y', 'Bulge'][j];
                    inp.onchange = () => {
                        try {
                            change(() => {
                                let vs = clone(e.vertices);
                                vs[i][j] = Number(inp.value) / (j === 2 ? 1 : displayFactor());
                                let c = new G.Contour(vs, e.closed);
                                if ([...c.segments()].some((s) => G.segment_length(s) < 1e-6))
                                    throw Error('Zero-length segment');
                                Object.assign(e, ce(c, e.kind === 'circle' ? 'polyline' : e.kind));
                            });
                        } catch (err) {
                            tell(err.message, true);
                        }
                    };
                    r.append(inp);
                });
                p.append(r);
            });
        }
        if (e.kind === 'text' || e.kind === 'leader') {
            const button = document.createElement('button');
            button.textContent = e.kind === 'leader' ? 'Edit leader' : 'Edit text';
            button.onclick = () => openText(e);
            p.append(button);
        }
        if (e.kind === 'hatch') {
            let t = document.createElement('input');
            t.type = 'number';
            t.min = fieldValue(0.01 / displayMillimeters[displayUnit]);
            t.step = 'any';
            t.value = fieldValue(e.spacing * displayFactor());
            t.title = 'Hatch spacing';
            t.onchange = () => {
                if (Number(t.value) > 0) change(() => (e.spacing = Number(t.value) / displayFactor()));
            };
            p.append(t);
        }
        if (e.kind === 'dimension') {
            let t = document.createElement('input');
            t.value = e.override || '';
            t.placeholder = 'Dimension text override';
            t.onchange = () => change(() => (e.override = t.value));
            p.append(t);
            const button = document.createElement('button');
            button.textContent = 'Edit tolerance';
            button.onclick = () => openTolerance(e);
            p.append(button);
        }
    }
    render();
}
function safe(fn) {
    try {
        fn();
    } catch (e) {
        tell(e.message, true);
    }
}
function download(name, data, type = 'text/plain') {
    let a = document.createElement('a'),
        u = URL.createObjectURL(new Blob([data], { type }));
    a.href = u;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 500);
}
function save() {
    download('drawing.json', JSON.stringify(editableFile(), null, 2), 'application/json');
    dirty = false;
    tell('Drawing saved');
}
function load(d, drawing) {
    if (!d || !Array.isArray(d.entities) || !d.layers) throw Error('Invalid document');
    for (let e of d.entities) {
        if (e.vertices) {
            let c = contour(e);
            if ([...c.segments()].some((s) => G.segment_length(s) < 1e-8)) throw Error('Zero-length geometry');
        } else if (!['point', 'text', 'ellipse', 'spline', 'dimension', 'hatch', 'leader'].includes(e.kind))
            throw Error('Unsupported entity ' + e.kind);
        if (!d.layers[e.layer]) throw Error('Invalid layer');
    }
    doc = clone(d);
    snapIndex = undefined;
    imported = drawing;
    nativeDrawing.open(drawing);
    nextId = ents().reduce((max, entity) => Math.max(max, entity.id), imported?.source.entities.length ?? 0) + 1;
    selected.clear();
    undo = [];
    redo = [];
    cancel();
    refresh();
    fit();
    dirty = false;
}
function dxfWrite(entities = ents(), layers = doc.layers) {
    const blocks = new Map(
        entities
            .filter((entity) => entity.kind === 'dimension' || entity.kind === 'leader')
            .map((entity, index) => [
                entity,
                {
                    name: (entity.kind === 'dimension' ? '*D' : 'MC_MACRO_LEADER_') + (index + 1),
                    parts: entity.kind === 'dimension' ? dimensionParts(entity) : leaderDrawing(entity),
                },
            ]),
    );
    let out = [],
        handle = 256,
        pair = (c, v) => out.push(String(c), String(v)),
        pairs = (...ps) => ps.forEach(([c, v]) => pair(c, v)),
        xy = (c, p) => pairs([c, p[0]], [c + 10, p[1]], [c + 20, 0]),
        start = (t, l, owner) =>
            pairs(
                [0, t],
                [5, (handle++).toString(16).toUpperCase()],
                ...(owner ? [[330, owner]] : []),
                [100, 'AcDbEntity'],
                [8, l],
                [
                    100,
                    {
                        LINE: 'AcDbLine',
                        CIRCLE: 'AcDbCircle',
                        ARC: 'AcDbCircle',
                        LWPOLYLINE: 'AcDbPolyline',
                        POINT: 'AcDbPoint',
                        SOLID: 'AcDbTrace',
                        ELLIPSE: 'AcDbEllipse',
                        SPLINE: 'AcDbSpline',
                        MTEXT: 'AcDbMText',
                        HATCH: 'AcDbHatch',
                        DIMENSION: 'AcDbDimension',
                        INSERT: 'AcDbBlockReference',
                    }[t],
                ],
            );
    function emit(e, l = e.layer || '0', owner) {
        if (e.kind === 'line' && e.vertices.length === 2) {
            start('LINE', l, owner);
            xy(10, e.vertices[0]);
            xy(11, e.vertices[1]);
        } else if (e.kind === 'circle') {
            let a = G.circle_geometry(contour(e));
            if (!a) throw Error('Invalid circle');
            start('CIRCLE', l, owner);
            xy(10, a[0]);
            pair(40, a[1]);
        } else if (e.kind === 'arc' && e.vertices.length === 2) {
            let s = segs(e)[0],
                a = G.arc_from_bulge(s.start, s.end, s.bulge);
            start('ARC', l);
            xy(10, a.center);
            pair(40, a.radius);
            pair(100, 'AcDbArc');
            pair(50, mod(degrees(a.start_angle + Math.min(0, a.sweep)), 360));
            pair(51, mod(degrees(a.start_angle + Math.max(0, a.sweep)), 360));
        } else if (e.vertices) {
            start('LWPOLYLINE', l);
            pairs([90, e.vertices.length], [70, e.closed ? 1 : 0]);
            for (let v of e.vertices) pairs([10, v[0]], [20, v[1]], [42, v[2]]);
        } else if (e.kind === 'point') {
            start('POINT', l);
            xy(10, e.p);
        } else if (e.kind === 'ellipse') {
            start('ELLIPSE', l);
            xy(10, e.center);
            xy(11, e.major);
            pairs([40, e.ratio], [41, 0], [42, TAU]);
        } else if (e.kind === 'spline') {
            let n = e.points.length - 1,
                k = 3,
                U = Array.from({ length: n + k + 2 }, (_, i) => (i <= k ? 0 : i >= n + 1 ? 1 : (i - k) / (n + 1 - k)));
            start('SPLINE', l);
            pairs([70, 8], [71, 3], [72, U.length], [73, e.points.length], [74, 0]);
            U.forEach((u) => pair(40, u));
            e.points.forEach((p) => xy(10, p));
        } else if (e.kind === 'text') {
            start('MTEXT', l, owner);
            const alignment = e.align === 'center' ? 2 : e.align === 'right' ? 3 : 1;
            const offset = ((e.width || 0) * (alignment - 1)) / 2;
            xy(10, add(e.p, rot([offset, 0], e.angle || 0)));
            pairs(
                [40, e.height],
                [41, e.width || 0],
                [71, e.attachment ?? (e.top ? alignment : alignment + 6)],
                [50, degrees(e.angle || 0)],
            );
            const characters = [...(e.rawText ?? encodeMText(e.text))];
            let i = 0;
            for (; i + 250 < characters.length; i += 250) pair(3, characters.slice(i, i + 250).join(''));
            pair(1, characters.slice(i).join(''));
        } else if (e.kind === 'dimension') {
            const { name, parts } = blocks.get(e);
            const { height, arrowSize, decimals } = { ...dimensionDefaults, ...e };
            const tolerance = e.tolerance ?? dimensionTolerance('none');
            const aligned = e.dim === 'aligned';
            start('DIMENSION', l);
            pairs([280, 0], [2, name], [3, 'Standard']);
            xy(10, parts.position);
            xy(11, e.textPosition ?? parts.midpoint);
            pairs(
                [70, aligned ? 33 : 32],
                [71, 5],
                [42, parts.measured],
                [1, tolerance.format !== 'none' || e.annotation ? parts.text.rawText : e.override || '<>'],
                [100, 'AcDbAlignedDimension'],
            );
            xy(13, e.a);
            xy(14, e.b);
            if (!aligned) pairs([50, degrees(parts.rotation)], [100, 'AcDbRotatedDimension']);
            pairs([1001, 'ACAD'], [1000, 'DSTYLE'], [1002, '{']);
            for (const [code, value] of [
                [140, height],
                [41, arrowSize],
                [42, height * 0.25],
                [44, height * 0.5],
                [147, height * 0.25],
                [144, dimensionFactor(e)],
                [47, tolerance.upper],
                [48, -tolerance.lower],
                [146, tolerance.format === 'symmetric' ? 1 : Number(e.annotation?.tolerance_scale) || 0.7],
            ]) {
                pairs([1070, code], [1040, value]);
            }
            pairs(
                [1070, 271],
                [1070, decimals],
                [1070, 78],
                [1070, 8],
                [1070, 71],
                [1070, 0],
                [1070, 72],
                [1070, 0],
                [1002, '}'],
            );
            const source = e.annotation ?? {};
            pairs(
                ...annotationTags('dimension', {
                    ...source,
                    ...tolerance,
                    decimals,
                    height,
                    arrow_size: arrowSize,
                    arrow_width: e.arrowWidth ?? dimensionDefaults.arrowWidth,
                    override: e.override ?? '',
                    tolerance_decimals: source.tolerance_decimals ?? 4,
                }),
            );
        } else if (e.kind === 'leader') {
            start('INSERT', l);
            pair(2, blocks.get(e).name);
            xy(10, [0, 0]);
            const [anchor, elbow, end] = e.points;
            pairs(
                ...annotationTags('macro', {
                    tool: 'leader',
                    x: anchor[0],
                    y: anchor[1],
                    anchor: [0, 0],
                    elbow: sub(elbow, anchor),
                    shelf_end: sub(end, anchor),
                    shelf_length: dist(elbow, end),
                    shelf_side: end[0] < elbow[0] ? -1 : 1,
                    label: e.text,
                    height: e.height,
                    head: e.headStyle ?? leaderDefaults.headStyle,
                    arrow_length: e.arrowLength ?? leaderDefaults.arrowLength,
                    arrow_width: e.arrowWidth ?? leaderDefaults.arrowWidth,
                }),
            );
        } else if (e.kind === 'hatch') {
            start('HATCH', l);
            xy(10, [0, 0]);
            pairs(
                [210, 0],
                [220, 0],
                [230, 1],
                [2, e.solid ? 'SOLID' : 'ANSI31'],
                [70, e.solid ? 1 : 0],
                [71, 0],
                [91, e.loops.length],
            );
            e.loops.forEach((c, i) => {
                pairs([92, i === 0 ? 3 : 2], [72, 1], [73, 1], [93, c.vertices.length]);
                for (let v of c.vertices) pairs([10, v[0]], [20, v[1]], [42, v[2]]);
                pair(97, 0);
            });
            pairs([75, 0], [76, 1]);
            if (!e.solid) {
                pairs(
                    [52, degrees(e.angle)],
                    [41, 1],
                    [77, 0],
                    [78, 1],
                    [53, degrees(e.angle)],
                    [43, 0],
                    [44, 0],
                    [45, -Math.sin(e.angle) * e.spacing],
                    [46, Math.cos(e.angle) * e.spacing],
                    [79, 0],
                );
            }
            pair(98, 0);
        } else throw Error('Unsupported entity ' + e.kind);
    }
    function emitTriangle(head, layer, owner) {
        start('SOLID', layer, owner);
        [...head, head[2]].forEach((point, index) => xy(10 + index, point));
    }
    function emitLeader(parts, entity, owner) {
        const [tip, left, right] = parts.head;
        const line = (a, b) => emit(segmentEntity(new G.Segment(a, b)), '0', owner);
        if (parts.headStyle === 'filled') emitTriangle(parts.head, '0', owner);
        if (parts.headStyle === 'dot') {
            const radius = entity.arrowWidth / 2;
            const ring = Array.from({ length: 16 }, (_, i) => add(tip, rot([radius, 0], (i * TAU) / 16)));
            ring.forEach((point, index) => emitTriangle([tip, point, ring[(index + 1) % ring.length]], '0', owner));
        }
        if (parts.headStyle === 'open' || parts.headStyle === 'closed') {
            line(tip, left);
            line(tip, right);
            if (parts.headStyle === 'closed') line(left, right);
        }
    }
    pairs(
        [0, 'SECTION'],
        [2, 'HEADER'],
        [9, '$ACADVER'],
        [1, 'AC1021'],
        [9, '$INSUNITS'],
        [70, doc.units ?? 4],
        [0, 'ENDSEC'],
        [0, 'SECTION'],
        [2, 'TABLES'],
        [0, 'TABLE'],
        [2, 'LAYER'],
        [5, '80'],
        [330, '0'],
        [100, 'AcDbSymbolTable'],
        [70, Object.keys(layers).length],
    );
    for (let [n, l] of Object.entries(layers)) {
        pairs(
            [0, 'LAYER'],
            [5, (handle++).toString(16).toUpperCase()],
            [100, 'AcDbSymbolTableRecord'],
            [100, 'AcDbLayerTableRecord'],
            [2, n],
            [70, l.locked ? 4 : 0],
            [62, l.visible ? 7 : -7],
            [6, 'CONTINUOUS'],
            [420, parseInt(l.color.slice(1), 16)],
        );
    }
    pairs([0, 'ENDTAB']);
    if (blocks.size) {
        pairs(
            [0, 'TABLE'],
            [2, 'APPID'],
            [5, '82'],
            [330, '0'],
            [100, 'AcDbSymbolTable'],
            [70, 1],
            [0, 'APPID'],
            [5, '83'],
            [330, '82'],
            [100, 'AcDbSymbolTableRecord'],
            [100, 'AcDbRegAppTableRecord'],
            [2, annotationApp],
            [70, 0],
            [0, 'ENDTAB'],
        );
        pairs([0, 'TABLE'], [2, 'BLOCK_RECORD'], [5, '81'], [330, '0'], [100, 'AcDbSymbolTable'], [70, blocks.size]);
        for (const block of blocks.values()) {
            block.owner = (handle++).toString(16).toUpperCase();
            pairs(
                [0, 'BLOCK_RECORD'],
                [5, block.owner],
                [330, '81'],
                [100, 'AcDbSymbolTableRecord'],
                [100, 'AcDbBlockTableRecord'],
                [2, block.name],
                [340, '0'],
                [70, 0],
                [280, 1],
                [281, 0],
            );
        }
        pairs([0, 'ENDTAB'], [0, 'ENDSEC'], [0, 'SECTION'], [2, 'BLOCKS']);
        for (const [entity, { name, parts, owner }] of blocks) {
            pairs(
                [0, 'BLOCK'],
                [5, (handle++).toString(16).toUpperCase()],
                [330, owner],
                [100, 'AcDbEntity'],
                [8, '0'],
                [100, 'AcDbBlockBegin'],
                [2, name],
                [70, entity.kind === 'dimension' ? 1 : 0],
            );
            xy(10, [0, 0]);
            pairs([3, name], [1, '']);
            parts.lines.forEach((line) => emit(segmentEntity(new G.Segment(...line)), '0', owner));
            if (entity.kind === 'dimension') parts.arrows.forEach((head) => emitTriangle(head, '0', owner));
            else emitLeader(parts, entity, owner);
            emit({ kind: 'text', ...parts.text }, '0', owner);
            pairs(
                [0, 'ENDBLK'],
                [5, (handle++).toString(16).toUpperCase()],
                [330, owner],
                [100, 'AcDbEntity'],
                [8, '0'],
                [100, 'AcDbBlockEnd'],
            );
        }
    }
    pairs([0, 'ENDSEC'], [0, 'SECTION'], [2, 'ENTITIES']);
    entities.forEach((entity) => emit(entity));
    pairs([0, 'ENDSEC'], [0, 'EOF']);
    return out.join('\n') + '\n';
}
function dxfShape(record) {
    const t = record.type;
    const p = record.tags;
    const g = (code, fallback) => tagValue(p, code) ?? fallback;
    const num = (code, fallback = 0) => Number(g(code, fallback));
    const xy = (code) => [num(code), num(code + 10)];
    let e;
    if (t === 'LINE') e = segmentEntity(new G.Segment(xy(10), xy(11)));
    else if (t === 'DIMENSION') e = linearDimensionFromDxf(p, g);
    else if (t === 'INSERT') {
        const data = annotationData(p);
        const native = data?.parameters;
        if (
            data?.kind !== 'macro' ||
            native.tool !== 'leader' ||
            num(41, 1) !== num(42, 1) ||
            num(41, 1) <= 0 ||
            num(70, 1) !== 1 ||
            num(71, 1) !== 1 ||
            num(210) ||
            num(220) ||
            num(230, 1) !== 1
        )
            return;
        const origin = [Number(native.x ?? 0), Number(native.y ?? 0)];
        const scale = num(41, 1);
        const transformPoint = (point) => add(xy(10), rot(mul(add(origin, point), scale), radians(num(50))));
        const points = [native.anchor, native.elbow, native.shelf_end].map(transformPoint);
        const arrowLength = Number(native.arrow_length ?? leaderDefaults.arrowLength) * scale;
        const arrowWidth = Number(native.arrow_width ?? leaderDefaults.arrowWidth) * scale;
        if (!points.flat().every(Number.isFinite)) return;
        leaderParts(points, arrowLength, arrowWidth);
        e = {
            kind: 'leader',
            points,
            arrowLength,
            arrowWidth,
            headStyle: native.head ?? 'filled',
            height: Number(native.height ?? leaderDefaults.height) * scale,
            text: String(native.label ?? 'A'),
            angle: radians(num(50)),
        };
    } else if (t === 'CIRCLE') e = makeCircle(xy(10), num(40));
    else if (t === 'ARC') e = makeArc(xy(10), num(40), radians(num(50)), radians(mod(num(51) - num(50), 360)));
    else if (t === 'LWPOLYLINE') {
        let vs = [];
        for (let [c, v] of p) {
            if (c === 10) vs.push([Number(v), 0, 0]);
            if (c === 20 && vs.length) vs.at(-1)[1] = Number(v);
            if (c === 42 && vs.length) vs.at(-1)[2] = Number(v);
        }
        e = ce(new G.Contour(vs, !!(num(70) & 1)));
    } else if (t === 'POINT') e = { kind: 'point', p: xy(10) };
    else if (t === 'ELLIPSE' && Math.abs(num(42) - num(41) - TAU) < 1e-5)
        e = { kind: 'ellipse', center: xy(10), major: xy(11), ratio: num(40) };
    else if (t === 'SPLINE' && num(71) === 3 && !(num(70) & 7)) {
        let pp = [];
        for (let [c, v] of p) {
            if (c === 10) pp.push([Number(v), 0]);
            if (c === 20 && pp.length) pp.at(-1)[1] = Number(v);
        }
        let u = p.filter((x) => x[0] === 40).map((x) => Number(x[1])),
            n = pp.length - 1,
            k = 3,
            expected = Array.from({ length: n + k + 2 }, (_, i) =>
                i <= k ? 0 : i >= n + 1 ? 1 : (i - k) / (n + 1 - k),
            );
        if (u.length === expected.length && u.every((x, i) => Math.abs(x - expected[i]) < 1e-8))
            e = { kind: 'spline', points: pp };
    } else if (t === 'TEXT' || t === 'MTEXT') {
        const rawText = p
            .filter(([code]) => code === 3 || code === 1)
            .map(([, value]) => value)
            .join('');
        const attachment = t === 'MTEXT' ? num(71, 1) : 7;
        const alignment = mod(attachment - 1, 3);
        const width = attachment <= 3 ? num(41) : 0;
        const rotation = radians(num(50));
        e = {
            kind: 'text',
            p: sub(xy(10), rot([(width * alignment) / 2, 0], rotation)),
            width,
            height: num(40, 3),
            angle: rotation,
            text: t === 'MTEXT' ? decodeMText(rawText) : rawText,
            ...(t === 'MTEXT' ? { rawText } : {}),
            align: ['left', 'center', 'right'][alignment],
            top: attachment <= 3,
        };
    } else if (t === 'HATCH') {
        let loops = [],
            valid = true;
        for (let i = 0; i < p.length; i++) {
            if (p[i][0] !== 92) continue;
            if (!(Number(p[i][1]) & 2)) {
                valid = false;
                break;
            }
            while (i < p.length && p[i][0] !== 93) i++;
            let n = Number(p[i]?.[1]),
                vs = [];
            for (let j = i + 1; j < p.length && p[j][0] !== 97 && p[j][0] !== 92; j++) {
                let [c, v] = p[j];
                if (c === 10) vs.push([Number(v), 0, 0]);
                if (c === 20 && vs.length) vs.at(-1)[1] = Number(v);
                if (c === 42 && vs.length) vs.at(-1)[2] = Number(v);
            }
            if (vs.length !== n) {
                valid = false;
                break;
            }
            loops.push(ce(new G.Contour(vs, true)));
        }
        if (valid && loops.length)
            e = {
                kind: 'hatch',
                loops,
                spacing: Math.hypot(num(45), num(46)) || 3,
                angle: radians(num(53, num(52, 45))),
                solid: !!num(70),
            };
    }
    if (e?.vertices && [...contour(e).segments()].some((segment) => G.segment_length(segment) < 1e-8)) return undefined;
    return e;
}

function readShape(record) {
    try {
        return dxfShape(record);
    } catch {
        // Keep malformed or unsupported geometry in the source DXF.
        return undefined;
    }
}

function referenceDrawing(source, record) {
    const paths = [];
    const texts = [];
    const snapShapes = [];
    const noTransform = (point) => point;
    function trace(item, project, inheritedLayer, ancestors = new Set()) {
        const { type, tags } = item;
        const layerTag = tagValue(tags, 8)?.trim();
        const layer = layerTag && layerTag !== '0' ? layerTag : inheritedLayer;
        const num = (code, fallback = 0) => Number(tagValue(tags, code) ?? fallback);
        const point = (code) => [num(code), num(code + 10)];
        if (type === 'INSERT' || type === 'DIMENSION') {
            const name = tagValue(tags, 2)?.trim().toUpperCase();
            const block = source.blocks.get(name);
            if (!block || ancestors.has(name) || ancestors.size >= 24) return;
            const visited = new Set([...ancestors, name]);
            const insertion = type === 'INSERT' ? point(10) : [0, 0];
            const sx = type === 'INSERT' ? num(41, 1) : 1;
            const sy = type === 'INSERT' ? num(42, 1) : 1;
            const rotation = type === 'INSERT' ? radians(num(50)) : 0;
            const columns = type === 'INSERT' ? Math.max(1, num(70, 1)) : 1;
            const rows = type === 'INSERT' ? Math.max(1, num(71, 1)) : 1;
            for (let row = 0; row < rows; row++) {
                for (let column = 0; column < columns; column++) {
                    const offset = [column * num(44), row * num(45)];
                    const position = ([x, y]) =>
                        project(
                            add(
                                insertion,
                                rot(add([(x - block.base[0]) * sx, (y - block.base[1]) * sy], offset), rotation),
                            ),
                        );
                    for (const child of block.entities) trace(child, position, layer, visited);
                }
            }
            return;
        }
        if (['SOLID', 'TRACE', '3DFACE'].includes(type)) {
            paths.push([10, 11, 13, 12, 10].map((code) => project(point(code))));
            return;
        }
        const shape = readShape(type === 'ATTRIB' || type === 'ATTDEF' ? { ...item, type: 'TEXT' } : item);
        if (!shape) return;
        if (shape.kind === 'text') {
            const origin = project(shape.p);
            const direction = sub(project(add(shape.p, rot([1, 0], shape.angle))), origin);
            texts.push({ ...shape, p: origin, height: shape.height * mag(direction), angle: angle(direction) });
            return;
        }
        if (num(210) === 0 && num(220) === 0 && num(230, 1) === 1) {
            const origin = project([0, 0]);
            const x = sub(project([1, 0]), origin);
            const y = sub(project([0, 1]), origin);
            const scale = mag(x);
            const similarity =
                scale > G.TOL && Math.abs(scale - mag(y)) <= scale * 1e-8 && Math.abs(dot(x, y)) <= scale ** 2 * 1e-8;
            const mirrored = cross(x, y) < 0;
            if (shape.kind === 'point' || shape.kind === 'spline' || (shape.kind === 'ellipse' && similarity)) {
                snapShapes.push({ ...transform(shape, project, scale, mirrored), layer });
            } else if (shape.vertices) {
                if (similarity) snapShapes.push({ ...transform(shape, project, scale, mirrored), layer });
                else {
                    for (const segment of segs(shape)) {
                        if (!segment.bulge) {
                            const start = project(segment.start);
                            const end = project(segment.end);
                            if (dist(start, end) > G.TOL)
                                snapShapes.push({ ...segmentEntity(new G.Segment(start, end)), layer });
                        }
                    }
                }
            }
        }
        for (const points of outlines(shape)) paths.push(points.map(project));
    }
    const layer = tagValue(record.tags, 8)?.trim() || '0';
    trace(record, noTransform, layer);
    if (!paths.length && !texts.length) return undefined;
    return { kind: 'reference', layer, paths, texts, snapShapes };
}

function openDxf(text) {
    const source = readDxfDocument(text);
    const defaultLayer = { color: '#e4e6eb', visible: true, locked: false };
    const layers = Object.assign(Object.create(null), { 0: defaultLayer });
    const rgb = ['#e4e6eb', '#e65353', '#e6cc53', '#57d676', '#5ad5d5', '#557de6', '#cc64d5'];
    for (const { tags } of source.layerTable?.entries ?? []) {
        const name = tagValue(tags, 2)?.trim();
        if (!name) continue;
        const trueColor = tagValue(tags, 420);
        const color = Number(tagValue(tags, 62) ?? 7);
        const flags = Number(tagValue(tags, 70) ?? 0);
        layers[name] = {
            color: trueColor
                ? '#' + Number(trueColor).toString(16).padStart(6, '0')
                : (rgb[Math.abs(color)] ?? defaultLayer.color),
            visible: color >= 0 && !(flags & 1),
            locked: Boolean(flags & 4),
        };
    }
    const entities = [];
    const references = [];
    const retained = [];
    for (const record of source.entities.filter(isModelEntity)) {
        const layer = tagValue(record.tags, 8)?.trim() || '0';
        layers[layer] ??= { ...defaultLayer };
        const shape = readShape(record);
        if (shape) {
            entities.push({ ...shape, id: record.id, layer });
        } else {
            retained.push({ layer, type: record.type });
            const reference = referenceDrawing(source, record);
            if (reference) references.push(reference);
        }
    }
    const document = { entities, layers, units: source.units };
    load(document, { source, initial: clone(document), references, retained });
}

function exportDxf() {
    return imported ? mergeDxfDrawing(imported.source, imported.initial, doc, dxfWrite) : dxfWrite();
}

function editableFile() {
    return {
        format: 'MiniCAD-JS',
        version: 1,
        ...(imported ? { dxf: exportDxf() } : clone(doc)),
    };
}

function openJson(value) {
    if (value?.format === 'MiniCAD-JS' && value.version === 1 && typeof value.dxf === 'string') openDxf(value.dxf);
    else load(value);
}
$('open').onclick = () => $('file').click();
$('file').onchange = async () => {
    let f = $('file').files[0];
    if (!f) return;
    try {
        let s = await f.text();
        if (f.name.toLowerCase().endsWith('.dxf')) openDxf(s);
        else openJson(JSON.parse(s));
        tell('Opened ' + f.name);
    } catch (e) {
        tell(e.message, true);
    }
    $('file').value = '';
};
$('save').onclick = save;
$('export').onclick = () =>
    safe(() => {
        download('drawing.dxf', exportDxf());
        tell('DXF exported');
    });
$('new').onclick = () => {
    if (dirty && !confirm('Discard unsaved changes?')) return;
    load({ entities: [], layers: { 0: { color: '#e4e6eb', visible: true, locked: false } } });
};
$('undo').onclick = () => history(true);
$('redo').onclick = () => history(false);
$('fit').onclick = fit;
$('all').onclick = () => {
    selected = new Set(
        ents()
            .filter(visible)
            .map((e) => e.id),
    );
    refresh();
};
$('none').onclick = () => {
    selected.clear();
    refresh();
};
$('select').onclick = () => activate('Select');
$('addLayer').onclick = () =>
    safe(() => {
        let n = $('layerName').value.trim();
        if (!n || doc.layers[n] || /[<>/\\":;?*|=]/.test(n)) throw Error('Enter a unique valid layer name');
        change(() => {
            doc.layers[n] = { color: '#e4e6eb', visible: true, locked: false };
            activeLayer = n;
        });
    });
$('layerSelect').onchange = (e) => {
    activeLayer = e.target.value;
};
$('assignLayer').onclick = () => change(() => sel().forEach((e) => (e.layer = activeLayer)));
$('grid').onchange = $('gridStep').onchange = () => {
    if (rawMouse) mouse = snap(rawMouse);
    render();
};
$('drawing-units').onchange = (event) => setDisplayUnit(event.target.value);
$('measure-kind').onchange = () => {
    pts = [];
    tell(promptFor());
    render();
};
for (const id of ['count', 'rows', 'spacing-x', 'spacing-y', 'center-x', 'center-y', 'sweep', 'rotate-items', 'value'])
    $(id).addEventListener('input', render);
$('apply').onclick = () => complete();
$('closePoly').onclick = () => complete(true);
function parseCoordinate(value) {
    const text = value.trim();
    const relative = text.startsWith('@');
    const parts = text.replace(/^@/, '').split(/[,;\s]+/);
    if (parts.length !== 2 || parts.some((part) => !part)) return;
    const point = parts.map(Number);
    if (point.every(Number.isFinite)) return { relative, point };
}
$('coordinate').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
        e.preventDefault();
        let t = e.target.value.trim();
        if (!t) {
            complete();
            return;
        }
        const coordinate = parseCoordinate(t);
        if (!coordinate) {
            tell('Use X,Y or @dX,dY', true);
            return;
        }
        const point = mul(coordinate.point, 1 / displayFactor());
        pick(coordinate.relative ? add(pts.at(-1) || [0, 0], point) : point);
        e.target.value = '';
    }
});
$('copySel').onclick = () => {
    clip = clone(sel());
    tell('Copied ' + clip.length + ' entities');
};
$('pasteSel').onclick = () =>
    safe(() => {
        if (!clip?.length) return;
        let b = unionBounds(clip),
            p = mouse || [0, 0],
            delta = sub(p, b.slice(0, 2));
        change(() => {
            selected.clear();
            clip.forEach((e) =>
                selected.add(
                    put(
                        transform(e, (q) => add(q, delta)),
                        doc.layers[e.layer] ? e.layer : activeLayer,
                    ).id,
                ),
            );
        });
    });
window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || $('text-dialog').open || $('tolerance-dialog').open) return;
    let input = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
    if (e.key === 'F9') {
        e.preventDefault();
        setSnap('Grid');
        return;
    }
    if (e.key === 'Escape') {
        cancel();
        return;
    }
    if (input) return;
    if (e.ctrlKey || e.metaKey) {
        let k = e.key.toLowerCase();
        if (['z', 'y', 'a', 's', 'o', 'c', 'v'].includes(k)) e.preventDefault();
        if (k === 'z') history(!e.shiftKey);
        if (k === 'y') history(false);
        if (k === 'a') $('all').click();
        if (k === 's') save();
        if (k === 'o') $('open').click();
        if (k === 'c') $('copySel').click();
        if (k === 'v') $('pasteSel').click();
        return;
    }
    if (e.key === 'Enter') {
        complete();
        return;
    }
    if (e.key === 'Delete') {
        activate('Delete');
        return;
    }
    if (e.key.toLowerCase() === 'c' && mode === 'Polyline') {
        complete(true);
        return;
    }
    let keys = {
        l: 'Line',
        r: 'Rectangle',
        p: 'Polyline',
        m: 'Move',
        f: 'Fillet',
        o: 'Offset',
        t: 'Trim',
        s: 'Select',
    };
    if (keys[e.key.toLowerCase()]) safe(() => activate(keys[e.key.toLowerCase()]));
});
function prependIcon(button, icon) {
    if (addControlIcon(button, icon)) return;
    const image = document.createElement('img');
    image.src = ICONS[icon];
    image.alt = '';
    button.prepend(image);
}
function iconButton(name, icon, id) {
    const button = document.createElement('button');
    button.title = name;
    button.setAttribute('aria-label', name);
    if (id) button.id = id;
    prependIcon(button, icon);
    return button;
}
for (let [name, ts] of tools) {
    let group = document.createElement('section'),
        h = document.createElement('div');
    h.className = 'toolTitle';
    h.textContent = name;
    group.append(h);
    let a = document.createElement('div');
    a.className = 'toolGrid';
    for (let [m, ic] of ts) {
        let b = iconButton(m, ic);
        b.dataset.mode = m;
        b.onclick = () => safe(() => activate(m));
        a.append(b);
    }
    group.append(a);
    $('drawing-tool-groups').append(group);
}
for (const [kind, icon, label] of snapButtons) {
    const button = iconButton(label, icon);
    button.dataset.snap = kind;
    button.onclick = () => setSnap(kind);
    $('snap-tools').append(button);
}
setSnap('All');
for (const button of document.querySelectorAll('[data-icon]')) prependIcon(button, button.dataset.icon);
new ResizeObserver(resize).observe(cv);
refresh();
updateTool();
function inspectDocument() {
    const entities = ents();
    const retained = imported?.retained ?? [];
    const display = [...entities, ...(imported?.references ?? [])];
    const layers = Object.entries(doc.layers).map(([name, layer]) => {
        const members = entities.filter((entity) => entity.layer === name);
        const types = {};
        for (const entity of members) types[entity.kind] = (types[entity.kind] ?? 0) + 1;
        const native = retained.filter((entity) => entity.layer === name);
        for (const entity of native) types[entity.type] = (types[entity.type] ?? 0) + 1;
        return { name, count: members.length + native.length, types, visible: layer.visible, locked: layer.locked };
    });
    return {
        entity_count: entities.length + retained.length,
        bounds: display.length ? unionBounds(display) : null,
        layers,
        contour_details: entities
            .filter((entity) => entity.vertices)
            .map((entity) => {
                const shape = contour(entity);
                return {
                    id: entity.id,
                    layer: entity.layer,
                    closed: shape.closed,
                    length: shape.length(),
                    ...(shape.closed ? { area: Math.abs(shape.signed_area()) } : {}),
                    bbox: shape.bounds(),
                };
            }),
        ...(retained.length ? { retained_entities: [...new Set(retained.map(({ type }) => type))] } : {}),
    };
}
export const MiniCAD = {
    getDocument: () => clone(doc),
    getEditableFile: editableFile,
    setNativeDrawing: (resources) => nativeDrawing.configure(resources),
    isDirty: () => dirty,
    getSelection: () => [...selected],
    load,
    exportDXF: exportDxf,
    openDXF: openDxf,
    openJSON: openJson,
    inspect: inspectDocument,
    worldToScreen: screen,
    screenToWorld: world,
};
window.MiniCAD = MiniCAD;
