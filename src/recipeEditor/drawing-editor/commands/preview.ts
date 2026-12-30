import { draftModes, buildDraft } from './drafting.js';
import { axes } from '../geometry/centerlines.js';
import type {
    ArrayCommands,
    CommandInputs,
    CommandSession,
    DrawingStore,
    EntityGeometry,
    Measurements,
    Pointer,
    Renderer,
    TransformCommands,
    Viewport,
} from '../types.js';
import type { Point2 } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../shared/core/dom.js';
import { leaderPlacement } from '../geometry/leader.js';
import { textArea } from '../geometry/text.js';
import { ARRAY_COMMANDS, DRAW_COMMANDS, TRANSFORM_COMMANDS, TRIPLE_POINT_COMMANDS } from './catalog.js';
import { template } from '../i18n.js';

import { moveDimension, angularMode, radialMode, placedDimension } from './dimension-input.js';
import { CREATION_GEOMETRY_MODES } from './creation.js';
const { add, dist, mul, sub } = G;

const DRAW_PREVIEW_EXCLUSIONS = new Set(['Point', 'Arc angles', 'Parallel line', 'Perpendicular line', 'Tangent line']);

// Renders the transient geometry of the active command. It is called from the
// renderer between the document and the cursor overlay.
/**
 * @param {object} deps
 * @param {import('../types.js').EditingCommands} deps.editing
 * @param {(point: import('../../types.js').Point2, onlySegments?: boolean) => import('../types.js').DrawingHit | null} deps.hit
 * @param {Renderer} deps.renderer
 * @param {Viewport} deps.viewport
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {Pointer} deps.pointer
 * @param {Measurements} deps.measurements
 * @param {CommandInputs} deps.inputs
 * @param {TransformCommands} deps.transforms
 * @param {ArrayCommands} deps.arrays
 * @param {EntityGeometry} deps.entities
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {ReturnType<typeof import('./clipboard.js').createClipboard>} deps.clipboard
 */
