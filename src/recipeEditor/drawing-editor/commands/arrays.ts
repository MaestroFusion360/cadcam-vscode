import { relinkCopies } from '../geometry/dimension-links.js';
import type {
    CommandInputs,
    CommandSession,
    DrawingEntity,
    DrawingStore,
    EntityGeometry,
    Measurements,
} from '../types.js';
import type { Point2 } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element, numberField } from '../../shared/core/dom.js';
import { rotate } from '../../shared/core/math.js';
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
 * @param {import('../types.js').PropertyTransfer} deps.propertyTransfer
 * @param {(text?: string) => void} deps.finish
 * @param {() => void} deps.cancel
 */
export function createArrayCommands({
    store,
    session,
    inputs,
    measurements,
    entities,
    propertyTransfer,
    finish,
    cancel,
}: {
    store: DrawingStore;
    session: CommandSession;
    inputs: CommandInputs;
    measurements: Measurements;
    entities: EntityGeometry;
    propertyTransfer: import('../types.js').PropertyTransfer;
    finish: (text?: string) => void;
    cancel: () => void;
}) {
    /**
     * @param {DrawingEntity[]} selection
     * @param {Point2 | null} [cursor]
     * @returns {Generator<DrawingEntity>}
     */
    function* copies(selection: DrawingEntity[], cursor?: Point2 | null): Generator<DrawingEntity> {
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
                const spin = (point: readonly number[]) => add(pivot, rotate(sub(point, pivot), theta));
                const displacement = sub(spin(center), center);
                for (const entity of selection)
                    yield propertyTransfer.inherit(
                        entities.transform(
                            entity,
                            rotateItems ? spin : (point) => add(point, displacement),
                            1,
                            false,
                            rotateItems ? theta : 0,
                        ),
                        entity,
                    );
            }
        } else {
            const [dx, dy] =
                cursor && session.points.length
                    ? sub(cursor, session.points[0])
                    : [measurements.lengthField('spacing-x'), measurements.lengthField('spacing-y')];
            const offsets = rectangularArrayOffsets(numberField('rows'), count, dx, dy, selection.length);
            for (const offset of offsets)
                for (const entity of selection)
                    yield propertyTransfer.inherit(
                        entities.transform(entity, (point) => add(point, offset)),
                        entity,
                    );
        }
    }

    function apply() {
        if (session.mode === 'Rectangular Array' && session.points.length)
            throw Error(L('Pick the second spacing point'));
        const selected = store.selectedEntities();
        const created = [...copies(selected)];
        store.change(() => {
            for (let i = 0; i < created.length; i += selected.length) {
                const added = created.slice(i, i + selected.length).map((entity) => store.put(entity, entity.layer));
                relinkCopies(added, new Map(selected.map((e, index) => [e.id, added[index].id])));
            }
        }, []);
        cancel();
        finish(L('Array created'));
    }

    return { apply, copies };
}
