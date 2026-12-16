// @ts-check
/** @import { DrawingStore } from '../types.js' */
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

    function render() {
        const list = element('layers');
        list.replaceChildren();
        const select = element('layerSelect');
        select.replaceChildren();
        for (const [name, layer] of Object.entries(store.document.layers)) {
            select.add(new Option(name, name));
            const row = document.createElement('div');
            row.className = 'layer';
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
            button.textContent = name;
            button.className = name === activeLayer ? 'layerActive' : '';
            button.setAttribute('aria-pressed', String(name === activeLayer));
            button.onclick = () => {
                activeLayer = name;
                refresh();
            };
            row.append(visibility, lock, color, button);
            list.append(row);
        }
        if (!store.document.layers[activeLayer]) activeLayer = '0';
        select.value = activeLayer;
    }

    return {
        getActiveLayer: () => activeLayer,
        render,
        setActiveLayer: (name) => {
            activeLayer = name;
        },
    };
}
