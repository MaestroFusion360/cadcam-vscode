import type {
    CommandSession,
    DrawingCommands,
    DrawingHit,
    DrawingStore,
    EntityGeometry,
    Measurements,
    Pointer,
    SnapController,
    Viewport,
} from '../types.js';
import type { Point2 } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { TRANSFORM_COMMANDS, VARIABLE_POINT_COMMANDS } from '../commands/catalog.js';
import { L } from '../i18n.js';
import { errorMessage } from '../../shared/core/errors.js';

const { add, dist, sub } = G;

// Binds pointer, wheel and double-click interaction on the drawing canvas.
/**
 * @param {object} deps
 * @param {HTMLCanvasElement} deps.canvas
 * @param {Viewport} deps.viewport
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {Pointer} deps.pointer
 * @param {SnapController} deps.snap
 * @param {DrawingCommands} deps.commands
 * @param {import('../types.js').EditingCommands} deps.editing
 * @param {(point: Point2, onlySegments?: boolean) => DrawingHit | null} deps.hit
 * @param {EntityGeometry} deps.entities
 * @param {Measurements} deps.measurements
 * @param {() => void} deps.render
 * @param {() => void} deps.refresh
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {(clientX: number, clientY: number, worldPoint: Point2, additive?: boolean) => void} [deps.onContextMenu]
 * @param {(worldPoint: Point2, event: MouseEvent) => void} [deps.onDoubleClick]
 */
