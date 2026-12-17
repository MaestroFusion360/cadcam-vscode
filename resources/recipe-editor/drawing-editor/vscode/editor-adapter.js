// @ts-check
import { errorMessage } from '../../js/core/errors.js';
import { initializeDrawing } from '../app.js';
import { createRequestWatchdog } from '../../js/core/request-watchdog.js';

import { element, setStatus } from '../../js/core/dom.js';
import { applyStaticLabels, L, setLabels, template } from '../i18n.js';

/**
 * @param {import("../../js/core/messages.js").DrawingBridge} bridge
 */
export function startDrawingEditor({ post: send, onMessage }) {
    let drawing;
    let mode;
    let live = false;
    let applying = false;
    let loaded = false;
    let opening = false;
    let saving = false;
    const busy = () => opening || applying || saving;
    let applyButton;

    const status = (text, error = false) => setStatus(text, error ? 'error' : '');
    const watch = createRequestWatchdog(() =>
        status(L('The operation is still pending. Cancel it in VS Code or close the editor.'), true),
    );

    function save() {
        if (element('text-dialog').open || element('tolerance-dialog').open) return;
        if (live || !drawing || !loaded || busy()) return;
        try {
            const payload = mode === 'inspect' ? drawing.inspect() : drawing.getEditableFile();
            saving = true;
            updateButtons();
            send({ type: 'save', document: payload });
        } catch (error) {
            saving = false;
            updateButtons();
            status(errorMessage(error), true);
        }
    }

    function apply() {
        if (element('text-dialog').open || element('tolerance-dialog').open) return;
        if (!drawing || !loaded || busy()) return;
        try {
            const dxf = drawing.exportDXF();
            applying = true;
            updateButtons();
            send({ type: 'apply', dxf });
        } catch (error) {
            applying = false;
            updateButtons();
            status(errorMessage(error), true);
        }
    }

    /**
     * @param {"open" | "new"} type
     */
    function requestDocument(type) {
        if (element('text-dialog').open || element('tolerance-dialog').open) return;
        if (!drawing || busy()) return;
        opening = true;
        updateButtons();
        try {
            send({ type, dirty: drawing.isDirty() });
        } catch (error) {
            opening = false;
            updateButtons();
            status(errorMessage(error), true);
        }
    }

    function setInspectionMode() {
        for (const id of ['new', 'open', 'export', 'undo', 'redo', 'copySel', 'pasteSel', 'addLayer', 'assignLayer']) {
            element(id).hidden = true;
        }
        element('drawing-tool-groups').hidden = true;
        element('inspection-summary').hidden = false;
        element('coordinate').disabled = true;
        element('command-parameters').hidden = true;
        element('object-snaps').hidden = true;
    }

    /**
     * @param {Extract<import("../../js/core/messages.js").DrawingHostMessage, { type: "init" }>} data
     */
    function init(data) {
        mode = data.mode;
        live = data.live === true;
        setLabels(data.labels);
        document.documentElement.lang = data.locale || 'en';
        applyStaticLabels();
        drawing = initializeDrawing({ inspecting: mode === 'inspect', onNew: () => requestDocument('new') });
        drawing.setNativeDrawing(data.native);
        document.title = data.title;
        element('mode-title').textContent = data.title;
        if (mode === 'inspect') {
            const save = element('save');
            save.title = L('Save JSON…');
            save.setAttribute('aria-label', save.title);
        }
        element('save').onclick = save;
        element('open').onclick = () => requestDocument('open');
        const closeButton = element('close-drawing');
        closeButton.textContent = mode === 'inspect' ? L('Close') : L('Cancel');
        closeButton.onclick = () => send({ type: 'cancel' });
        closeButton.hidden = false;
        if (mode === 'inspect') setInspectionMode();
        else {
            element('status').textContent = '';
            applyButton = element('apply-drawing');
            applyButton.onclick = apply;
            applyButton.hidden = false;
        }
        if (data.live) element('save').hidden = true;
        loaded = mode === 'create' || data.live === true;
        opening = !loaded;
        updateButtons();
    }

    function updateButtons() {
        watch(busy());
        element('recipe-header').inert = busy();
        element('recipe-workspace').inert = busy() || !loaded;
        element('save').disabled = !loaded || busy();
        element('open').disabled = busy();
        if (applyButton) applyButton.disabled = !loaded || busy();
    }

    /**
     * @param {Extract<import("../../js/core/messages.js").DrawingHostMessage, { type: "loaded" }>} data
     */
    function receiveDrawing(data) {
        try {
            if (typeof data.drawing === 'string') drawing.openDXF(data.drawing);
            else drawing.openJSON(data.document);
            loaded = true;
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
            const key = event.key.toLowerCase();
            const modified = event.ctrlKey || event.metaKey;
            if ((element('text-dialog').open || element('tolerance-dialog').open) && modified && key === 's') {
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
    const rendered = (id) => {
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
        switch (data.type) {
            case 'live-error':
                status(data.message, true);
                break;
            case 'loaded':
                receiveDrawing(data);
                rendered(data.liveFrame);
                break;
            case 'new-approved':
                drawing.newDrawing();
                loaded = true;
                status('');
                break;
            case 'open-finished':
                opening = false;
                updateButtons();
                if (data.error) status(data.error, true);
                break;
            case 'save-finished':
                saving = false;
                updateButtons();
                if (data.error) status(data.error, true);
                break;
            case 'apply-finished':
                applying = false;
                updateButtons();
                if (data.error) status(data.error, true);
                break;
            case 'saved':
                if (!saving) break;
                if (mode !== 'inspect') drawing.markSaved();
                status(template('Saved JSON to {0}', data.path));
                break;
        }
    });
}
