import { createDraftView } from '../../shared/core/draft-view.js';
import { errorMessage } from '../../shared/core/errors.js';
import { initializeDrawing } from '../app.js';
import { createRequestWatchdog } from '../../shared/core/request-watchdog.js';

import { element, setStatus, shortcutKey } from '../../shared/core/dom.js';
import { applyStaticLabels, L, setLabels, template } from '../i18n.js';
import { performDebugAction } from '../../shared/core/test-probe.js';

/**
 * @param {unknown} value
 * @returns {value is import("../types.js").EditableDrawingFile}
 */
function isEditableDrawingFile(value: unknown): value is import('../types.js').EditableDrawingFile {
    if (!value || typeof value !== 'object') return false;
    if (!('format' in value) || value.format !== 'MiniCAD-JS') return false;
    if (!('version' in value) || value.version !== 1) return false;
    if ('dxf' in value) return typeof value.dxf === 'string';
    return (
        'entities' in value &&
        Array.isArray(value.entities) &&
        'layers' in value &&
        !!value.layers &&
        typeof value.layers === 'object' &&
        !Array.isArray(value.layers)
    );
}

/**
 * @param {unknown} value
 * @returns {import("../types.js").EditableDrawingFile}
 */
function editableDrawingFile(value: unknown): import('../types.js').EditableDrawingFile {
    if (!isEditableDrawingFile(value)) throw Error(L('Invalid document'));
    return value;
}

/**
 * @param {import("../../shared/core/messages.js").DrawingBridge} bridge
 */
