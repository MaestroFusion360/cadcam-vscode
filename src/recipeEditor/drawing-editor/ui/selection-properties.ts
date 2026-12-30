import type { DrawingStore, EntityGeometry, Measurements } from '../types.js';
import { element } from '../../shared/core/dom.js';
import { errorMessage } from '../../shared/core/errors.js';
import { formatNumber } from '../document/units.js';
import { shapeProperties } from '../document/entity-properties.js';
import { L } from '../i18n.js';
import { commandFieldElements, commandFields } from './tool-panel.js';
import { CREATION_FALLBACK_MODES, CREATION_GEOMETRY_MODES, CREATION_OPTIONS } from '../commands/creation.js';

// Mirrors MiniCAD's selection-driven parameter bar. Selecting one supported
// primitive in Select mode switches the command bar to its semantic fields;
// Apply commits one undoable edit, Cancel restores the current geometry values.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {import('../types.js').CommandSession} deps.session
 * @param {EntityGeometry} deps.entities
 * @param {Measurements} deps.measurements
 * @param {boolean} deps.inspecting
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {(shape: import('../types.js').Shape) => void} [deps.finishCreation]
 * @param {() => void} [deps.cancelCreation]
 * @param {() => void} [deps.render]
 * @param {() => void} [deps.refresh]
 */
