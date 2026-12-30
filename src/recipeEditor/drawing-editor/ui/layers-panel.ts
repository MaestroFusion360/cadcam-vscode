import type { DrawingDocument, DrawingStore, Layer } from '../types.js';
import { element } from '../../shared/core/dom.js';
import { errorMessage, runSafely } from '../../shared/core/errors.js';
import { L, template } from '../i18n.js';

// Owns the active layer and renders the layer list.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {() => void} deps.refresh
 * @param {boolean} deps.inspecting
 * @param {(text: string, error?: boolean) => void} [deps.tell]
 */
export function createLayersPanel({
    store,
    refresh,
    inspecting,
    tell = () => {},
}: {
    store: DrawingStore;
    refresh: () => void;
    inspecting: boolean;
    tell?: (text: string, error?: boolean) => void;
}) {
    let activeLayer = '0';
    /** @type {DrawingDocument | undefined} */
    let renderedDocument: DrawingDocument | undefined;
    let renderedNames = '';
    let renderedSignature = '';
    /** @type {string | undefined} */
    let renderedActive: string | undefined;
    /** @type {Map<string, { row: HTMLDivElement, visibility: HTMLInputElement, lock: HTMLInputElement, color: HTMLInputElement, button: HTMLButtonElement }>} */
    const rows: Map<
        string,
        {
            row: HTMLDivElement;
            visibility: HTMLInputElement;
            lock: HTMLInputElement;
            color: HTMLInputElement;
            button: HTMLButtonElement;
        }
    > = new Map();
    /** @type {HTMLDivElement | undefined} */
    let menu: HTMLDivElement | undefined;
    /** @type {{ focus?: () => void } | null | undefined} */
    let returnFocus: { focus?: () => void } | null | undefined;

    function closeMenu() {
        if (!menu) return;
        menu.hidden = true;
        menu.replaceChildren();
        returnFocus?.focus?.();
        returnFocus = undefined;
    }

    /**
     * @param {string} name
     * @param {number} clientX
     * @param {number} clientY
     */
    function openLayerMenu(name: string, clientX: number, clientY: number) {
        if (inspecting) return;
        const body = document.body;
        if (!body) return;
        if (!menu) {
            menu = document.createElement('div');
            menu.className = 'canvas-menu';
            menu.setAttribute('role', 'menu');
            menu.hidden = true;
            menu.addEventListener('pointerdown', (event) => event.stopPropagation());
            document.addEventListener?.('pointerdown', () => closeMenu());
            document.addEventListener?.('keydown', (event) => {
                if (event.key === 'Escape') closeMenu();
            });
        }
        if (!menu.isConnected) body.append(menu);
        const selected = store.selectedEntities();
        const layer = store.document.layers[name];
        const movable = selected.some((entity) => entity.layer !== name);
        closeMenu();
        returnFocus = document.activeElement as { focus?: () => void } | null;
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'canvas-menu-item';
        item.setAttribute('role', 'menuitem');
        const label = document.createElement('span');
        label.className = 'menu-label';
        label.textContent = L('Move selection to this layer');
        item.append(label);
        item.disabled = !layer || layer.locked || !layer.visible || !selected.length || !movable;
        item.onclick = () => {
            closeMenu();
            runSafely(
                () =>
                    store.change(() => {
                        const entities = store.selectedEntities();
                        if (!entities.length) throw Error(L('Select entities'));
                        for (const entity of entities) entity.layer = name;
                    }, store.selection),
                (error) => tell(errorMessage(error), true),
            );
            refresh();
        };
        menu.append(item);
        menu.hidden = false;
        const width = menu.offsetWidth || 210;
        const height = menu.offsetHeight || 0;
        const viewportWidth = globalThis.window?.innerWidth || 1024;
        const viewportHeight = globalThis.window?.innerHeight || 768;
        menu.style.left = `${Math.max(4, Math.min(clientX, viewportWidth - width - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(clientY, viewportHeight - height - 4))}px`;
        item.focus();
    }

    /**
     * @param {string} name
     * @param {Layer} layer
     */
    function layerRow(name: string, layer: Layer) {
        const row = document.createElement('div');
        row.className = 'layer';
        row.classList.toggle('layerHidden', !layer.visible);
        row.classList.toggle('layerLocked', layer.locked);
        const visibility = document.createElement('input');
        visibility.type = 'checkbox';
        visibility.className = 'layer-visibility';
        visibility.checked = layer.visible;
        visibility.title = L('Visibility');
        visibility.setAttribute('aria-label', `${visibility.title}: ${name}`);
        visibility.onchange = () => store.change(() => (layer.visible = visibility.checked), []);
        const lock = document.createElement('input');
        lock.type = 'checkbox';
        lock.className = 'layer-lock';
        lock.disabled = inspecting;
        lock.checked = layer.locked;
        lock.title = L('Lock');
        lock.setAttribute('aria-label', `${lock.title}: ${name}`);
        lock.onchange = () => store.change(() => (layer.locked = lock.checked), []);
        const color = document.createElement('input');
        color.type = 'color';
        color.disabled = inspecting;
        color.value = layer.color;
        color.title = L('Color');
        color.setAttribute('aria-label', `${color.title}: ${name}`);
        color.onchange = () => store.change(() => (layer.color = color.value), []);
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = name;
        button.title = name;
        button.setAttribute('aria-label', `${L('Layer')}: ${name}`);
        button.onclick = () => {
            activeLayer = name;
            refresh();
        };
        button.oncontextmenu = (event) => {
            event.preventDefault();
            event.stopPropagation();
            openLayerMenu(name, event.clientX, event.clientY);
        };
        row.append(button, visibility, lock, color);
        return { row, visibility, lock, color, button };
    }

    /** @param {[string, Layer][]} entries */
    function buildRows(entries: [string, Layer][]) {
        const list = element('layers');
        list.replaceChildren();
        rows.clear();
        for (const [name, layer] of entries) {
            const controls = layerRow(name, layer);
            rows.set(name, controls);
            list.append(controls.row);
        }
    }

    /** @param {[string, Layer][]} entries */
    function updateRows(entries: [string, Layer][]) {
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
        for (const [name, row] of rows) {
            const active = name === activeLayer;
            row.row.classList.toggle('layerActive', active);
            row.button.classList.toggle('layerActive', active);
            row.button.setAttribute('aria-pressed', String(active));
        }
        updateAssignment();
    }

    function updateAssignment() {
        const button = element('assignLayer');
        const layer = store.document.layers[activeLayer];
        const movable = store.selectedEntities().some((entity) => entity.layer !== activeLayer);
        button.disabled = !layer || layer.locked || !layer.visible || !movable;
        const label = template(L('Move selection to layer {0}'), activeLayer);
        button.textContent = label;
        button.title = label;
    }

    function render() {
        if (menu && !menu.hidden) closeMenu();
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
        updateAssignment();
    }

    /** @param {string} name */
    function setActiveLayer(name: string) {
        activeLayer = name;
        renderedActive = undefined;
    }

    return {
        getActiveLayer: () => activeLayer,
        render,
        setActiveLayer,
    };
}
