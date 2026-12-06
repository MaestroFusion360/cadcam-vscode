import { encodeJpeg } from './raster.js';
import { readPreviewResource } from './worker-task.js';

const api = acquireVsCodeApi();
const state = api.getState() ?? {};
function savedView(key) {
    return {
        initial: state[key],
        save(value) {
            state[key] = value;
            api.setState(state);
        },
    };
}
const { format, pdf, loading, error: defaultError, empty, partial, filename, drawingArchive } = document.body.dataset;
const byId = (id) => document.getElementById(id);
const viewport = byId('viewport');
const status = byId('status');
const refresh = byId('refresh');
const source = byId('source');
const openNative = byId('open-native');
const nativeLabel = openNative?.textContent;
const sourceLabel = source.textContent;
const exports = [byId('export-svg'), byId('export-pdf')].filter(Boolean);
const textExport = byId('export-txt');
const language = byId('language');
const automatic = language?.options[0];
const automaticLabel = automatic?.textContent;
const rapid = byId('rapid');
const layers = byId('layers');
const layerList = byId('layer-list');
const wireframe = byId('wireframe');
const plane = byId('plane');
const traceControls = byId('trace-controls');
const tracePosition = byId('trace-position');
const traceCount = byId('trace-count');
const pdfControls = {
    group: byId('pagination'),
    next: byId('next'),
    previous: byId('previous'),
    page: byId('page'),
    pages: byId('pages'),
};
let current = 0;
let controller;
let viewer;
let effectiveLanguage;
let showWireframe = false;
wireframe?.setAttribute('aria-pressed', 'false');

function logError(error) {
    api.postMessage({
        type: 'previewError',
        detail: [error?.stack || String(error), error?.cause?.stack].filter(Boolean).join('\n'),
    });
}

function setViewControls(enabled) {
    if (plane) plane.disabled = !enabled || !viewer?.setOrientation;
    if (wireframe) wireframe.disabled = !enabled;
}

function showTraceControls(count) {
    if (!traceControls || !count) return;
    tracePosition.max = String(count);
    tracePosition.value = tracePosition.max;
    traceCount.value = `${tracePosition.value} / ${tracePosition.max}`;
    traceControls.hidden = false;
}

function showStatus(text = '', isError = false) {
    status.textContent = text;
    status.hidden = !text;
    status.classList.toggle('error', isError);
}

let selection;

function selectionMarker(viewport, x, y) {
    const marker = document.createElement('span');
    marker.className = 'cadcam-marker';
    marker.style.left = `${x}px`;
    marker.style.top = `${y}px`;
    viewport.append(marker);
    return marker;
}

function finishSelection(cancelled = false) {
    const active = selection;
    if (!active) return;
    selection = undefined;
    active.canvas.removeEventListener('click', active.onClick);
    window.removeEventListener('keydown', active.onKey);
    active.bar.remove();
    for (const marker of active.markers) marker.remove();
    viewer?.clearHighlight?.();
    api.postMessage({
        type: 'selection',
        id: active.id,
        cancelled,
        points: active.points,
        picks: active.picks,
    });
}