export function createSelectionProperties({
    store,
    session,
    entities,
    measurements,
    inspecting,
    tell,
    finishCreation = () => {},
    cancelCreation = () => {},
    render = () => {},
    refresh = () => {},
}: {
    store: DrawingStore;
    session: import('../types.js').CommandSession;
    entities: EntityGeometry;
    measurements: Measurements;
    inspecting: boolean;
    tell: (text: string, error?: boolean) => void;
    finishCreation?: (shape: import('../types.js').Shape) => void;
    cancelCreation?: () => void;
    render?: () => void;
    refresh?: () => void;
}) {
    const host = element('selection-properties');
    const panel = element('command-parameters');
    const modeLabel = element('mode');
    let active = false;
    let signature = '';
    let fallbackMode = '';
    /** @type {(() => void) | undefined} */
    let currentApply: (() => void) | undefined;
    /** @type {(() => void) | undefined} */
    let currentCancel: (() => void) | undefined;
    /** @type {WeakSet<Event>} */
    const handled: WeakSet<Event> = new WeakSet();
    let suppressClickUntil = 0;

    /** @param {Event} event */
    function buttonFromEvent(event: Event) {
        const target = event.target as HTMLElement | null;
        return target && typeof target.closest === 'function' ? target.closest('button') : null;
    }

    // Running on pointerdown makes the action work even if a refresh swaps the
    // button before the browser delivers the click. The paired click is ignored.
    host.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        const button = buttonFromEvent(event);
        if (!button) return;
        const action =
            button.id === 'selection-apply'
                ? currentApply
                : button.id === 'selection-cancel'
                  ? currentCancel
                  : undefined;
        if (!action) return;
        suppressClickUntil = Date.now() + 500;
        if (event.cancelable) event.preventDefault();
        action();
    });

    /** @param {Event} event */
    function delegatedButton(event: Event) {
        if (handled.has(event)) return;
        if (Date.now() < suppressClickUntil) {
            suppressClickUntil = 0;
            return;
        }
        const button = buttonFromEvent(event);
        if (!button) return;
        if (button.id === 'selection-apply') currentApply?.();
        else if (button.id === 'selection-cancel') currentCancel?.();
    }

    host.addEventListener('click', delegatedButton);

    // Controls borrowed from the old command panel must stay in the document:
    // the command modules still read them by id even when they are not visible.
    function clearHost() {
        for (const child of [...host.children]) {
            if (child.id && !child.id.startsWith('selection-')) panel.append(child);
        }
        host.replaceChildren();
    }

    function clear() {
        active = false;
        signature = '';
        fallbackMode = '';
        currentApply = undefined;
        currentCancel = undefined;
        session.propertyPreview = undefined;
        clearHost();
        host.hidden = true;
    }

    /** @param {string} mode */
    function renderFallback(mode: string) {
        if (fallbackMode === mode) return;
        fallbackMode = mode;
        active = true;
        signature = 'fallback:' + mode;
        session.propertyPreview = undefined;
        modeLabel.textContent = L(mode);
        clearHost();
        host.hidden = false;
        for (const key of commandFields[mode] ?? []) {
            const id = commandFieldElements[key];
            const node = id ? element(id) : undefined;
            if (!node) continue;
            node.hidden = false;
            host.append(node);
        }
        for (const id of ['apply', 'command-cancel']) {
            const button = element(id);
            button.hidden = false;
            host.append(button);
        }
    }

    /** @param {boolean} [force] */
    function sync(force: boolean = false) {
        if (CREATION_FALLBACK_MODES.has(session.mode)) {
            renderFallback(session.mode);
            return;
        }
        const creating = CREATION_GEOMETRY_MODES.has(session.mode) && Boolean(session.creation);
        if (!creating && session.mode !== 'Select') {
            clear();
            return;
        }
        fallbackMode = '';
        const selected = session.mode === 'Select' ? store.selectedEntities() : [];
        const entity = creating ? session.creation : selected.length === 1 ? selected[0] : undefined;
        const schema = entity ? shapeProperties(entity, entities) : null;
        if (!schema || !entity) {
            clear();
            if (!creating) modeLabel.textContent = L('Select');
            return;
        }
        const shape = schema;
        const current = entity;
        const values = shape.read(current);
        const disabled = inspecting || (!creating && !store.editable(current));
        const nextSignature = JSON.stringify([
            creating ? 'creation:' + session.mode : current.id,
            shape.title,
            measurements.displayUnit,
            disabled,
            shape.fields.map((field) => [field.key, values[field.key]]),
        ]);
        if (!force && active && signature === nextSignature) return;
        active = true;
        signature = nextSignature;
        session.propertyPreview = undefined;
        modeLabel.textContent = creating ? L(session.mode) : L(shape.title);
        clearHost();
        host.hidden = false;

        /** @type {Map<string, HTMLInputElement>} */
        const controls: Map<string, HTMLInputElement> = new Map();
        /** @type {Map<string, string>} */
        const initialTexts: Map<string, string> = new Map();
        for (const field of shape.fields) {
            const label = document.createElement('label');
            label.textContent = L(field.label);
            const input = document.createElement('input');
            input.id = 'selection-property-' + field.key;
            input.type = 'number';
            input.step = 'any';
            input.disabled = disabled;
            input.value =
                field.kind === 'length'
                    ? measurements.lengthText(values[field.key] ?? 0)
                    : formatNumber(values[field.key] ?? 0);
            input.setAttribute('aria-label', L(field.label));
            const unit = document.createElement('span');
            if (field.kind === 'length') {
                unit.dataset.commandUnit = '';
                unit.textContent = measurements.displayUnit;
            } else {
                unit.textContent = '\u00b0';
            }
            label.append(input, unit);
            host.append(label);
            controls.set(field.key, input);
            initialTexts.set(field.key, input.value);
        }
        if (creating) {
            for (const key of CREATION_OPTIONS[session.mode] ?? []) {
                const id = commandFieldElements[key];
                const node = id ? element(id) : undefined;
                if (!node) continue;
                node.hidden = false;
                host.append(node);
            }
        }

        const applyButton = document.createElement('button');
        applyButton.type = 'button';
        applyButton.id = 'selection-apply';
        applyButton.className = 'command-action selection-apply';
        applyButton.title = L('Apply');
        applyButton.setAttribute('aria-label', L('Apply'));
        applyButton.onclick = (event) => {
            if (event) handled.add(event);
            if (Date.now() < suppressClickUntil) {
                suppressClickUntil = 0;
                return;
            }
            apply();
        };

        const cancelButton = document.createElement('button');
        cancelButton.type = 'button';
        cancelButton.id = 'selection-cancel';
        cancelButton.className = 'command-action selection-cancel';
        cancelButton.title = L('Cancel');
        cancelButton.setAttribute('aria-label', L('Cancel'));
        cancelButton.onclick = (event) => {
            if (event) handled.add(event);
            if (Date.now() < suppressClickUntil) {
                suppressClickUntil = 0;
                return;
            }
            cancel();
        };
        currentApply = apply;
        currentCancel = cancel;
        host.append(applyButton, cancelButton);

        function cancel() {
            session.propertyPreview = undefined;
            if (creating) cancelCreation();
            store.setSelection([]);
            refresh();
            render();
        }

        for (const input of controls.values()) {
            input.oninput = preview;
            input.onkeydown = (event) => {
                if (event.key !== 'Enter') return;
                event.preventDefault();
                apply();
            };
        }

        function collectChanges() {
            /** @type {Record<string, number>} */
            const changes: Record<string, number> = {};
            for (const field of shape.fields) {
                const input = controls.get(field.key);
                if (!input || input.value === initialTexts.get(field.key)) continue;
                if (!input.value.trim()) throw Error(L('Enter a value.'));
                const value = Number(input.value);
                if (!Number.isFinite(value)) throw Error(L('Enter a value.'));
                const model = field.kind === 'length' ? value / measurements.factor() : value;
                if (model !== values[field.key]) changes[field.key] = model;
            }
            return changes;
        }

        function preview() {
            if (disabled) return;
            try {
                const changes = collectChanges();
                if (!Object.keys(changes).length) {
                    session.propertyPreview = undefined;
                    render();
                    return;
                }
                const candidate = structuredClone(current) as import('../types.js').DrawingEntity;
                shape.apply(candidate, changes);
                session.propertyPreview = candidate;
                render();
            } catch {
                session.propertyPreview = undefined;
                render();
            }
        }

        function apply() {
            if (disabled) {
                tell(L('Read only'), true);
                return;
            }
            try {
                const changes = collectChanges();
                if (!Object.keys(changes).length && !creating) {
                    session.propertyPreview = undefined;
                    store.setSelection([]);
                    refresh();
                    render();
                    return;
                }
                session.propertyPreview = undefined;
                if (creating) {
                    const candidate = structuredClone(current) as import('../types.js').DrawingEntity;
                    shape.apply(candidate, changes);
                    finishCreation(candidate);
                    return;
                }
                store.change(() => {
                    const target = store.find(current.id);
                    if (!target || !store.editable(target)) throw Error(L('Layer is locked'));
                    shape.apply(target, changes);
                }, [current.id]);
                store.setSelection([]);
                refresh();
                render();
                tell(L('Geometry updated'));
            } catch (error) {
                tell(errorMessage(error), true);
            }
        }
    }

    return { sync };
}
