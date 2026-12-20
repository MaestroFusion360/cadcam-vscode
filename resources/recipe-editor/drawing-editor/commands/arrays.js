// @ts-check
/** @import { CommandInputs, CommandSession, DrawingEntity, DrawingStore, EntityGeometry, Measurements } from '../types.js' */
/** @import { Point2 } from '../../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { element, numberField } from '../../js/core/dom.js';
import { rotate } from '../../js/core/math.js';
import { circularArrayAngles, rectangularArrayOffsets } from '../geometry/array.js';
import { L } from '../i18n.js';

const { add, sub, radians } = G;

// Builds rectangular and circular array copies for preview and commit.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {CommandInputs} deps.inputs
 * @param {Measurements} deps.measurements
 * @param {EntityGeometry} deps.entities
 * @param {(text?: string) => void} deps.finish
 * @param {() => void} deps.cancel
 */
export function createArrayCommands({ store, session, inputs, measurements, entities, finish, cancel }) {
    /**
     * @param {DrawingEntity[]} selection
     * @param {Point2 | null} [cursor]
     * @returns {Generator<DrawingEntity>}
     */
    function* copies(selection, cursor) {
        if (!selection.length) throw Error(L('Select entities'));
        const count = inputs.count();
        if (session.mode === 'Circular Array') {
            const pivot = cursor ?? [measurements.lengthField('center-x'), measurements.lengthField('center-y')];
            if (!pivot.every(Number.isFinite)) throw Error(L('Enter a finite array center'));
            const rotateItems = element('rotate-items').checked;
            const [x0, y0, x1, y1] = entities.unionBounds(selection);
            const center = [(x0 + x1) / 2, (y0 + y1) / 2];
            for (const angle of circularArrayAngles(count, numberField('sweep'), selection.length)) {
                const theta = radians(angle);
                /** @param {readonly number[]} point */
                const spin = (point) => add(pivot, rotate(sub(point, pivot), theta));
                const displacement = sub(spin(center), center);
                for (const entity of selection)
                    yield entities.transform(
                        entity,
                        rotateItems ? spin : (point) => add(point, displacement),
                        1,
                        false,
                        rotateItems ? theta : 0,
                    );
            }
        } else {
            const [dx, dy] =
                cursor && session.points.length
                    ? sub(cursor, session.points[0])
                    : [measurements.lengthField('spacing-x'), measurements.lengthField('spacing-y')];
            const offsets = rectangularArrayOffsets(numberField('rows'), count, dx, dy, selection.length);
            for (const offset of offsets)
                for (const entity of selection) yield entities.transform(entity, (point) => add(point, offset));
        }
    }

    function apply() {
        if (session.mode === 'Rectangular Array' && session.points.length)
            throw Error(L('Pick the second spacing point'));
        const created = [...copies(store.selectedEntities())];
        store.change(() => created.forEach((entity) => store.put(entity, entity.layer)));
        cancel();
        finish(L('Array created'));
    }

    return { apply, copies };
}