export function createPreviewPainter({
    hit,
    editing,
    renderer,
    viewport,
    store,
    session,
    pointer,
    measurements,
    inputs,
    transforms,
    arrays,
    entities,
    tell,
    clipboard,
}: {
    editing: import('../types.js').EditingCommands;
    hit: (point: import('../../types.js').Point2, onlySegments?: boolean) => import('../types.js').DrawingHit | null;
    renderer: Renderer;
    viewport: Viewport;
    store: DrawingStore;
    session: CommandSession;
    pointer: Pointer;
    measurements: Measurements;
    inputs: CommandInputs;
    transforms: TransformCommands;
    arrays: ArrayCommands;
    entities: EntityGeometry;
    tell: (text: string, error?: boolean) => void;
    clipboard: ReturnType<typeof import('./clipboard.js').createClipboard>;
}) {
    const { context, screen } = renderer;

    /**
     * MiniCAD shows the measured segment, end markers and the distance while
     * the second point is being picked, and keeps the last result on screen.
     * @param {Point2} a
     * @param {Point2} b
     * @param {boolean} live
     */
    function paintMeasurement(a: Point2, b: Point2, live: boolean) {
        renderer.strokeLine(a, b);
        const color = context.strokeStyle;
        context.save();
        context.fillStyle = color;
        for (const point of [a, b]) {
            const [x, y] = screen(point);
            context.beginPath();
            context.arc(x, y, 3, 0, G.TAU);
            context.fill();
        }
        const difference = sub(b, a);
        const distance = dist(a, b);
        const middle = screen(add(a, mul(difference, 0.5)));
        if (distance > G.TOL) {
            context.font = '12px Arial';
            context.textAlign = 'center';
            context.textBaseline = 'bottom';
            context.fillText(
                `${measurements.lengthText(distance)} ${measurements.displayUnit}`,
                middle[0],
                middle[1] - 10,
            );
        }
        context.restore();
        if (live && distance > G.TOL)
            tell(
                template(
                    'Distance {0} {1} | ΔX {2} | ΔY {3}',
                    measurements.lengthText(distance),
                    measurements.displayUnit,
                    measurements.lengthText(difference[0]),
                    measurements.lengthText(difference[1]),
                ),
            );
    }

    // Moving along the same contour does not change its offset.
    /** @type {{revision: DrawingStore['revision'], id: number, key: string, parts: ReturnType<typeof editing.offsetResult>['created']} | undefined} */
    let offsetPreview:
        | {
              revision: DrawingStore['revision'];
              id: number;
              key: string;
              parts: ReturnType<typeof editing.offsetResult>['created'];
          }
        | undefined;

    return function paintPreview() {
        if (session.mode !== 'Offset') offsetPreview = undefined;
        const mouse = pointer.mouse;
        const drag = pointer.drag;
        if (drag?.type === 'stretch') {
            const second = drag.stage === 'define' ? drag.current : drag.anchor;
            const offset = drag.stage === 'move' ? sub(drag.current, drag.anchor) : ([0, 0] as Point2);
            const a = screen(add(drag.origin, offset));
            const b = screen(add(second, offset));
            context.strokeRect(
                Math.min(a[0], b[0]),
                Math.min(a[1], b[1]),
                Math.abs(a[0] - b[0]),
                Math.abs(a[1] - b[1]),
            );
            if (drag.stage === 'move') {
                try {
                    for (const candidate of editing.stretchCandidates([drag.origin, drag.anchor, drag.current]))
                        renderer.draw(candidate, false, true);
                } catch {
                    /* Invalid intermediate geometry is not committed. */
                }
            }
            return;
        }
        if (session.propertyPreview) {
            renderer.draw(session.propertyPreview, false, true);
            if (session.mode === 'Select' || CREATION_GEOMETRY_MODES.has(session.mode)) return;
        }
        if (session.repositionId !== undefined) {
            const current = store.find(session.repositionId);
            if (current?.kind === 'dimension' && mouse) {
                const candidate = structuredClone(current);
                try {
                    moveDimension(candidate, mouse);
                    renderer.draw(candidate, false, true);
                } catch {
                    /* invalid position */
                }
            }
            return;
        }
        if (session.mode === 'Center lines') {
            const cursor = pointer.rawMouse ?? mouse;
            const source = cursor && hit(cursor)?.entity;
            if (source?.kind === 'circle' && store.editable(source))
                for (const axis of axes(source)) renderer.draw(axis, false, true);
            return;
        }
        const count = draftModes.get(session.mode);
        if (count) {
            // Temporary shelf and direction points must never become user input.
            const points = mouse ? [...session.points, mouse] : [...session.points];
            try {
                if (!session.draftTarget && points.length === 2) {
                    const [a, b] = points;
                    if (session.mode === 'Position') points.push(add(b, [measurements.mmToModel(20), 0]));
                    if (session.mode === 'Detail')
                        points.push(add(a, [dist(a, b) + measurements.mmToModel(10), measurements.mmToModel(7)]));
                    if (session.mode === 'Section') points.push(add(a, [-(b[1] - a[1]), b[0] - a[0]]));
                }
                if (
                    session.draftTarget ||
                    points.length === count ||
                    (session.mode === 'Section' && points.length > count)
                )
                    renderer.draw(buildDraft(session, measurements, points), false, true);
            } catch {
                if (session.draftTarget) renderer.draw(session.draftTarget, false, true);
            }
            return;
        }
        if (session.mode === 'Leader' && session.points.length && (session.textDraft || mouse)) {
            try {
                const points =
                    session.textDraft?.points ??
                    (mouse &&
                        leaderPlacement(
                            session.points[0],
                            session.points[1] ?? mouse,
                            session.points.length === 1 ? add(mouse, [measurements.mmToModel(20), 0]) : mouse,
                        ));
                if (!points) return;
                const [anchor, elbow, end, ...rest] = points;
                if (!anchor || !elbow || !end) return;
                /** @type {import('../types.js').LeaderShape} */
                const leader: import('../types.js').LeaderShape = {
                    ...measurements.leaderSizes(),
                    kind: 'leader',
                    points: [anchor, elbow, end, ...rest],
                    text: 'A',
                };
                if (session.textDraft)
                    Object.assign(leader, {
                        text: element('text-content').value,
                        headStyle: element('leader-head').value,
                        height: measurements.lengthField('text-height'),
                        arrowLength: measurements.lengthField('leader-length'),
                        arrowWidth: measurements.lengthField('leader-width'),
                    });
                if (leader.height > 0) renderer.draw(leader, false, true);
            } catch {
                // The pointer can temporarily coincide with the last point.
            }
            return;
        }
        if (ARRAY_COMMANDS.has(session.mode)) {
            try {
                const cursor = session.mode === 'Rectangular Array' ? mouse : undefined;
                for (const entity of arrays.copies(store.selectedEntities(), cursor))
                    renderer.draw(entity, false, true);
            } catch {
                // Partial or invalid input has no preview.
            }
            return;
        }
        if (session.mode === 'Text' && session.points.length && (session.textDraft || mouse)) {
            const area = session.textDraft ?? (mouse && textArea(session.points[0], mouse));
            if (!area) return;
            const { p, width, boxHeight } = area;
            if (!p) return;
            if (width !== undefined && boxHeight !== undefined)
                context.strokeRect(...screen(p), width * viewport.zoom, boxHeight * viewport.zoom);
            if (session.textDraft) {
                const text = element('text-content').value;
                const height = measurements.lengthField('text-height');
                const align = element('text-alignment').value;
                if (height > 0 && text)
                    renderer.draw(
                        {
                            kind: 'text',
                            p,
                            width,
                            text,
                            height,
                            align,
                            top: true,
                            attachment: align === 'center' ? 2 : align === 'right' ? 3 : 1,
                            angle: session.textDraft.angle ?? 0,
                            ...session.textAppearance,
                            gostFont: element('text-font').value,
                        },
                        false,
                        true,
                    );
            }
            return;
        }
        if (session.mode === 'Measure' && element('measure-kind').value === 'distance') {
            if (session.measurement) {
                paintMeasurement(session.measurement.a, session.measurement.b, false);
                return;
            }
            const first = session.points[0];
            if (first && mouse && session.points.length === 1) {
                paintMeasurement(first, mouse, true);
                return;
            }
        }
        if (session.mode === 'Paste insertion point') {
            for (const entity of clipboard.preview()) renderer.draw(entity, false, true);
            return;
        }
        if (!mouse) return;
        try {
            if (editing.referenceCommands.has(session.mode) && session.picks.length) {
                for (const candidate of editing.referenceCandidates(session.picks[0], mouse, pointer.rawMouse ?? mouse))
                    renderer.draw(candidate, false, true);
                return;
            }
            if (session.mode === 'Offset') {
                if (!pointer.rawMouse || pointer.drag) return;
                const found = hit(pointer.rawMouse, true);
                if (!found?.segment || !store.editable(found.entity)) return;
                const key = [
                    element('offset-side').value,
                    element('offset-corner').value,
                    element('value').value,
                    element('offset-right-distance').value,
                    measurements.displayUnit,
                ].join('|');
                const { revision } = store;
                const { id } = found.entity;
                if (
                    !offsetPreview ||
                    offsetPreview.revision !== revision ||
                    offsetPreview.id !== id ||
                    offsetPreview.key !== key
                ) {
                    offsetPreview = { revision, id, key, parts: [] };
                    offsetPreview.parts = editing.offsetResult(found).created;
                }
                for (const part of offsetPreview.parts) renderer.draw(part, false, true);
                return;
            }
            if (
                TRANSFORM_COMMANDS.has(session.mode) &&
                session.points.length &&
                store.selectedEntities().length &&
                !session.mode.includes('Array')
            ) {
                if (
                    session.mode === 'Move' ||
                    session.mode === 'Mirror' ||
                    ((session.mode === 'Rotate' || session.mode === 'Scale') && session.points.length === 2)
                )
                    transforms
                        .transformed([...session.points, mouse])
                        .forEach((entity) => renderer.draw(entity, false, true));
                else if (session.mode === 'Rotate' || session.mode === 'Scale')
                    transforms.transformed(session.points).forEach((entity) => renderer.draw(entity, false, true));
                return;
            }
            if (
                DRAW_COMMANDS.has(session.mode) &&
                session.points.length &&
                !DRAW_PREVIEW_EXCLUSIONS.has(session.mode)
            ) {
                if (
                    (session.mode === 'Spline' && session.points.length < 3) ||
                    (TRIPLE_POINT_COMMANDS.has(session.mode) && session.points.length < 2)
                ) {
                    for (let index = 1; index < session.points.length; index += 1)
                        renderer.strokeLine(session.points[index - 1], session.points[index]);
                    const last = session.points.at(-1);
                    if (last) renderer.strokeLine(last, mouse);
                } else {
                    const shape = inputs.construct([...session.points, mouse]);
                    if (CREATION_GEOMETRY_MODES.has(session.mode))
                        session.creation = {
                            ...shape,
                            id: -1,
                            layer: '0',
                        } as import('../types.js').DrawingEntity;
                    renderer.draw(shape, false, true);
                    if (!element('centerlines-field').hidden && element('centerlines').checked)
                        for (const axis of axes(shape)) renderer.draw(axis, false, true);
                }
            }
            if (
                angularMode(session.mode) ||
                radialMode(session.mode) ||
                (session.mode === 'Dimension' && session.picks.length)
            ) {
                for (const { segment } of session.picks)
                    if (segment) renderer.draw(entities.segmentEntity(segment), true, true);
                if (session.points.length === 3 || session.picks.length === (angularMode(session.mode) ? 2 : 1))
                    renderer.draw(placedDimension(session, inputs, inputs.dimensionLocation(mouse)), false, true);
                else if (session.points.length) {
                    if (session.points[1]) renderer.strokeLine(session.points[0], session.points[1]);
                    renderer.strokeLine(session.points[0], mouse);
                }
                return;
            }
            if (session.mode === 'Dimension' || session.mode.includes('dimension')) {
                if (session.points.length === 2)
                    renderer.draw(placedDimension(session, inputs, inputs.dimensionLocation(mouse)), false, true);
                else if (session.points.length === 1) {
                    renderer.strokeLine(session.points[0], mouse);
                }
            }
            const segment = session.picks[0]?.segment;
            if (segment) {
                renderer.draw(entities.segmentEntity(segment), true, true);
            }
        } catch {
            // Invalid intermediate input simply has no preview.
        }
    };
}
