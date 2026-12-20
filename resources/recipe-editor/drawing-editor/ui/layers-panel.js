// @ts-check
/** @import { DrawingDocument, DrawingStore, Layer } from '../types.js' */
import { element } from '../../js/core/dom.js';
import { L } from '../i18n.js';

// Owns the active layer and renders the layer list.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {() => void} deps.refresh
 * @param {boolean} deps.inspecting
 */
export function createLayersPanel({ store, refresh, inspecting }) {
    let activeLayer = '0';
    /** @type {DrawingDocument | undefined} */
    let renderedDocument;
    let renderedNames = '';
    let renderedSignature = '';
    /** @type {string | undefined} */
    let renderedActive;
    /** @type {Map<string, { row: HTMLDivElement, visibility: HTMLInputElement, lock: HTMLInputElement, color: HTMLInputElement, button: HTMLButtonElement }>} */
    const rows = new Map();

    /**
     * @param {string} name
     * @param {Layer} layer
     */
    function layerRow(name, layer) {
        const row = document.createElement('div');
        row.className = 'layer';
        row.classList.toggle('layerHidden', !layer.visible);
        row.classList.toggle('layerLocked', layer.locked);
        const visibility = document.createElement('input');
        visibility.type = 'checkbox';
        visibility.checked = layer.visible;
        visibility.title = L('Visibility');
        visibility.setAttribute('aria-label', `${visibility.title}: ${name}`);
        visibility.onchange = () => store.change(() => (layer.visible = visibility.checked));
        const lock = document.createElement('input');
        lock.type = 'checkbox';
        lock.disabled = inspecting;
        lock.checked = layer.locked;
        lock.title = L('Lock');
        lock.setAttribute('aria-label', `${lock.title}: ${name}`);
        lock.onchange = () => store.change(() => (layer.locked = lock.checked));
        const color = document.createElement('input');
        color.type = 'color';
        color.disabled = inspecting;
        color.value = layer.color;
        color.title = L('Color');
        color.setAttribute('aria-label', `${color.title}: ${name}`);
        color.onchange = () => store.change(() => (layer.color = color.value));
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = name;
        button.title = name;
        button.setAttribute('aria-label', `${L('Layer')}: ${name}`);
        button.onclick = () => {
            activeLayer = name;
            refresh();
        };
        row.append(visibility, lock, color, button);
        return { row, visibility, lock, color, button };
    }

    /** @param {[string, Layer][]} entries */
    function buildRows(entries) {
        const list = element('layers');
        list.replaceChildren();
        rows.clear();
        for (const [name, layer] of entries) {
            const controls = layerRow(name, layer);
            rows.set(name, controls);
            list.append(controls.row);
        }
        const select = element('layerSelect');
        select.replaceChildren();
        for (const [name] of entries) select.add(new Option(name, name));
    }

    /** @param {[string, Layer][]} entries */
    function updateRows(entries) {
        for (const [name, layer] of entries) {
            const row = rows.get(name);
            if (!row) continue;
            row.visibility.checked = layer.visible;
            row.lock.disabled = inspecting;
            row.lock.checked = layer.locked;
            row.color.disabled = inspecting;
            row.color.value = layer.color;
            row.row.classList.toggle('layerHidden', !layer.visible);
            row.row.classList.toggle('layerLocked', layer.locked);
        }
    }

    function updateActive() {
        const select = element('layerSelect');
        select.value = activeLayer;
        for (const [name, row] of rows) {
            const active = name === activeLayer;
            row.row.classList.toggle('layerActive', active);
            row.button.classList.toggle('layerActive', active);
            row.button.setAttribute('aria-pressed', String(active));
        }
    }

    function render() {
        if (!store.document.layers[activeLayer]) activeLayer = '0';
        const entries = Object.entries(store.document.layers);
        const names = entries.map(([name]) => name).join('\u0000');
        const signature = JSON.stringify(entries);
        const mustRebuild = store.document !== renderedDocument || names !== renderedNames;
        if (mustRebuild) {
            buildRows(entries);
            renderedDocument = store.document;
            renderedNames = names;
            renderedSignature = signature;
        } else if (signature !== renderedSignature) {
            updateRows(entries);
            renderedSignature = signature;
        }
        if (mustRebuild || activeLayer !== renderedActive) {
            updateActive();
            renderedActive = activeLayer;
        }
    }

    /** @param {string} name */
    function setActiveLayer(name) {
        activeLayer = name;
        renderedActive = undefined;
    }

    return {
        getActiveLayer: () => activeLayer,
        render,
        setActiveLayer,
    };
}
