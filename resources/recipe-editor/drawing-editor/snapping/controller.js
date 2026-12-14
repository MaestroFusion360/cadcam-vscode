// @ts-check
/** @import { CommandSession, DrawingStore, EntityGeometry, Measurements, Pointer, Viewport } from '../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { Snapping as S } from './snapping.js';
import { element } from '../../js/core/dom.js';
import { createSnapIndex, snapAt } from './snap-index.js';
import { dimensionParts } from '../geometry/dimension.js';
import { leaderDrawing } from '../document/leader-shape.js';

const DISABLED_MODES = new Set(['Select', 'Hatch', 'Trim', 'Trim segment', 'Fillet', 'Chamfer']);

// Owns the object-snap settings and the lazily rebuilt snap index.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {Measurements} deps.measurements
 * @param {Viewport} deps.viewport
 * @param {Pointer} deps.pointer
 * @param {EntityGeometry} deps.entities
 * @param {() => void} deps.render
 */
export function createSnapController({ store, session, measurements, viewport, pointer, entities, render }) {
    const enabled = new Set(S.SNAP_KINDS);
    let index;
    let snapPoint = null;

    function invalidate() {
        index = undefined;
    }

    function snap(point) {
        if (
            DISABLED_MODES.has(session.mode) ||
            (session.mode === 'Measure' && element('measure-kind').value !== 'distance') ||
            !enabled.size
        ) {
            snapPoint = null;
            return point;
        }
        index ??= createSnapIndex(
            [
                ...store.entities().flatMap(
                    /** @returns {(import('../types.js').Shape & {layer: string})[]} */ (entity) => {
                        if (!['leader', 'dimension'].includes(entity.kind)) return [entity];
                        const { lines } = entity.kind === 'leader' ? leaderDrawing(entity) : dimensionParts(entity);
                        return lines
                            .filter(([start, end]) => G.dist(start, end) > G.TOL)
                            .map(([start, end]) => ({
                                ...entities.segmentEntity(new G.Segment(start, end)),
                                layer: entity.layer,
                            }));
                    },
                ),
                ...store
                    .references()
                    .filter(store.visible)
                    .flatMap((reference) => reference.snapShapes),
            ].filter(store.visible),
            entities.splineEvaluator,
        );
        const step = measurements.lengthField('gridStep');
        snapPoint = snapAt(
            index,
            point,
            10 / viewport.zoom,
            enabled,
            session.points,
            element('grid').checked ? step : 0,
        );
        return snapPoint?.point ?? point;
    }

    function setSnap(kind) {
        if (kind === 'All') S.SNAP_KINDS.forEach((value) => enabled.add(value));
        else if (kind === 'None') enabled.clear();
        else if (!enabled.delete(kind)) enabled.add(kind);
        if ((kind === 'Grid' || kind === 'All') && enabled.has('Grid')) element('grid').checked = true;
        // The toolbar populates snap-tools exclusively with buttons.
        const buttons = /** @type {HTMLCollectionOf<HTMLButtonElement>} */ (element('snap-tools').children);
        for (const button of buttons) {
            const type = button.dataset.snap;
            if (!S.SNAP_KINDS.includes(type)) continue;
            const active = enabled.has(type);
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        if (pointer.rawMouse) pointer.setMouse(snap(pointer.rawMouse));
        render();
    }

    function refreshPointer() {
        if (pointer.rawMouse) pointer.setMouse(snap(pointer.rawMouse));
    }

    return {
        get snapPoint() {
            return snapPoint;
        },
        invalidate,
        refreshPointer,
        setSnap,
        snap,
    };
}
