/**
 * @typedef {import('../../../types/protocol/preview.js').PreviewSelectionPoint} SelectionPoint
 * @typedef {import('../../../types/protocol/preview.js').PreviewSelectionPick} SelectionPick
 * @typedef {{ id: string, handle: string, segment?: number, x: number, y: number }} SelectionHit
 * @typedef {{
 *   allowed?: Set<string>,
 *   edges?: boolean,
 *   editable?: boolean,
 *   types?: readonly string[],
 * }} SelectionPickOptions
 * @typedef {Partial<import('../../../types/protocol/preview.js').PreviewSelectionOptions> & Pick<import('../../../types/protocol/preview.js').PreviewSelectionOptions,'mode'>} SelectionOptions
 * @typedef {{ id: number } & SelectionOptions} SelectionRequest
 * @typedef {{
 *   pick(screen: SelectionPoint, options?: SelectionPickOptions): unknown,
 *   drawingIds(handles: string[]): string[],
 *   highlight(ids: Iterable<string>): void,
 *   canvas: HTMLCanvasElement,
 *   worldToScreen(x: number, y: number): SelectionPoint,
 *   onViewChange(callback: () => void): () => void,
 * }} SelectionViewer
 * @typedef {{ marker: HTMLElement, point: SelectionPoint }} SelectionMarker
 * @typedef {{
 *   id: number,
 *   viewer: SelectionViewer,
 *   canvas: HTMLCanvasElement,
 *   points: SelectionPoint[],
 *   picks: SelectionPick[],
 *   ids: Set<string>,
 *   selectedGroups: Set<string[]>,
 *   markers: SelectionMarker[],
 *   bar: HTMLElement,
 *   events: AbortController,
 * }} SelectionState
 */

/**
 * @param {unknown} value
 * @returns {value is SelectionPoint}
 */
function isSelectionPoint(value) {
    return (
        typeof value === 'object' &&
        value !== null &&
        'x' in value &&
        typeof value.x === 'number' &&
        'y' in value &&
        typeof value.y === 'number'
    );
}

/**
 * @param {unknown} value
 * @returns {value is SelectionHit}
 */
function isSelectionHit(value) {
    return (
        isSelectionPoint(value) &&
        'id' in value &&
        typeof value.id === 'string' &&
        'handle' in value &&
        typeof value.handle === 'string' &&
        (!('segment' in value) || value.segment === undefined || typeof value.segment === 'number')
    );
}

/**
 * @param {unknown} viewer
 * @returns {viewer is SelectionViewer}
 */
function isSelectionViewer(viewer) {
    if (typeof viewer !== 'object' || viewer === null) return false;
    return (
        'pick' in viewer &&
        typeof viewer.pick === 'function' &&
        'drawingIds' in viewer &&
        typeof viewer.drawingIds === 'function' &&
        'highlight' in viewer &&
        typeof viewer.highlight === 'function' &&
        'canvas' in viewer &&
        viewer.canvas instanceof HTMLCanvasElement &&
        'worldToScreen' in viewer &&
        typeof viewer.worldToScreen === 'function' &&
        'onViewChange' in viewer &&
        typeof viewer.onViewChange === 'function'
    );
}

/**
 * @param {HTMLElement} viewport
 * @param {ReturnType<typeof acquireVsCodeApi>} api
 * @param {(text?: string, isError?: boolean) => void} showStatus
 * @param {(error: unknown) => void} logError
 */
