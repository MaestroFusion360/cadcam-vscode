/* global acquireVsCodeApi */
import { MiniCAD } from './app.js';

(() => {
    'use strict';

    if (typeof acquireVsCodeApi !== 'function') return;
    const vscode = acquireVsCodeApi();
    const element = (id) => document.getElementById(id);
    const send = (payload) => vscode.postMessage(payload);
    const toolbar = document.querySelector('header');
    let mode;
    let labels;
    let applying = false;
    let loaded = false;
    let opening = false;
    let applyButton;

    function status(text, error = false) {
        const target = element('status');
        target.textContent = text;
        target.classList.toggle('error', error);
    }

    function addButton(label, action, primary = false) {
        const button = document.createElement('button');
        button.textContent = label;
        if (primary) button.className = 'primary';
        button.id = primary ? 'apply-drawing' : 'close-drawing';
        button.addEventListener('click', action);
        toolbar.querySelector('.header-actions').append(button);
        return button;
    }

    function save() {
        if (!loaded) return;
        const document = mode === 'inspect' ? MiniCAD.inspect() : MiniCAD.getEditableFile();
        send({ type: 'save', document });
    }

    function apply() {
        if (!loaded || applying || opening) return;
        try {
            const dxf = MiniCAD.exportDXF();
            applying = true;
            updateButtons();
            send({ type: 'apply', dxf });
        } catch (error) {
            status(error.message, true);
        }
    }

    function open() {
        if (opening || applying) return;
        opening = true;
        updateButtons();
        send({ type: 'open', dirty: MiniCAD.isDirty() });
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
        const freezeProperties = () => {
            for (const field of document.querySelectorAll(
                '#properties input, #properties textarea, #properties button, #layers input',
            )) {
                if (field.title !== 'Visibility') field.disabled = true;
            }
        };
        const observer = new MutationObserver(freezeProperties);
        for (const id of ['properties', 'layers']) observer.observe(element(id), { childList: true });
        freezeProperties();
    }

    function setEditingMode() {
        element('grid-step-field').before(element('grid-toggle'));
        const coordinateField = element('coordinate-field');
        coordinateField.append(element('coordinate'));
        coordinateField.hidden = element('mode').textContent === 'Select';
        const feedback = element('status');
        feedback.textContent = '';
        element('parameter-status').append(feedback);
        element('command-bar').remove();
    }

    function init(data) {
        mode = data.mode;
        labels = data.labels;
        MiniCAD.setNativeDrawing(data.native);
        document.title = data.title;
        toolbar.querySelector('b').textContent = data.title;
        if (mode === 'inspect') element('save').title = labels.report;
        element('save').onclick = save;
        element('open').onclick = open;
        addButton(mode === 'inspect' ? labels.close : labels.cancel, () => send({ type: 'cancel' }));
        if (mode === 'inspect') setInspectionMode();
        else {
            setEditingMode();
            applyButton = addButton(labels.apply, apply, true);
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
            if (typeof data.drawing === 'string') MiniCAD.openDXF(data.drawing);
            else MiniCAD.openJSON(data.document);
            loaded = true;
            updateButtons();
            const report = MiniCAD.inspect();
            const retained = report.retained_entities?.join(', ');
            const preserved = retained ? `${labels.retained} · ${retained}` : '';
            status(mode === 'inspect' || !preserved ? data.source : `${data.source} · ${preserved}`);
            if (mode !== 'inspect') return;
            const summary = element('inspection-summary');
            const heading = document.createElement('div');
            heading.className = 'toolTitle';
            heading.textContent = labels.properties;
            summary.replaceChildren(heading);
            for (const text of [
                data.source,
                `${report.entity_count} ${labels.entities}`,
                `${report.layers.length} ${labels.layers}`,
                `${report.contour_details.length} ${labels.contours}`,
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

    window.addEventListener('message', ({ data }) => {
        if (data?.type === 'init' && !mode) init(data);
        else if (data?.type === 'loaded') receiveDrawing(data);
        else if (data?.type === 'open-finished') {
            opening = false;
            updateButtons();
        } else if (data?.type === 'apply-finished') {
            applying = false;
            updateButtons();
            if (data.error) status(data.error, true);
        } else if (data?.type === 'saved') {
            status(labels.saved.replace('{path}', () => data.path));
        }
    });

    send({ type: 'ready' });
})();
