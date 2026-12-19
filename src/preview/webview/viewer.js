import { drawingSelection } from './drawing-selection.js';
import { diagnosticsResize } from './diagnostics-resize.js';
import { encodeJpeg } from './raster.js';
import { traceReadout } from './trace-readout.js';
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
const nativeLabel = openNative?.getAttribute('aria-label') ?? '';
const sourceLabel = source.getAttribute('aria-label') ?? '';
const exports = [byId('export-svg'), byId('export-pdf')].filter(Boolean);
const textExport = byId('export-txt');
const dxfExport = byId('export-dxf');
const language = byId('language');
const automatic = language?.options[0];
const automaticLabel = automatic?.textContent;
const kinematics = byId('kinematics');
const kinematicsLabel = kinematics?.getAttribute('aria-label');
let profilesPending = false;
const rapid = byId('rapid');
const diagnostics = byId('diagnostics');
const layers = byId('layers');
const layerList = byId('layer-list');
const wireframe = byId('wireframe');
const plane = byId('plane');
const traceControls = byId('trace-controls');
const tracePosition = byId('trace-position');
const traceCount = byId('trace-count');
const traceTool = byId('trace-tool');
const traceFields = traceTool ? ['x', 'y', 'z', 'i', 'j', 'k', 'f'].map((axis) => byId(`trace-${axis}`)) : [];
const traceNumber = new Intl.NumberFormat('en', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 3,
    useGrouping: false,
});
const diagnosticsHandle = byId('diagnostics-resize');
const showDiagnosticsHandle = diagnosticsHandle
    ? diagnosticsResize(
          diagnosticsHandle,
          status,
          [document.querySelector('.toolbar'), byId('trace-readout'), traceControls],
          state,
          () => api.setState(state),
      )
    : undefined;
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
let diagnosticsVisible = true;
let diagnosticsText = '';
let diagnosticsError = false;
let sourceLines = [];
let sourceLinesRequested = false;
let pendingSeek;
let lastRevealedLine;
let readMotion;
wireframe?.setAttribute('aria-pressed', 'false');

const isPressed = (control) => control?.getAttribute('aria-pressed') === 'true';

function setControlLabel(control, text) {
    if (!control || !text) return;
    control.title = text;
    control.setAttribute('aria-label', text);
}

function setTracePosition(value) {
    if (!tracePosition) return;
    const max = Number(tracePosition.max) || 0;
    const min = Number(tracePosition.min) || 0;
    const next = Math.max(min, Math.min(max, Number.isFinite(value) ? value : max));
    tracePosition.value = String(next);
    updateTracePosition();
}

function updateTracePosition() {
    if (traceCount) traceCount.value = `${tracePosition.value} / ${tracePosition.max}`;
    if (!readMotion) return;
    const { xyz, values, rapid, tool } = readMotion(tracePosition.valueAsNumber);
    const fields = [...xyz, ...values].map((value) =>
        Number.isFinite(value) ? traceNumber.format(Math.abs(value) < 0.0005 ? 0 : value) : '',
    );
    if (rapid) fields[6] = 'Rapid';
    for (const [index, field] of traceFields.entries()) {
        const value = fields[index] ?? '';
        if (field.value !== value) field.value = value;
    }
    const label = tool || '—';
    if (traceTool.value !== label) traceTool.value = label;
    traceTool.title = tool || '';
}

function focusLine(line) {
    if (!viewer || !Number.isSafeInteger(line) || line < 1) return;
    const end = viewer.focusLine?.(line);
    if (Number.isSafeInteger(end)) setTracePosition(end);
}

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
    setTracePosition(count);
    traceControls.hidden = false;
}

function updateDiagnosticsButton() {
    if (!diagnostics) return;
    diagnostics.hidden = !diagnosticsText || diagnosticsText === loading;
    diagnostics.setAttribute('aria-pressed', String(diagnosticsVisible));
    const label = diagnosticsVisible ? document.body.dataset.hideErrors : document.body.dataset.showErrors;
    diagnostics.title = label;
    diagnostics.setAttribute('aria-label', label);
}
let diagnosticEntries = [];
function formatDiagnostics(text) {
    if (!sourceLines.length || !diagnosticEntries.length) return text;
    const frames = diagnosticEntries.flatMap(({ line }) => {
        const frame = Number.isSafeInteger(line) && line > 0 ? sourceLines[line - 1]?.trim() : undefined;
        return frame ? [`${line}: ${frame}`] : [];
    });
    return frames.length ? `${text}\n${[...new Set(frames)].join('\n')}` : text;
}
function showStatus(text = '', isError = false) {
    diagnosticsText = text;
    diagnosticsError = isError;
    const formatted = formatDiagnostics(text);
    status.textContent = formatted;
    status.hidden = !formatted || !diagnosticsVisible;
    status.classList.toggle('error', isError);
    showDiagnosticsHandle?.(!status.hidden && text !== loading);
    updateDiagnosticsButton();
}
diagnostics?.addEventListener('click', () => {
    diagnosticsVisible = !diagnosticsVisible;
    updateStyle();
    showStatus(diagnosticsText, diagnosticsError);
});

