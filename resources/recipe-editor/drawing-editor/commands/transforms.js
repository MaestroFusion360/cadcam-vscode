// @ts-check
/** @import { CommandInputs, CommandSession, DrawingStore, EntityGeometry } from '../types.js' */
/** @import { Point2, PointMap } from '../../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { rotate, toUnit, vectorAngle } from '../../js/core/math.js';
import { L } from '../i18n.js';

const { add, sub, mul, dot, dist, radians } = G;

/** @typedef {{ f: PointMap, k?: number, mir?: boolean, theta?: number }} Transformation */

// Applies Move, Rotate, Scale and Mirror to the current selection.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {CommandInputs} deps.inputs
 * @param {EntityGeometry} deps.entities
 * @param {(text?: string) => void} deps.finish
 */
export function createTransformCommands({ store, session, inputs, entities, finish }) {
    /**
     * @param {readonly Point2[]} points
     * @returns {Transformation | undefined}
     */
    function transformation(points) {
        const [a, b, c] = points;
        if (session.mode === 'Move') return { f: (point) => add(point, sub(b, a)) };
        if (session.mode === 'Rotate') {
            const angle =
                points.length >= 3 ? vectorAngle(sub(c, a)) - vectorAngle(sub(b, a)) : radians(inputs.value());
            return { f: (point) => add(a, rotate(sub(point, a), angle)), theta: angle };
        }
        if (session.mode === 'Scale') {
            const scale = points.length >= 3 ? dist(a, c) / dist(a, b) : inputs.value();
            if (!(scale > 0 && Number.isFinite(scale))) throw Error(L('Scale factor must be positive'));
            return { f: (point) => add(a, mul(sub(point, a), scale)), k: scale };
        }
        if (session.mode === 'Mirror') {
            const direction = toUnit(sub(b, a), L('Points must be distinct'));
            return {
                f: (point) => add(a, sub(mul(direction, 2 * dot(sub(point, a), direction)), sub(point, a))),
                mir: true,
                theta: 1,
            };
        }
    }

    /** @param {readonly Point2[]} points */
    function transformed(points) {
        const action = transformation(points);
        if (!action) throw Error(L('Invalid document'));
        return store
            .selectedEntities()
            .map((entity) => entities.transform(entity, action.f, action.k, action.mir, action.theta));
    }

    /** @param {readonly Point2[]} points */
    function applyTransform(points) {
        const copies = transformed(points);
        if (!copies.length) throw Error(L('Select entities first'));
        store.change(() => {
            if (inputs.copyOriginal()) {
                store.clearSelection();
                copies.forEach((entity) => store.selection.add(store.put(entity, entity.layer).id));
            } else
                copies.forEach((entity) => {
                    const target = store.find(entity.id);
                    if (!target) throw Error(L('Invalid document'));
                    Object.assign(target, entity);
                });
        });
        finish(L('Transformation complete'));
    }

    return { applyTransform, transformed };
}
