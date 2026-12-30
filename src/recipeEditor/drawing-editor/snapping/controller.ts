import { rotate as rotateAxis } from '../../shared/core/math.js';
import type { CommandSession, DrawingStore, EntityGeometry, Measurements, Pointer, Viewport } from '../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { required } from '../document/required.js';
import { Snapping as S } from './snapping.js';
import { element } from '../../shared/core/dom.js';
import { createSnapIndex, snapAt } from './snap-index.js';
import { dimensionParts } from '../geometry/dimension.js';
import { leaderDrawing } from '../document/leader-shape.js';
import { symbolDrawing } from '../geometry/symbols.js';

const DISABLED_MODES = new Set(['Select', 'Hatch', 'Trim', 'Trim segment', 'Fillet', 'Chamfer', 'Extend']);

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
export function createSnapController({
    store,
    session,
    measurements,
    viewport,
    pointer,
    entities,
    render,
}: {
    store: DrawingStore;
    session: CommandSession;
    measurements: Measurements;
    viewport: Viewport;
    pointer: Pointer;
    entities: EntityGeometry;
    render: () => void;
}) {
    const enabled = new Set(S.SNAP_KINDS);
    type SnapIndex = ReturnType<typeof createSnapIndex>;
    type Chunk = { ids: Set<number>; index?: SnapIndex };
    /** @type {Chunk[] | undefined} */
    let chunks: Chunk[] | undefined;
    /** @type {Map<number, Chunk>} */
    const owners: Map<number, Chunk> = new Map();
    /** @type {SnapIndex | undefined} */
    let referenceIndex: SnapIndex | undefined;
    const CHUNK_SIZE = 256;
    /** @type {import('../types.js').SnapTarget | null} */
    let snapPoint: import('../types.js').SnapTarget | null = null;

    /** @param {import('../types.js').DrawingHistoryEntry} [entry] */
    function invalidate(entry?: import('../types.js').DrawingHistoryEntry) {
        if (!entry || entry.beforeOrder || entry.beforeFields !== undefined) {
            chunks = undefined;
            owners.clear();
            referenceIndex = undefined;
            return;
        }
        if (!chunks) return;
        for (const { id } of entry.changes) {
            const owner = owners.get(id);
            if (owner) {
                owner.index = undefined;
                if (!store.find(id)) {
                    owner.ids.delete(id);
                    owners.delete(id);
                }
            } else if (store.find(id)) append(id);
        }
    }

    /** @param {number} id */
    function append(id: number) {
        if (!chunks) return;
        let chunk = chunks.at(-1);
        if (!chunk || chunk.ids.size >= CHUNK_SIZE) {
            chunk = { ids: new Set() };
            chunks.push(chunk);
        }
        chunk.ids.add(id);
        chunk.index = undefined;
        owners.set(id, chunk);
    }

    /** @param {import('../types.js').DrawingEntity} entity @returns {(import('../types.js').Shape & { layer: string })[]} */
    function snapShapes(
        entity: import('../types.js').DrawingEntity,
    ): (import('../types.js').Shape & { layer: string })[] {
        if (entity.kind === 'block')
            return entities.blockMembers(entity).map((member) => ({
                ...member,
                layer: member.layer === '0' ? entity.layer : member.layer,
            }));
        if (entity.kind === 'symbol')
            return symbolDrawing(entity).flatMap(
                /** @returns {(import('../types.js').Shape & {layer:string})[]} */ (
                    primitive,
                ): (import('../types.js').Shape & { layer: string })[] => {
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
                                      ...entities.segmentEntity(new G.Segment(primitive.a, primitive.b)),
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
                        .map((point, index) => [point, primitive.points[(index + 1) % primitive.points.length]])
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
    }

    /**
     * @param {import('../../types.js').Point2} point
     * @param {{ grid?: boolean }} [options]
     * @returns {import('../../types.js').Point2}
     */
    function snap(
        point: import('../../types.js').Point2,
        { grid = true }: { grid?: boolean } = {},
    ): import('../../types.js').Point2 {
        if (
            DISABLED_MODES.has(session.mode) ||
            (session.mode === 'Measure' && element('measure-kind').value !== 'distance')
        ) {
            snapPoint = null;
            return point;
        }
        if (!chunks) {
            chunks = [];
            owners.clear();
            for (const entity of store.entities()) append(entity.id);
        }
        const indexes = chunks
            .filter((chunk) => chunk.ids.size)
            .map((chunk) => {
                chunk.index ??= createSnapIndex(
                    [...chunk.ids]
                        .flatMap((id) => {
                            const entity = store.find(id);
                            return entity ? snapShapes(entity) : [];
                        })
                        .filter(store.visible),
                    entities.splineEvaluator,
                );
                return chunk.index;
            });
        referenceIndex ??= createSnapIndex(
            store
                .references()
                .filter(store.visible)
                .flatMap((reference) => reference.snapShapes)
                .filter(store.visible),
            entities.splineEvaluator,
        );
        indexes.push(referenceIndex);
        const index = {
            points: new S.SpatialIndexGroup(indexes.map((item) => item.points)),
            shapes: new S.SpatialIndexGroup(indexes.map((item) => item.shapes)),
        };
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
        // An actual object snap takes precedence over direction tracking.
        if (snapPoint && snapPoint.kind !== 'Grid') return [snapPoint.point[0], snapPoint.point[1]];
        const anchor = session.points.at(-1);
        const ortho = element('ortho').checked;
        const polar = element('polar').checked;
        if (
            anchor &&
            (ortho || polar) &&
            ['Line', 'Polyline', 'Spline', 'Move', 'Mirror', 'Leader'].includes(session.mode)
        ) {
            const step = G.radians(ortho ? 90 : Number(element('polar-step').value));
            if (Number.isFinite(step) && step > 0 && step <= G.TAU) {
                snapPoint = null;
                const vector = G.sub(point, anchor);
                const angle = Math.round(Math.atan2(vector[1], vector[0]) / step) * step;
                const axis = [
                    Math.abs(Math.cos(angle)) < 1e-12 ? 0 : Math.cos(angle),
                    Math.abs(Math.sin(angle)) < 1e-12 ? 0 : Math.sin(angle),
                ];
                return G.add(anchor, G.mul(axis, G.dot(vector, axis)));
            }
        }
        return snapPoint ? [snapPoint.point[0], snapPoint.point[1]] : point;
    }

    function refreshButtons() {
        // The toolbar populates snap-tools exclusively with buttons.
        const buttons = element('snap-tools').children as HTMLCollectionOf<HTMLButtonElement>;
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
    function setSnap(kind: string) {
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

    /** @param {readonly string[]} kinds @param {boolean} [legacy] */
    function setSnapKinds(kinds: readonly string[], legacy: boolean = false) {
        const previousDefaults = S.SNAP_KINDS.slice(0, 7);
        const useDefaults =
            legacy &&
            kinds.length === previousDefaults.length &&
            previousDefaults.every((kind) => kinds.includes(kind));
        enabled.clear();
        for (const kind of S.SNAP_KINDS) if (useDefaults || kinds.includes(kind)) enabled.add(kind);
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