export function drawingSelection(viewport, api, showStatus, logError) {
    const labels = document.body.dataset;
    /** @type {Map<number, SelectionState>} */
    const retained = new Map();
    /** @type {SelectionState | undefined} */
    let active;
    /** @type {(() => void) | undefined} */
    let stopTrackingCamera;

    function positionMarkers() {
        const selections = [...retained.values(), ...(active ? [active] : [])];
        for (const { viewer, canvas, markers } of selections) {
            if (!markers.length) continue;
            const rect = canvas.getBoundingClientRect();
            const parent = viewport.getBoundingClientRect();
            for (const { marker, point } of markers) {
                const screen = viewer.worldToScreen(point.x, point.y);
                marker.style.left = `${screen.x + rect.left - parent.left}px`;
                marker.style.top = `${screen.y + rect.top - parent.top}px`;
                marker.hidden = screen.x < 0 || screen.y < 0 || screen.x > rect.width || screen.y > rect.height;
            }
        }
    }

    /**
     * @param {SelectionState} state
     * @param {SelectionPoint} point
     */
    function addMarker(state, point) {
        const marker = document.createElement('span');
        marker.className = 'cadcam-marker';
        marker.setAttribute('aria-hidden', 'true');
        viewport.append(marker);
        state.markers.push({ marker, point });
        stopTrackingCamera ??= state.viewer.onViewChange(positionMarkers);
        positionMarkers();
    }

    /** @param {SelectionViewer} viewer */
    function paint(viewer) {
        const selections = [...retained.values(), ...(active ? [active] : [])];
        viewer.highlight(selections.flatMap(({ ids }) => [...ids]));
        if (!selections.some(({ markers }) => markers.length)) {
            stopTrackingCamera?.();
            stopTrackingCamera = undefined;
        }
    }

    /**
     * @param {boolean} [cancelled]
     * @param {boolean} [notify]
     */
    function finish(cancelled = false, notify = true) {
        const state = active;
        if (!state) return;
        active = undefined;
        state.events.abort();
        state.bar.remove();
        if (cancelled) {
            for (const { marker } of state.markers) marker.remove();
            paint(state.viewer);
        } else {
            retained.set(state.id, state);
        }
        if (notify) {
            api.postMessage({
                type: 'selection',
                id: state.id,
                cancelled,
                ...(cancelled ? {} : { points: state.points, picks: state.picks }),
            });
        }
    }

    /** @param {number} id */
    function clear(id) {
        if (active?.id === id) finish(true, false);
        const state = retained.get(id);
        if (!state) return;
        retained.delete(id);
        for (const { marker } of state.markers) marker.remove();
        paint(state.viewer);
    }

    /**
     * @param {SelectionRequest} request
     * @param {unknown} viewer
     */
    function start(request, viewer) {
        if (active?.id === request.id || retained.has(request.id)) return;
        finish(true);
        if (
            !isSelectionViewer(viewer) ||
            !Number.isSafeInteger(request.id) ||
            !['points', 'entities'].includes(request.mode)
        ) {
            api.postMessage({ type: 'selection', id: request.id, unavailable: true });
            return;
        }
        const { canvas } = viewer;
        const isPoint = request.mode === 'points';
        const max = request.count;
        const min = request.min ?? (max || 1);
        /** @type {[string, string[]][]} */
        const groupEntries = [];
        for (const group of request.groups ?? []) {
            for (const handle of group) groupEntries.push([handle, group]);
        }
        const groups = new Map(groupEntries);
        const allowed = request.groups ? new Set(groups.keys()) : undefined;
        const bar = document.createElement('div');
        bar.className = 'selection-bar';
        bar.setAttribute('role', 'group');
        bar.setAttribute('aria-label', request.title || labels.selectGeometry || '');
        const prompt = document.createElement('span');
        prompt.className = 'selection-prompt';
        prompt.textContent = request.title || labels.selectGeometry || '';
        const counter = document.createElement('span');
        counter.className = 'selection-count';
        counter.setAttribute('aria-live', 'polite');
        const feedback = document.createElement('span');
        feedback.className = 'selection-feedback';
        feedback.setAttribute('role', 'status');
        /** @param {string} axis */
        function input(axis) {
            const field = document.createElement('input');
            field.type = 'number';
            field.step = 'any';
            field.placeholder = axis;
            field.setAttribute('aria-label', axis);
            return field;
        }
        /** @param {string} label */
        function button(label) {
            const element = document.createElement('button');
            element.type = 'button';
            element.textContent = label;
            return element;
        }
        const x = input('X');
        const y = input('Y');
        const add = button(labels.addPoint ?? '');
        const confirm = button(labels.finish ?? '');
        confirm.className = 'primary';
        const cancel = button(labels.cancel ?? '');
        bar.append(prompt, counter, ...(isPoint ? [x, y, add] : []), confirm, cancel, feedback);
        document.body.append(bar);

        /** @type {SelectionState} */
        const state = {
            id: request.id,
            viewer,
            canvas,
            points: [],
            picks: [],
            ids: new Set(),
            selectedGroups: new Set(),
            markers: [],
            bar,
            events: new AbortController(),
        };
        active = state;
        const events = { signal: state.events.signal };
        const update = () => {
            const count = isPoint ? state.points.length : state.picks.length;
            counter.textContent = max ? `${count} / ${max}` : String(count);
            confirm.disabled = count < min;
            if (max && count >= max) finish();
        };
        /** @param {SelectionPoint} point */
        const addPoint = (point) => {
            if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
                feedback.textContent = labels.invalidPoint ?? '';
                return;
            }
            feedback.textContent = '';
            state.points.push(point);
            addMarker(state, point);
            update();
        };

        /** @type {SelectionPoint | undefined} */
        let down;
        canvas.addEventListener(
            'pointerdown',
            (event) => {
                down = { x: event.clientX, y: event.clientY };
            },
            events,
        );
        canvas.addEventListener(
            'click',
            (event) => {
                const moved = down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4;
                down = undefined;
                if (moved) return;
                const rect = canvas.getBoundingClientRect();
                const screen = { x: event.clientX - rect.left, y: event.clientY - rect.top };
                try {
                    const hit = viewer.pick(
                        screen,
                        isPoint
                            ? undefined
                            : { allowed, edges: request.edges, editable: request.editable, types: request.types },
                    );
                    if (isPoint) {
                        if (!isSelectionPoint(hit)) throw new TypeError('Selection pick did not return a point');
                        addPoint(hit);
                        return;
                    }
                    if (!isSelectionHit(hit)) {
                        feedback.textContent = labels.selectEntity ?? '';
                        return;
                    }
                    const { id, ...pick } = hit;
                    const group = groups.get(pick.handle);
                    if (
                        group
                            ? state.selectedGroups.has(group)
                            : state.picks.some(
                                  ({ handle, segment }) => handle === pick.handle && segment === pick.segment,
                              )
                    )
                        return;
                    if (group) state.selectedGroups.add(group);
                    state.picks.push(pick);
                    const members = group ? viewer.drawingIds(group) : [];
                    for (const member of members.length ? members : [id]) state.ids.add(member);
                    feedback.textContent = '';
                    paint(viewer);
                    if (request.edges) addMarker(state, pick);
                    update();
                } catch (error) {
                    finish(true);
                    logError(error);
                    showStatus(labels.selectionError, true);
                }
            },
            events,
        );
        function addInputPoint() {
            addPoint({ x: x.valueAsNumber, y: y.valueAsNumber });
        }
        window.addEventListener(
            'keydown',
            (event) => {
                if (event.defaultPrevented) return;
                if (event.key === 'Escape') {
                    event.preventDefault();
                    finish(true);
                } else if (event.key === 'Enter' && (event.target === x || event.target === y)) {
                    event.preventDefault();
                    addInputPoint();
                }
            },
            { ...events, capture: true },
        );
        add.addEventListener('click', addInputPoint);
        confirm.addEventListener('click', () => finish());
        cancel.addEventListener('click', () => finish(true));
        update();
    }

    return {
        start,
        clear,
        reset() {
            finish(true);
            const states = [...retained.values()];
            retained.clear();
            for (const state of states) for (const { marker } of state.markers) marker.remove();
            if (states.length) paint(states[0].viewer);
        },
    };
}
