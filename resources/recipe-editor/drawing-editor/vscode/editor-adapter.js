import { initializeDrawing } from '../app.js';

import { element, setStatus } from '../../js/core/dom.js';
import { applyStaticLabels, L, setLabels, template } from '../i18n.js';

export function startDrawingEditor({ post: send, onMessage }) {
    let drawing;
    let mode;
    let applying = false;
    let loaded = false;
    let opening = false;
    let applyButton;

    const status = (text, error = false) => setStatus(text, error ? 'error' : '');

    function save() {
        if (!drawing || !loaded) return;
        const payload = mode === 'inspect' ? drawing.inspect() : drawing.getEditableFile();
        send({ type: 'save', document: payload });
    }

    function apply() {
        if (!drawing || !loaded || applying || opening) return;
        try {
            const dxf = drawing.exportDXF();
            applying = true;
            updateButtons();
            send({ type: 'apply', dxf });
        } catch (error) {
            status(error.message, true);
        }
    }

    function open() {
        if (!drawing || opening || applying) return;
        opening = true;
        updateButtons();
        send({ type: 'open', dirty: drawing.isDirty() });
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

    function init(data) {
        mode = data.mode;
        setLabels(data.labels);
        document.documentElement.lang = data.locale || 'en';
        applyStaticLabels();
        drawing = initializeDrawing({ inspecting: mode === 'inspect' });
        drawing.setNativeDrawing(data.native);
        document.title = data.title;
        element('mode-title').textContent = data.title;
        if (mode === 'inspect') element('save').title = L('Save JSON…');
        element('save').onclick = save;
        element('open').onclick = open;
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
        loaded = mode === 'create';
        opening = !loaded;
        updateButtons();
    }

    function updateButtons() {
        element('save').disabled = !loaded || opening || applying;
        element('open').disabled = opening || applying;
        if (applyButton) applyButton.disabled = !loaded || opening || applying;
    }

    function receiveDrawing(data) {
        try {
            if (typeof data.drawing === 'string') drawing.openDXF(data.drawing);
            else drawing.openJSON(data.document);
            loaded = true;
            updateButtons();
            const report = drawing.inspect();
            const retained = report.retained_entities?.join(', ');
            const preserved = retained ? `${L('Native entities kept in the drawing')} · ${retained}` : '';
            status(mode === 'inspect' || !preserved ? data.source : `${data.source} · ${preserved}`);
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
            status(error.message, true);
        }
    }

    window.addEventListener(
        'keydown',
        (event) => {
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

    onMessage((data) => {
        if (data.type === 'init') {
            if (!mode && ['create', 'edit', 'inspect'].includes(data.mode)) init(data);
            return;
        }
        if (!drawing) return;
        switch (data.type) {
            case 'loaded':
                receiveDrawing(data);
                break;
            case 'open-finished':
                opening = false;
                updateButtons();
                break;
            case 'apply-finished':
                applying = false;
                updateButtons();
                if (data.error) status(data.error, true);
                break;
            case 'saved':
                status(template('Saved JSON to {0}', data.path));
                break;
        }
    });
}