const selection = drawingSelection(viewport, api, showStatus, logError);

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
    selection.reset();
    api.postMessage({ type: 'ready', id: current, error: error.message || defaultError });
    viewer?.dispose();
    viewer = undefined;
    for (const button of exports) button.disabled = true;
    if (textExport) textExport.disabled = true;
    if (dxfExport) dxfExport.disabled = true;
    setViewControls(false);
    if (traceControls) traceControls.hidden = true;
    refresh.title = document.body.dataset.retry;
    refresh.setAttribute('aria-label', refresh.title);
    source.hidden = document.body.dataset.drawingArchive === 'true';
    setControlLabel(source, document.body.dataset.openSource);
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
    if (pendingSeek !== undefined) cancelAnimationFrame(pendingSeek);
    pendingSeek = undefined;
    lastRevealedLine = undefined;
    selection.reset();
    controller?.abort();
    viewer?.dispose();
    viewer = undefined;
    readMotion = undefined;
    for (const field of traceFields) field.value = '';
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
    if (dxfExport) dxfExport.disabled = true;
    viewport.replaceChildren();
}

function load() {
    reset();
    controller = new AbortController();
    refresh.title = document.body.dataset.refresh;
    refresh.setAttribute('aria-label', refresh.title);
    source.hidden = document.body.dataset.canOpen !== 'true';
    setControlLabel(source, sourceLabel);
    if (automatic) automatic.textContent = automaticLabel;
    sourceLines = [];
    diagnosticEntries = [];
    sourceLinesRequested = false;
    diagnosticsVisible = true;
    diagnosticsText = '';
    diagnosticsError = false;
    showStatus(loading);
    if (kinematics && kinematics.options.length === 1 && !profilesPending && language.value !== 'fanuc_turn') {
        profilesPending = true;
        api.postMessage({ type: 'kinematicsProfiles' });
    }
    api.postMessage({
        type: 'load',
        id: ++current,
        language: language?.value,
        arcType: byId('arcType')?.value,
        kinematics: kinematics?.value,
    });
    if (openNative) api.postMessage({ type: 'nativeState', id: current, language: language?.value });
}