function startSelection(request) {
    if (selection) finishSelection(true);
    if (
        !viewer?.pick ||
        !(request.mode === 'points' || request.mode === 'entities') ||
        !Number.isSafeInteger(request.id)
    ) {
        showStatus(document.body.dataset.selectionError, true);
        api.postMessage({ type: 'selection', id: request.id, cancelled: true });
        return;
    }
    const canvas = viewer.canvas ?? viewport.querySelector('canvas');
    if (!canvas) {
        showStatus(document.body.dataset.selectionError, true);
        api.postMessage({ type: 'selection', id: request.id, cancelled: true });
        return;
    }
    const mode = request.mode;
    const max = Number.isSafeInteger(request.count) && request.count > 0 ? request.count : mode === 'points' ? 1 : 0;
    const min = Math.max(1, Math.min(max || Infinity, Number.isSafeInteger(request.min) ? request.min : max || 1));
    const bar = document.createElement('div');
    bar.className = 'selection-bar';
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', request.title || document.body.dataset.selectGeometry);
    const prompt = document.createElement('span');
    prompt.className = 'selection-prompt';
    prompt.textContent = request.title || document.body.dataset.selectGeometry;
    const counter = document.createElement('span');
    counter.className = 'selection-count';
    const x = document.createElement('input');
    x.type = 'number';
    x.step = 'any';
    x.placeholder = 'X';
    x.setAttribute('aria-label', 'X');
    const y = document.createElement('input');
    y.type = 'number';
    y.step = 'any';
    y.placeholder = 'Y';
    y.setAttribute('aria-label', 'Y');
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = document.body.dataset.addPoint;
    const finish = document.createElement('button');
    finish.type = 'button';
    finish.textContent = document.body.dataset.finish;
    finish.className = 'primary';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = document.body.dataset.cancel;
    if (mode !== 'points') {
        x.hidden = true;
        y.hidden = true;
        add.hidden = true;
    }
    bar.append(prompt, counter, x, y, add, finish, cancel);
    document.body.append(bar);

    const state = {
        id: request.id,
        mode,
        min,
        max,
        points: [],
        picks: [],
        markers: [],
        bar,
        canvas,
        prompt,
        counter,
        x,
        y,
        add,
        finish,
        onKey: undefined,
        onClick: undefined,
    };
    selection = state;
    const update = () => {
        const count = mode === 'points' ? state.points.length : state.picks.length;
        counter.textContent = max ? `${count} / ${max}` : String(count);
        finish.disabled = count < min;
        if (max && count >= max) finishSelection();
    };
    const addPoint = (world, screen) => {
        if (!Number.isFinite(world.x) || !Number.isFinite(world.y)) return;
        state.points.push({ x: world.x, y: world.y });
        if (screen) state.markers.push(selectionMarker(viewport, screen.x, screen.y));
        update();
    };
    state.onClick = (event) => {
        if (event.target !== canvas) return;
        const rect = canvas.getBoundingClientRect();
        const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
        const picked = viewer.pick(screen.x, screen.y);
        if (mode === 'points') {
            addPoint(picked, screen);
            return;
        }
        const handle = picked.ids?.[0];
        if (!handle) {
            showStatus(document.body.dataset.selectEntity, true);
            return;
        }
        const segment = picked.segments?.[handle];
        if (state.picks.some((item) => item.handle === handle && item.segment === segment)) return;
        state.picks.push({ handle, x: picked.x, y: picked.y, ...(segment === undefined ? {} : { segment }) });
        viewer.highlight([...new Set(state.picks.map((item) => item.handle))]);
        state.markers.push(selectionMarker(viewport, screen.x, screen.y));
        update();
    };
    state.onKey = (event) => {
        if (event.key === 'Escape') {
            event.preventDefault();
            finishSelection(true);
        } else if (event.key === 'Enter' && !(event.target instanceof HTMLInputElement)) {
            event.preventDefault();
            if (!finish.disabled) finishSelection();
        }
    };
    add.addEventListener('click', () => {
        const values = [Number(x.value), Number(y.value)];
        if (!values.every(Number.isFinite) || !x.value.trim() || !y.value.trim()) {
            showStatus(document.body.dataset.invalidPoint, true);
            return;
        }
        const world = { x: values[0], y: values[1] };
        const screen = viewer.worldToScreen?.(world.x, world.y);
        addPoint(world, screen);
    });
    finish.addEventListener('click', () => finishSelection());
    cancel.addEventListener('click', () => finishSelection(true));
    canvas.addEventListener('click', state.onClick);
    window.addEventListener('keydown', state.onKey);
    update();
}

async function updateWireframe() {
    const id = current;
    try {
        await viewer.setWireframe(showWireframe);
    } catch (error) {
        if (id !== current) return;
        logError(error);
        showStatus(defaultError, true);
        showWireframe = false;
        wireframe.setAttribute('aria-pressed', 'false');
    }
}

function reportError(error) {
    viewer?.dispose();
    viewer = undefined;
    for (const button of exports) button.disabled = true;
    if (textExport) textExport.disabled = true;
    setViewControls(false);
    if (traceControls) traceControls.hidden = true;
    refresh.title = document.body.dataset.retry;
    refresh.setAttribute('aria-label', refresh.title);
    source.hidden = document.body.dataset.drawingArchive === 'true';
    source.textContent = document.body.dataset.openSource;
    const text = error?.message || (typeof error === 'string' && error) || defaultError;
    if (format === 'nc') {
        showStatus(text, true);
        api.postMessage({ type: 'sourceText', id: current });
    } else {
        showStatus();
        const notice = document.createElement('p');
        notice.className = 'preview-error';
        notice.setAttribute('role', 'alert');
        notice.textContent = text;
        viewport.replaceChildren(notice);
    }
}

