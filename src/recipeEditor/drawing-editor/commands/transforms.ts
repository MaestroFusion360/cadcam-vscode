import { relinkCopies } from '../geometry/dimension-links.js';
import type { CommandInputs, CommandSession, DrawingStore, EntityGeometry } from '../types.js';
import type { Point2, PointMap } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { rotate, toUnit, vectorAngle } from '../../shared/core/math.js';
import { L } from '../i18n.js';

const { add, sub, mul, dot, dist, radians } = G;

type Transformation = { f: PointMap; k?: number; mir?: boolean; theta?: number };

// Applies Move, Rotate, Scale and Mirror to the current selection.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {CommandInputs} deps.inputs
 * @param {EntityGeometry} deps.entities
 * @param {import('../types.js').PropertyTransfer} deps.propertyTransfer
 * @param {(text?: string) => void} deps.finish
 */
export function createTransformCommands({
    store,
    session,
    inputs,
    entities,
    propertyTransfer,
    finish,
}: {
    store: DrawingStore;
    session: CommandSession;
    inputs: CommandInputs;
    entities: EntityGeometry;
    propertyTransfer: import('../types.js').PropertyTransfer;
    finish: (text?: string) => void;
}) {
    /**
     * @param {readonly Point2[]} points
     * @returns {Transformation | undefined}
     */
    function transformation(points: readonly Point2[]): Transformation | undefined {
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
    function transformed(points: readonly Point2[]) {
        const action = transformation(points);
        if (!action) throw Error(L('Invalid document'));
        return store
            .selectedEntities()
            .map((entity) => entities.transform(entity, action.f, action.k, action.mir, action.theta));
    }

    /** @param {readonly Point2[]} points */
    function applyTransform(points: readonly Point2[]) {
        const sources = store.selectedEntities();
        sources.forEach(propertyTransfer.validate);
        const copies = transformed(points);
        if (!copies.length) throw Error(L('Select entities first'));
        store.change(
            () => {
                if (inputs.copyOriginal()) {
                    store.clearSelection();
                    const ids = new Map();
                    /** @type {import('../types.js').DrawingEntity[]} */
                    const added: import('../types.js').DrawingEntity[] = [];
                    copies.forEach((entity, index) => {
                        const source = sources[index];
                        if (source) propertyTransfer.inherit(entity, source);
                        const created = store.put(entity, entity.layer);
                        added.push(created);
                        ids.set(entity.id, created.id);
                        store.selection.add(created.id);
                    });
                    relinkCopies(added, ids);
                } else
                    copies.forEach((entity) => {
                        const target = store.find(entity.id);
                        if (!target) throw Error(L('Invalid document'));
                        Object.assign(target, entity);
                    });
            },
            sources.map((entity) => entity.id),
        );
        finish(L('Transformation complete'));
    }

    return { applyTransform, transformed };
}