window.addEventListener('message', async ({ data: result }) => {
    if (result?.type === 'kinematicsProfiles' && kinematics) {
        profilesPending = false;
        for (const profile of result.profiles ?? []) kinematics.add(new Option(profile, profile));
        kinematics.disabled = kinematics.options.length === 1 || language.value === 'fanuc_turn';
        kinematics.title =
            kinematics.options.length > 1 ? kinematicsLabel : document.body.dataset.kinematicsUnavailable;
        return;
    }
    if (result?.type === 'highlightLine') {
        lastRevealedLine = undefined;
        focusLine(result.line);
        return;
    }
    if (result?.type === 'reload') {
        load();
        return;
    }
    if (result?.type === 'select') {
        selection.start(result, viewer);
        return;
    }
    if (result?.type === 'selectionClear') {
        selection.clear(result.id);
        return;
    }
    if (result?.type === 'nativeState') {
        if (result.id !== undefined && result.id !== current) return;
        if (openNative) {
            openNative.disabled = !result.available;
            setControlLabel(openNative, result.available ? nativeLabel : result.message || nativeLabel);
        }
        return;
    }
    if (result?.id !== current) return;
    if (result.type === 'exportDxfDone') {
        dxfExport.disabled = !viewer;
        return;
    }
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
        if (result.id !== current) return;
        if (result.diagnostic) {
            sourceLines = String(result.text ?? '').split(/\r?\n/);
            showStatus(diagnosticsText, diagnosticsError);
            return;
        }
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
            if (openNative && language?.value === 'auto' && effectiveLanguage) {
                api.postMessage({ type: 'nativeState', id: current, language: effectiveLanguage });
            }
            diagnosticEntries = trace.diagnosticEntries ?? [];
            automatic.textContent = trace.controller ? `${automaticLabel} · ${trace.controller}` : automaticLabel;
            if (!trace.cutting.byteLength && !trace.rapid.byteLength) {
                reportError(new Error([empty, ...(trace.diagnostics ?? [])].join('\n')));
                return;
            }
            const { traceViewer } = await import('./geometry.js');
            signal.throwIfAborted();
            viewer = traceViewer(viewport, trace, 'xy', isPressed(rapid), false, savedView('camera'));
            readMotion = traceReadout(trace);
            updateStyle();
            viewer.dashed?.(isPressed(byId('dashed')));
            showTraceControls(viewer.motionCount);
            setViewControls(true);
            if (!sourceLinesRequested) {
                sourceLinesRequested = true;
                api.postMessage({ type: 'sourceText', id: current, diagnostic: true });
            }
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
            const drawing = await drawingView(
                viewport,
                drawingArchive === 'true' ? result.project : data,
                signal,
                document.body.dataset.sourceName,
                savedView('drawingCamera'),
                savedView('camera'),
            );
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
            if (dxfExport) dxfExport.disabled = false;
        }
        showTraceControls(viewer.motionCount);
        showStatus(viewer.notice, Boolean(viewer.traceError));
        setViewControls(true);
        for (const button of exports) button.disabled = false;
        api.postMessage({ type: 'ready', id: current, canSelect: Boolean(viewer.pick) });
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
dxfExport?.addEventListener('click', () => {
    const page = viewer?.pageNumber;
    if (!Number.isSafeInteger(page) || page < 1) return;
    dxfExport.disabled = true;
    api.postMessage({ type: 'exportPdfDxf', id: current, page });
});
byId('fit').addEventListener('click', () => viewer?.fit());
byId('plus').addEventListener('click', () => viewer?.zoom(1.25));
byId('minus').addEventListener('click', () => viewer?.zoom(0.8));
function updateStyle() {
    if (language) viewer?.style?.(byId('feedColor').value, byId('rapidColor').value, diagnosticsVisible);
}
let down;
viewport.addEventListener('pointerdown', (event) => {
    down = [event.clientX, event.clientY];
});
viewport.addEventListener('click', (event) => {
    if (!language || !down || Math.hypot(event.clientX - down[0], event.clientY - down[1]) > 4) return;
    const line = viewer?.pick?.(event);
    if (line) {
        lastRevealedLine = undefined;
        focusLine(line);
        api.postMessage({ type: 'pickLine', line });
    }
});
byId('dashed')?.addEventListener('click', () => {
    const control = byId('dashed');
    const enabled = !isPressed(control);
    control.setAttribute('aria-pressed', String(enabled));
    viewer?.dashed?.(enabled);
});
byId('feedColor')?.addEventListener('input', updateStyle);
byId('rapidColor')?.addEventListener('input', updateStyle);
byId('arcType')?.addEventListener('change', load);
language?.addEventListener('change', () => {
    kinematics.value = '';
    kinematics.disabled = kinematics.options.length === 1 || language.value === 'fanuc_turn';
    load();
});
kinematics?.addEventListener('change', () => {
    if (kinematics.value) language.value = 'fanuc_mill';
    load();
});
rapid?.addEventListener('click', () => {
    const enabled = !isPressed(rapid);
    rapid.setAttribute('aria-pressed', String(enabled));
    viewer?.showRapid(enabled);
});
tracePosition?.addEventListener('input', () => {
    updateTracePosition();
    if (pendingSeek !== undefined) return;
    pendingSeek = requestAnimationFrame(() => {
        pendingSeek = undefined;
        const line = viewer?.seek?.(tracePosition.valueAsNumber);
        if (format !== 'nc' || !Number.isSafeInteger(line) || line < 1 || line === lastRevealedLine) return;
        lastRevealedLine = line;
        api.postMessage({ type: 'revealTraceLine', id: current, line });
    });
});
wireframe?.addEventListener('click', () => {
    showWireframe = !showWireframe;
    wireframe.setAttribute('aria-pressed', String(showWireframe));
    void updateWireframe();
});
plane?.addEventListener('change', () => viewer?.setOrientation(plane.value));
window.addEventListener('pagehide', reset, { once: true });
load();