function reset() {
    controller?.abort();
    viewer?.dispose();
    viewer = undefined;
    effectiveLanguage = undefined;
    setViewControls(false);
    if (traceControls) traceControls.hidden = true;
    if (layers) {
        layers.hidden = true;
        layers.open = false;
        layerList.replaceChildren();
    }
    for (const button of exports) button.disabled = true;
    if (textExport) textExport.disabled = true;
    viewport.replaceChildren();
}

function load() {
    reset();
    controller = new AbortController();
    refresh.title = document.body.dataset.refresh;
    refresh.setAttribute('aria-label', refresh.title);
    source.hidden = document.body.dataset.canOpen !== 'true';
    source.textContent = sourceLabel;
    showStatus(loading);
    api.postMessage({ type: 'load', id: ++current, language: language?.value });
    if (openNative) api.postMessage({ type: 'nativeState', id: current, language: language?.value });
}

window.addEventListener('message', async ({ data: result }) => {
    if (result?.type === 'select') {
        startSelection(result);
        return;
    }
    if (result?.type === 'nativeState') {
        if (result.id !== undefined && result.id !== current) return;
        if (openNative) {
            openNative.disabled = !result.available;
            openNative.title = result.available ? nativeLabel : result.message || nativeLabel;
        }
        return;
    }
    if (result?.id !== current) return;
    if (result.type === 'exportDone') {
        for (const button of exports) button.disabled = !viewer;
        if (textExport) textExport.disabled = !viewer;
        return;
    }
    if (result.type === 'nativeError') {
        showStatus(result.message || defaultError, true);
        return;
    }
    if (result.type === 'sourceText') {
        const pre = document.createElement('pre');
        pre.className = 'source-fallback';
        pre.tabIndex = 0;
        pre.setAttribute('aria-label', document.body.dataset.openSource);
        pre.textContent = result.text ?? document.body.dataset.sourceError;
        viewport.replaceChildren(pre);
        return;
    }
    if (result.type === 'error') {
        reportError(new Error(result.message || defaultError));
        return;
    }
    if (result.type !== 'data') return;
    const { signal } = controller;
    try {
        const data = result.url && format !== 'pdf' ? await readPreviewResource(result.url, signal) : undefined;
        const trace = result.trace;
        if (format === 'nc') {
            effectiveLanguage = trace.language;
            automatic.textContent = trace.controller ? `${automaticLabel} · ${trace.controller}` : automaticLabel;
            if (!trace.cutting.byteLength && !trace.rapid.byteLength) {
                reportError(new Error([empty, ...(trace.diagnostics ?? [])].join('\n')));
                return;
            }
            const { traceViewer } = await import('./geometry.js');
            signal.throwIfAborted();
            viewer = traceViewer(viewport, trace, 'xy', rapid.checked);
            showTraceControls(viewer.motionCount);
            setViewControls(true);
            showStatus(
                [...(trace.complete ? [] : [partial]), ...(trace.diagnostics ?? [])].join('\n'),
                !trace.complete,
            );
            for (const button of exports) button.disabled = false;
            return;
        }
        if (format === 'step' || format === 'stl') {
            const { solidViewer } = await import('./geometry.js');
            signal.throwIfAborted();
            const model = await solidViewer(viewport, format, data, signal, savedView('camera'));
            if (signal.aborted) return model.dispose();
            viewer = model;
            if (showWireframe) void updateWireframe();
        } else if (format === 'drawing') {
            const drawingView =
                drawingArchive === 'true'
                    ? (await import('./cnc-viewer.js')).cncViewer
                    : (await import('./drawing-viewer.js')).drawingViewer;
            signal.throwIfAborted();
            const drawing = await drawingView(viewport, data, signal, document.body.dataset.sourceName);
            if (signal.aborted) return drawing.dispose();
            viewer = drawing;
            if (drawing.traceError) logError(drawing.traceError);
            const entries = Array.from(drawing.layers ?? [], ([name, visible]) => {
                const row = document.createElement('label');
                const checkbox = document.createElement('input');
                checkbox.type = 'checkbox';
                checkbox.checked = visible;
                checkbox.addEventListener('change', () => {
                    checkbox.checked = drawing.setLayer(name, checkbox.checked);
                });
                row.append(checkbox, name);
                return row;
            });
            const fragment = document.createDocumentFragment();
            for (const entry of entries) fragment.append(entry);
            layerList.replaceChildren(fragment);
            layers.hidden = entries.length === 0;
            if (plane) plane.value = 'xy';
        } else if (format === 'pdf') {
            const { pdfViewer } = await import('./pdf-view.js');
            const pageViewer = await pdfViewer(
                viewport,
                result.url,
                pdf,
                pdfControls,
                signal,
                savedView('pdf'),
                (error) => {
                    if (signal.aborted) return;
                    logError(error);
                    reportError(error);
                },
            );
            if (signal.aborted) return pageViewer.dispose();
            viewer = pageViewer;
            if (textExport) textExport.disabled = false;
        }
        showTraceControls(viewer.motionCount);
        showStatus(viewer.notice, Boolean(viewer.traceError));
        setViewControls(true);
        for (const button of exports) button.disabled = false;
        api.postMessage({ type: 'ready', id: current });
    } catch (error) {
        if (!signal.aborted) {
            logError(error);
            reportError(error);
        }
    }
});