export function startDrawingEditor({
    post: send,
    onMessage,
    getState = () => undefined,
    setState = (state) => state,
}: import('../../shared/core/messages.js').DrawingBridge) {
    /** @type {ReturnType<typeof initializeDrawing> | undefined} */
    let drawing: ReturnType<typeof initializeDrawing> | undefined;
    /**
     * @type {string}
     */
    let mode: string;
    let live = false;
    let loaded = false;
    /** @type {'open'|'apply'|'save'|'save-dxf'|'cancel'|'agent'|undefined} */
    let operation: 'open' | 'apply' | 'save' | 'save-dxf' | 'cancel' | 'agent' | undefined;
    const busy = () => operation !== undefined;
    /** @type {HTMLButtonElement | undefined} */
    let applyButton: HTMLButtonElement | undefined;
    let documentSource = '';
    let restored = false;
    let debug = false;
    /**
     * @type {number | undefined}
     */
    let draftTimer: number | undefined;
    const views = createDraftView();
    /** @type {object | undefined} */
    let revision: object | undefined;
    /** @type {import('../types.js').EditableDrawingFile | undefined} */
    let cachedFile: import('../types.js').EditableDrawingFile | undefined;
    // Several hide/unload events may run after VS Code has already seeded the next frame.
    let pendingFile = false;
    let cameraOnly = false;
    function persistDraft(includeHistory = false) {
        clearTimeout(draftTimer);
        draftTimer = undefined;
        if (!drawing || !loaded || live || mode === 'inspect') return;
        try {
            if (cameraOnly && !includeHistory) return views.save({ view: drawing.getViewport() }, true);
            const view = drawing.getViewState(includeHistory);
            const current = drawing.getRevision();
            if (!includeHistory && revision === current) {
                views.save({ ...view, dirty: drawing.isDirty() });
                return;
            }
            const file =
                revision === current && cachedFile ? cachedFile : editableDrawingFile(drawing.getEditableFile(true));
            const saved = setState({
                version: 1,
                mode: 'drawing',
                source: documentSource,
                viewKey: views.key,
                file,
                dirty: drawing.isDirty(),
                ...view,
            });
            pendingFile = includeHistory && (pendingFile || current !== revision);
            cachedFile = file;
            revision = current;
            views.clear();
            if (includeHistory) views.checkpoint(pendingFile ? saved : { ...view, dirty: saved.dirty });
        } catch (error) {
            console.error('Could not persist the drawing draft:', error);
        }
    }
    const scheduleDraft = () => {
        cameraOnly = false;
        draftTimer ??= setTimeout(persistDraft, 1000);
    };
    const scheduleCamera = () => {
        if (draftTimer !== undefined) return;
        cameraOnly = true;
        draftTimer = setTimeout(persistDraft, 1000);
    };
    for (const event of ['wheel', 'pointermove']) document.addEventListener?.(event, scheduleCamera, { passive: true });
    const flush = () => persistDraft(true);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener?.('visibilitychange', () => {
        if (document.hidden) flush();
    });
    for (const event of ['click', 'change', 'input', 'pointerup', 'keydown'])
        document.addEventListener?.(event, scheduleDraft, { passive: true });

    /**
     * @param {string} text
     * @param {boolean} [error]
     */
    const status = (text: string, error: boolean = false) => setStatus(text, error ? 'error' : '');
    const watch = createRequestWatchdog(() =>
        status(L('The operation is still pending. Cancel it in VS Code or close the editor.'), true),
    );

    function save() {
        if (
            element('sheet-dialog').open ||
            element('hatch-dialog').open ||
            element('text-dialog').open ||
            element('tolerance-dialog').open
        )
            return;
        if (live || !drawing || !loaded || busy()) return;
        try {
            if (mode !== 'inspect') drawing.finishMacro();
            const payload = mode === 'inspect' ? drawing.inspect() : editableDrawingFile(drawing.getEditableFile());
            operation = 'save';
            updateButtons();
            send({ type: 'save', document: payload });
        } catch (error) {
            operation = undefined;
            updateButtons();
            status(errorMessage(error), true);
        }
    }

    function apply() {
        if (
            element('sheet-dialog').open ||
            element('hatch-dialog').open ||
            element('text-dialog').open ||
            element('tolerance-dialog').open
        )
            return;
        if (!drawing || !loaded || busy()) return;
        try {
            drawing.finishMacro();
            const dxf = drawing.exportDXF();
            operation = 'apply';
            updateButtons();
            send({ type: 'apply', dxf });
        } catch (error) {
            operation = undefined;
            updateButtons();
            status(errorMessage(error), true);
        }
    }

    function saveDxf() {
        if (
            element('sheet-dialog').open ||
            element('hatch-dialog').open ||
            element('text-dialog').open ||
            element('tolerance-dialog').open
        )
            return;
        if (live || !drawing || !loaded || busy()) return;
        try {
            drawing.finishMacro();
            const dxf = drawing.exportDXF();
            operation = 'save-dxf';
            updateButtons();
            send({ type: 'save-dxf', dxf });
        } catch (error) {
            operation = undefined;
            updateButtons();
            status(errorMessage(error), true);
        }
    }

    /**
     * @param {"open" | "new" | "cancel"} type
     */
    function requestDocument(type: 'open' | 'new' | 'cancel') {
        if (
            element('sheet-dialog').open ||
            element('hatch-dialog').open ||
            element('text-dialog').open ||
            element('tolerance-dialog').open
        )
            return;
        if (!drawing || busy()) return;
        operation = type === 'cancel' ? 'cancel' : 'open';
        updateButtons();
        try {
            send({ type, dirty: drawing.isDirty() });
        } catch (error) {
            operation = undefined;
            updateButtons();
            status(errorMessage(error), true);
        }
    }

    function setInspectionMode() {
        for (const id of [
            'new',
            'open',
            'save-dxf',
            'export',
            'undo',
            'redo',
            'copySel',
            'pasteSel',
            'addLayer',
            'assignLayer',
        ]) {
            element(id).hidden = true;
        }
        element('drawing-tool-groups').hidden = true;
        element('inspection-summary').hidden = false;
        element('coordinate').disabled = true;
        element('command-parameters').hidden = true;
        element('object-snaps').hidden = true;
    }

    /**
     * @param {Extract<import("../../shared/core/messages.js").DrawingHostMessage, { type: "debug-request" }>} request
     */
    function debugRequest(
        request: Extract<import('../../shared/core/messages.js').DrawingHostMessage, { type: 'debug-request' }>,
    ) {
        if (!debug) return;
        try {
            if (request.action !== 'snapshot') performDebugAction(request);
            const draft = views.read(getState());
            send({
                type: 'debug-response',
                id: request.id,
                state: {
                    mode,
                    loaded,
                    live,
                    documentSource,
                    dirty: drawing?.isDirty(),
                    view: drawing?.getViewState(),
                    document: drawing?.getDocument(),
                    draft: draft
                        ? {
                              version: draft.version,
                              mode: draft.mode,
                              source: draft.source,
                              dirty: draft.dirty,
                              selection: draft.selection,
                              tool: draft.tool,
                              grid: draft.grid,
                              displayUnit: draft.displayUnit,
                              history: draft.history
                                  ? {
                                        undo: draft.history.undo.length,
                                        redo: draft.history.redo.length,
                                    }
                                  : undefined,
                          }
                        : null,
                },
            });
        } catch (error) {
            send({ type: 'debug-response', id: request.id, error: errorMessage(error) });
        }
    }

    /**
     * @param {Extract<import("../../shared/core/messages.js").DrawingHostMessage, { type: "init" }>} data
     */
    function init(data: Extract<import('../../shared/core/messages.js').DrawingHostMessage, { type: 'init' }>) {
        mode = data.mode;
        live = data.live === true;
        debug = data.debug === true;
        setLabels(data.labels);
        document.documentElement.lang = data.locale || 'en';
        applyStaticLabels();
        documentSource = data.documentSource ?? '';
        drawing = initializeDrawing({
            inspecting: mode === 'inspect',
            onNew: () => requestDocument('new'),
            onChange: scheduleDraft,
            copyProperties: (properties) => send({ type: 'copy-properties', properties }),
            requestProperties: (id) => send({ type: 'paste-properties', id }),
        });
        drawing.setNativeDrawing(data.native);
        document.title = data.title;
        element('mode-title').textContent = data.title;
        if (mode === 'inspect') {
            const save = element('save');
            save.title = L('Save JSON…');
            save.setAttribute('aria-label', save.title);
        }
        element('save').onclick = save;
        element('save-dxf').onclick = saveDxf;
        element('open').onclick = () => requestDocument('open');
        const closeButton = element('close-drawing');
        closeButton.textContent = mode === 'inspect' ? L('Close') : L('Cancel');
        closeButton.onclick = () => requestDocument('cancel');
        closeButton.hidden = false;
        if (mode === 'inspect') setInspectionMode();
        else {
            element('status').textContent = '';
            applyButton = element('apply-drawing');
            applyButton.onclick = apply;
            applyButton.hidden = false;
        }
        if (data.live) {
            element('save').hidden = true;
            element('save-dxf').hidden = true;
        }
        loaded = mode === 'create' || data.live === true;
        operation = loaded ? undefined : 'open';
        if (!live && mode !== 'inspect') {
            if (mode === 'create') {
                drawing.applyDefaults();
                status('');
            }
            const stored = getState();
            const draft = views.restore(stored);
            if (draft?.version === 1 && draft.mode === 'drawing' && draft.source === documentSource) {
                try {
                    drawing.openJSON(draft.file);
                    if (draft.dirty) drawing.markUnsaved();
                    loaded = true;
                    operation = undefined;
                    restored = Boolean(data.documentSource);
                    drawing.restoreViewState(draft);
                    views.resume(draft.viewKey);
                    if (draft.viewKey) {
                        revision = drawing.getRevision();
                        cachedFile = draft.file;
                        pendingFile = stored?.file !== draft.file;
                    }
                } catch (error) {
                    status(errorMessage(error), true);
                }
            }
        }
        scheduleDraft();
        updateButtons();
    }

    function updateButtons() {
        watch(busy());
        element('recipe-header').inert = busy();
        element('recipe-workspace').inert = busy() || !loaded;
        element('save').disabled = !loaded || busy();
        element('save-dxf').disabled = !loaded || busy();
        element('open').disabled = busy();
        if (applyButton) applyButton.disabled = !loaded || busy();
    }

    /**
     * @param {Extract<import("../../shared/core/messages.js").DrawingHostMessage, { type: "loaded" }>} data
     */
    function receiveDrawing(
        data: Extract<import('../../shared/core/messages.js').DrawingHostMessage, { type: 'loaded' }>,
    ) {
        if (restored) {
            restored = false;
            return;
        }
        if (!drawing) return;
        try {
            if (typeof data.drawing === 'string') drawing.openDXF(data.drawing);
            else drawing.openJSON(data.document);
            loaded = true;
            documentSource = data.documentSource ?? documentSource;
            if (data.documentSource) send({ type: 'opened', documentSource });
            scheduleDraft();
            updateButtons();
            const report = drawing.inspect();
            const retained = report.retained_entities?.join(', ');
            const preserved = retained ? `${L('Native entities kept in the drawing')} · ${retained}` : '';
            const warning = report.incomplete_references
                ? L('Some block references are only partially displayed.')
                : '';
            status([data.source, preserved, warning].filter(Boolean).join(' · '), Boolean(warning));
            if (mode !== 'inspect') return;
            const summary = element('inspection-summary');
            const heading = document.createElement('div');
            heading.className = 'toolTitle';
            heading.textContent = L('Drawing properties');
            summary.replaceChildren(heading);
            for (const text of [
                data.source,
                `${report.entity_count} ${L('entities')}`,
                `${report.layers.length} ${L('Layers')}`,
                `${report.contour_details.length} ${L('Contours')}`,
                preserved,
            ]) {
                if (!text) continue;
                const row = document.createElement('p');
                row.textContent = text;
                summary.append(row);
            }
        } catch (error) {
            status(errorMessage(error), true);
        }
    }

    window.addEventListener(
        'keydown',
        (event) => {
            if (busy() || (mode && !loaded)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
            const key = shortcutKey(event);
            const modified = event.ctrlKey || event.metaKey;
            if (
                (element('sheet-dialog').open ||
                    element('hatch-dialog').open ||
                    element('text-dialog').open ||
                    element('tolerance-dialog').open) &&
                modified &&
                key === 's'
            ) {
                event.preventDefault();
                return;
            }
            if (modified && key === 's') {
                event.preventDefault();
                event.stopImmediatePropagation();
                if (mode) save();
            } else if (mode === 'inspect' && (modified ? ['o', 'v', 'z', 'y'].includes(key) : key !== 'escape')) {
                event.stopImmediatePropagation();
                if (['delete', 'backspace'].includes(key)) event.preventDefault();
            }
        },
        true,
    );

    /** @param {number | undefined} id */
    const rendered = (id: number | undefined) => {
        if (id !== undefined)
            requestAnimationFrame(() => requestAnimationFrame(() => send({ type: 'live-rendered', id })));
    };

    onMessage((data) => {
        if (data.type === 'init') {
            if (!mode && ['create', 'edit', 'inspect'].includes(data.mode)) {
                init(data);
                rendered(data.liveFrame);
            }
            return;
        }
        if (!drawing) return;
        if (data.type === 'debug-request') {
            debugRequest(data);
            return;
        }
        switch (data.type) {
            case 'agent-build': {
                if (mode === 'inspect' || busy()) {
                    send({ type: 'agent-built', error: L('Drawing is unavailable') });
                    break;
                }
                const editor = drawing;
                operation = 'agent';
                updateButtons();
                void (async () => {
                    try {
                        const actions = [];
                        for (const [index, action] of data.actions.entries()) {
                            actions.push(editor.applyAgentAction(action));
                            status(index + 1 + '/' + data.actions.length + ' ' + action.op);
                            if (data.previewSteps)
                                await new Promise((resolve) =>
                                    requestAnimationFrame(() => requestAnimationFrame(resolve)),
                                );
                        }
                        send({
                            type: 'agent-built',
                            dxf: editor.exportDXF(),
                            report: { actions, entity_count: editor.getDocument().entities.length },
                        });
                    } catch (error) {
                        send({ type: 'agent-built', error: errorMessage(error) });
                    }
                })();
                break;
            }
            case 'agent-saved':
                operation = undefined;
                drawing.markSaved();
                documentSource = data.path;
                scheduleDraft();
                updateButtons();
                status(template('DXF saved to {0}', data.path));
                break;
            case 'agent-error':
                operation = undefined;
                updateButtons();
                status(data.message, true);
                break;
            case 'graphic-properties':
                drawing.receiveProperties(data.id, data.properties);
                break;
            case 'live-error':
                status(data.message, true);
                break;
            case 'loaded':
                receiveDrawing(data);
                rendered(data.liveFrame);
                break;
            case 'new-approved':
                drawing.newDrawing();
                documentSource = '';
                loaded = true;
                scheduleDraft();
                status('');
                break;
            case 'open-finished':
            case 'cancel-finished':
            case 'save-finished':
            case 'save-dxf-finished':
            case 'apply-finished':
                if (data.type === 'open-finished') restored = false;
                if (operation && data.type !== operation + '-finished') break;
                operation = undefined;
                updateButtons();
                if (data.error) status(data.error, true);
                break;
            case 'saved':
                if (operation === 'save-dxf') {
                    status(template('DXF saved to {0}', data.path));
                    break;
                }
                if (operation !== 'save') break;
                if (mode !== 'inspect') drawing.markSaved();
                scheduleDraft();
                status(template('Saved JSON to {0}', data.path));
                break;
        }
    });
}
