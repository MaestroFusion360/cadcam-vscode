// @ts-check
import { rotate as rotateAxis } from '../../js/core/math.js';
/** @import { CommandSession, DrawingStore, EntityGeometry, Measurements, Pointer, Viewport } from '../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { required } from '../document/required.js';
import { Snapping as S } from './snapping.js';
import { element } from '../../js/core/dom.js';
import { createSnapIndex, snapAt } from './snap-index.js';
import { dimensionParts } from '../geometry/dimension.js';
import { leaderDrawing } from '../document/leader-shape.js';
import { symbolDrawing } from '../geometry/symbols.js';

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
    /** @type {import('../types.js').SnapTarget | null} */
    let snapPoint = null;

    function invalidate() {
        index = undefined;
    }

    /**
     * @param {import('../../types.js').Point2} point
     * @param {{ grid?: boolean }} [options]
     * @returns {import('../../types.js').Point2}
     */
    function snap(point, { grid = true } = {}) {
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
                        if (entity.kind === 'symbol')
                            return symbolDrawing(entity).flatMap(
                                /** @returns {(import('../types.js').Shape & {layer:string})[]} */ (primitive) => {
                                    if (primitive.type === 'text') return [];
                                    if (primitive.type === 'ellipse') {
                                        const { rx, ry, angle, center } = primitive;
                                        return [
                                            {
                                                kind: 'ellipse',
                                                layer: entity.layer,
                                                center,
                                                major: rotateAxis(rx >= ry ? [rx, 0] : [0, ry], angle),
                                                ratio: Math.min(rx, ry) / Math.max(rx, ry),
                                            },
                                        ];
                                    }
                                    if (primitive.type === 'line')
                                        return G.dist(primitive.a, primitive.b) <= G.TOL
                                            ? []
                                            : [
                                                  {
                                                      ...entities.segmentEntity(
                                                          new G.Segment(primitive.a, primitive.b),
                                                      ),
                                                      layer: entity.layer,
                                                  },
                                              ];
                                    if (primitive.type === 'circle')
                                        return [
                                            {
                                                ...entities.makeCircle(primitive.center, primitive.radius),
                                                layer: entity.layer,
                                            },
                                        ];
                                    if (primitive.type === 'arc')
                                        return [
                                            {
                                                ...entities.makeArc(
                                                    primitive.center,
                                                    primitive.radius,
                                                    primitive.start,
                                                    primitive.sweep,
                                                ),
                                                layer: entity.layer,
                                            },
                                        ];
                                    return primitive.points
                                        .map((point, index) => [
                                            point,
                                            primitive.points[(index + 1) % primitive.points.length],
                                        ])
                                        .filter((segment) => G.dist(required(segment[0]), required(segment[1])) > G.TOL)
                                        .map(([start, end]) => ({
                                            ...entities.segmentEntity(new G.Segment(start, end)),
                                            layer: entity.layer,
                                        }));
                                },
                            );
                        if (entity.kind !== 'leader' && entity.kind !== 'dimension') return [entity];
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
        snapPoint =
            snapAt(
                index,
                point,
                10 / viewport.zoom,
                enabled,
                session.points,
                grid && element('grid').checked ? step : 0,
            ) ?? null;
        return snapPoint ? [snapPoint.point[0], snapPoint.point[1]] : point;
    }

    function refreshButtons() {
        // The toolbar populates snap-tools exclusively with buttons.
        const buttons = /** @type {HTMLCollectionOf<HTMLButtonElement>} */ (element('snap-tools').children);
        for (const button of buttons) {
            const type = button.dataset.snap;
            if (!type || !S.SNAP_KINDS.includes(type)) continue;
            const active = enabled.has(type);
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
    }

    /**
     * @param {string} kind
     */
    function setSnap(kind) {
        if (kind === 'All') S.SNAP_KINDS.forEach((value) => enabled.add(value));
        else if (kind === 'None') enabled.clear();
        else if (!enabled.delete(kind)) enabled.add(kind);
        if ((kind === 'Grid' || kind === 'All') && enabled.has('Grid')) element('grid').checked = true;
        refreshButtons();
        if (pointer.rawMouse) pointer.setMouse(snap(pointer.rawMouse));
        render();
    }

    function getSnapKinds() {
        return [...enabled];
    }

    /** @param {readonly string[]} kinds */
    function setSnapKinds(kinds) {
        enabled.clear();
        for (const kind of S.SNAP_KINDS) if (kinds.includes(kind)) enabled.add(kind);
        refreshButtons();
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
        getSnapKinds,
        invalidate,
        refreshPointer,
        setSnap,
        setSnapKinds,
        snap,
    };
}