async function exportPreview(target) {
    if (!viewer) return;
    const id = current;
    for (const button of exports) button.disabled = true;
    try {
        const data =
            target === 'svg' && viewer.exportSvg
                ? { kind: 'svg', bytes: await viewer.exportSvg() }
                : await encodeJpeg(await viewer.capture());
        if (id === current)
            api.postMessage({ type: 'export', id, format: target, name: `${filename}-preview.${target}`, data });
    } catch (error) {
        if (id === current) {
            showStatus(document.body.dataset.exportError.replace('{0}', error.message || defaultError), true);
            for (const button of exports) button.disabled = !viewer;
        }
    }
}

async function exportPdfText() {
    if (!viewer?.exportText) return;
    const id = current;
    if (textExport) textExport.disabled = true;
    try {
        const text = await viewer.exportText();
        if (id !== current) return;
        if (!text) {
            showStatus(document.body.dataset.pdfEmpty, true);
            return;
        }
        api.postMessage({ type: 'export', id, format: 'txt', name: `${filename}.txt`, data: { kind: 'text', text } });
    } catch (error) {
        if (id === current) {
            showStatus(document.body.dataset.exportError.replace('{0}', error?.message || defaultError), true);
        }
    } finally {
        if (id === current && textExport) textExport.disabled = !viewer;
    }
}

refresh.addEventListener('click', load);
source.addEventListener('click', () => api.postMessage({ type: 'source' }));
openNative?.addEventListener('click', () =>
    api.postMessage({
        type: 'openNative',
        id: current,
        language: language?.value === 'auto' ? effectiveLanguage : language?.value,
    }),
);
byId('export-svg')?.addEventListener('click', () => void exportPreview('svg'));
byId('export-pdf')?.addEventListener('click', () => void exportPreview('pdf'));
textExport?.addEventListener('click', () => void exportPdfText());
byId('fit').addEventListener('click', () => viewer?.fit());
byId('plus').addEventListener('click', () => viewer?.zoom(1.25));
byId('minus').addEventListener('click', () => viewer?.zoom(0.8));
language?.addEventListener('change', load);
rapid?.addEventListener('change', () => viewer?.showRapid(rapid.checked));
tracePosition?.addEventListener('input', () => {
    traceCount.value = `${tracePosition.value} / ${tracePosition.max}`;
    viewer?.seek(tracePosition.valueAsNumber);
});
wireframe?.addEventListener('click', () => {
    showWireframe = !showWireframe;
    wireframe.setAttribute('aria-pressed', String(showWireframe));
    void updateWireframe();
});
plane?.addEventListener('change', () => viewer?.setOrientation(plane.value));
window.addEventListener('pagehide', reset, { once: true });
load();