export function bindCanvas({
    canvas,
    viewport,
    store,
    session,
    pointer,
    snap,
    commands,
    editing,
    hit,
    entities,
    measurements,
    render,
    refresh,
    tell,
    onContextMenu,
    onDoubleClick,
}: {
    canvas: HTMLCanvasElement;
    viewport: Viewport;
    store: DrawingStore;
    session: CommandSession;
    pointer: Pointer;
    snap: SnapController;
    commands: DrawingCommands;
    editing: import('../types.js').EditingCommands;
    hit: (point: Point2, onlySegments?: boolean) => DrawingHit | null;
    entities: EntityGeometry;
    measurements: Measurements;
    render: () => void;
    refresh: () => void;
    tell: (text: string, error?: boolean) => void;
    onContextMenu?: (clientX: number, clientY: number, worldPoint: Point2, additive?: boolean) => void;
    onDoubleClick?: (worldPoint: Point2, event: MouseEvent) => void;
}) {
    /** @type {{ start: Point2, origin: Point2, pointerId: number, panning: boolean } | null} */
    let rightPress: { start: Point2; origin: Point2; pointerId: number; panning: boolean } | null = null;

    canvas.addEventListener('pointerdown', (event) => {
        canvas.focus();
        const position = viewport.canvasPoint(event);
        const active = pointer.drag;
        const activeStretch = active?.type === 'stretch' && active.stage === 'move' ? active : null;
        if (activeStretch) {
            if (event.button === 0) {
                pointer.setDrag(null);
                try {
                    editing.stretch([activeStretch.origin, activeStretch.anchor, viewport.world(position)]);
                    tell(L('Stretch applied'));
                    refresh();
                } catch (error) {
                    tell(errorMessage(error), true);
                }
                render();
            } else if (event.button === 2) {
                pointer.setDrag(null);
                event.preventDefault();
                tell(L('Stretch cancelled'));
                render();
            }
            return;
        }
        if (event.button === 1) {
            pointer.setDrag({ type: 'pan', start: position, origin: [viewport.ox, viewport.oy] });
            canvas.setPointerCapture(event.pointerId);
            event.preventDefault();
            return;
        }
        if (event.button === 2) {
            event.preventDefault();
            rightPress = {
                start: position,
                origin: [viewport.ox, viewport.oy],
                pointerId: event.pointerId,
                panning: false,
            };
            canvas.setPointerCapture?.(event.pointerId);
            return;
        }
        if (event.button !== 0) return;
        const raw = viewport.world(position);
        if (session.mode === 'Select' && event.shiftKey && !event.ctrlKey && !event.altKey) {
            pointer.setDrag({
                type: 'stretch',
                stage: 'define',
                start: position,
                origin: snap.snap(raw),
                current: raw,
            });
            canvas.setPointerCapture?.(event.pointerId);
            tell(L('Drag a stretch area, then move it and click to apply; Esc cancels'));
            render();
            return;
        }
        if (session.mode === 'Select' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
            const found = hit(raw);
            if (found?.entity.kind === 'text' && store.editable(found.entity)) {
                const ids = store.selection.has(found.entity.id)
                    ? store
                          .entities()
                          .filter(
                              (entity) =>
                                  store.selection.has(entity.id) && entity.kind === 'text' && store.editable(entity),
                          )
                          .map((entity) => entity.id)
                    : [found.entity.id];
                if (ids.length) {
                    store.setSelection(ids);
                    refresh();
                    pointer.setDrag({
                        type: 'text',
                        start: raw,
                        startCanvas: position,
                        current: raw,
                        offset: [0, 0],
                        ids,
                        active: false,
                    });
                    canvas.setPointerCapture?.(event.pointerId);
                    event.preventDefault?.();
                    render();
                    return;
                }
            }
        }
        if (
            session.mode === 'Select' ||
            (TRANSFORM_COMMANDS.has(session.mode) && !store.selectedEntities().length) ||
            session.mode === 'Join'
        ) {
            pointer.setDrag({
                type: 'window',
                start: position,
                end: position,
                add: event.shiftKey || event.ctrlKey,
                subtract: event.altKey,
            });
            canvas.setPointerCapture(event.pointerId);
            return;
        }
        commands.pick(snap.snap(raw), raw);
    });

    canvas.addEventListener('pointermove', (event) => {
        const position = viewport.canvasPoint(event);
        if (rightPress && !rightPress.panning && dist(position, rightPress.start) >= 4) {
            rightPress.panning = true;
            pointer.setDrag({ type: 'pan', start: rightPress.start, origin: rightPress.origin });
        }
        const drag = pointer.drag;
        if (drag?.type === 'text' && !drag.active && dist(position, drag.startCanvas) >= 4) drag.active = true;
        if (drag?.type === 'pan')
            viewport.setOffset(
                drag.origin[0] + position[0] - drag.start[0],
                drag.origin[1] + position[1] - drag.start[1],
            );
        if (drag?.type === 'window') drag.end = position;
        const raw = viewport.world(position);
        if (drag?.type === 'stretch') drag.current = raw;
        pointer.setRawMouse(raw);
        const snapped = snap.snap(raw, { grid: !(drag?.type === 'text' && drag.active) });
        if (drag?.type === 'text' && drag.active) {
            drag.current = snapped;
            drag.offset = sub(snapped, drag.start);
        }
        pointer.setMouse(snapped);
        measurements.updateCoordinates(snapped);
        render();
    });

    canvas.addEventListener('pointerup', (event) => {
        const right = rightPress;
        if (right) {
            rightPress = null;
            if (!right.panning) {
                const position = viewport.canvasPoint(event);
                pointer.setDrag(null);
                event.preventDefault?.();
                onContextMenu?.(
                    event.clientX ?? right.start[0],
                    event.clientY ?? right.start[1],
                    viewport.world(position),
                    Boolean(event.shiftKey || event.ctrlKey),
                );
                render();
                return;
            }
        }
        const drag = pointer.drag;
        if (!drag) return;
        const position = viewport.canvasPoint(event);
        if (drag.type === 'stretch') {
            if (drag.stage === 'define') {
                if (dist(drag.start, position) < 4) {
                    pointer.setDrag(null);
                    const found = hit(viewport.world(position));
                    if (found) {
                        if (store.selection.has(found.entity.id)) store.selection.delete(found.entity.id);
                        else store.selection.add(found.entity.id);
                        refresh();
                    }
                    tell(commands.promptFor());
                    render();
                    return;
                }
                const second = viewport.world(position);
                let candidates;
                try {
                    candidates = editing.stretchCandidates([drag.origin, second, second]);
                } catch (error) {
                    pointer.setDrag(null);
                    tell(errorMessage(error), true);
                    render();
                    return;
                }
                if (!candidates.length) {
                    pointer.setDrag(null);
                    tell(L('No geometry in the stretch area'), true);
                    render();
                    return;
                }
                pointer.setDrag({
                    type: 'stretch',
                    stage: 'move',
                    origin: drag.origin,
                    anchor: second,
                    current: second,
                });
                tell(L('Move the area and click to stretch; Esc cancels'));
                render();
                return;
            }
            render();
            return;
        }
        pointer.setDrag(null);
        if (drag.type === 'text') {
            if (drag.active) {
                const raw = viewport.world(position);
                const snapped = snap.snap(raw, { grid: false });
                const offset = sub(snapped, drag.start);
                /** @type {import('../types.js').DrawingEntity[]} */
                const moved: import('../types.js').DrawingEntity[] = [];
                for (const id of drag.ids) {
                    const entity = store.find(id);
                    if (!entity || entity.kind !== 'text' || !store.editable(entity)) continue;
                    moved.push(entities.transform(entity, (point) => add(point, offset)));
                }
                if (moved.length && (Math.abs(offset[0]) > 1e-9 || Math.abs(offset[1]) > 1e-9)) {
                    store.change(
                        () => {
                            for (const entity of moved) {
                                const target = store.find(entity.id);
                                if (target) Object.assign(target, entity);
                            }
                        },
                        moved.map((entity) => entity.id),
                    );
                    refresh();
                }
            }
            tell(commands.promptFor());
            render();
            return;
        }
        if (drag.type === 'window') {
            if (!drag.add && !drag.subtract && session.mode !== 'Join') store.clearSelection();
            if (dist(drag.start, position) < 4) {
                const found = hit(viewport.world(position));
                if (found) {
                    if (drag.subtract || (drag.add && store.selection.has(found.entity.id)))
                        store.selection.delete(found.entity.id);
                    else store.selection.add(found.entity.id);
                }
            } else {
                const first = viewport.world(drag.start);
                const second = viewport.world(position);
                /** @type {import("../../types.js").Bounds2} */
                const box: import('../../types.js').Bounds2 = [
                    Math.min(first[0], second[0]),
                    Math.min(first[1], second[1]),
                    Math.max(first[0], second[0]),
                    Math.max(first[1], second[1]),
                ];
                for (const entity of store.entities().filter(store.visible)) {
                    const bounds = entities.bounds(entity);
                    const inside =
                        position[0] >= drag.start[0]
                            ? entity.kind !== 'xline' &&
                              bounds[0] >= box[0] &&
                              bounds[1] >= box[1] &&
                              bounds[2] <= box[2] &&
                              bounds[3] <= box[3]
                            : entities.rectIntersects(entity, box);
                    if (!inside) continue;
                    if (drag.subtract) store.selection.delete(entity.id);
                    else store.selection.add(entity.id);
                }
            }
            refresh();
            tell(commands.promptFor());
        }
        render();
    });

    canvas.addEventListener('pointerleave', () => {
        if (session.mode !== 'Offset' || pointer.drag) return;
        pointer.setRawMouse(null);
        pointer.setMouse(null);
        render();
    });

    canvas.addEventListener('pointercancel', () => {
        rightPress = null;
        pointer.setDrag(null);
        render();
    });

    canvas.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
    });

    canvas.addEventListener(
        'wheel',
        (event) => {
            event.preventDefault();
            const position = viewport.canvasPoint(event);
            viewport.zoomAt(position, event.deltaY);
            if (session.mode === 'Offset') {
                const raw = viewport.world(position);
                pointer.setRawMouse(raw);
                pointer.setMouse(snap.snap(raw));
            }
            render();
        },
        { passive: false },
    );

    canvas.addEventListener('dblclick', (event) => {
        if (VARIABLE_POINT_COMMANDS.has(session.mode)) {
            commands.complete();
            return;
        }
        onDoubleClick?.(viewport.world(viewport.canvasPoint(event)), event);
    });

    canvas.addEventListener('keydown', (event) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
        event.preventDefault();
        const point = pointer.mouse ?? viewport.world([viewport.width / 2, viewport.height / 2]);
        const screenPoint = viewport.screen(point);
        const rect = canvas.getBoundingClientRect?.() ?? { left: 0, top: 0 };
        onContextMenu?.(rect.left + screenPoint[0], rect.top + screenPoint[1], point, false);
    });
}
