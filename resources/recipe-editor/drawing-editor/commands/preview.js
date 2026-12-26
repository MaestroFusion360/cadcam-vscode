// @ts-check
/** @import { ArrayCommands, CommandInputs, CommandSession, DrawingStore, EntityGeometry, Measurements, Pointer, Renderer, TransformCommands, Viewport } from '../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { leaderPlacement } from '../geometry/leader.js';
import { textArea } from '../geometry/text.js';
import { ARRAY_COMMANDS, DRAW_COMMANDS, TRANSFORM_COMMANDS, TRIPLE_POINT_COMMANDS } from './catalog.js';

import { angularMode, radialMode, placedDimension } from './dimension-input.js';
const { add } = G;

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
}) {
    const { context, screen } = renderer;

    // Moving along the same contour does not change its offset.
    /** @type {{revision: DrawingStore['revision'], id: number, key: string, parts: ReturnType<typeof editing.offsetResult>['created']} | undefined} */
    let offsetPreview;

    return function paintPreview() {
        if (session.mode !== 'Offset') offsetPreview = undefined;
        const mouse = pointer.mouse;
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
                const leader = {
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
                } else renderer.draw(inputs.construct([...session.points, mouse]), false, true);
            }
            if (
                angularMode(session.mode) ||
                radialMode(session.mode) ||
                (session.mode === 'Dimension' && session.picks.length)
            ) {
                for (const { segment } of session.picks)
                    if (segment) renderer.draw(entities.segmentEntity(segment), true, true);
                if (session.points.length === 3 || session.picks.length === (angularMode(session.mode) ? 2 : 1))
                    renderer.draw(placedDimension(session, inputs, mouse), false, true);
                else if (session.points.length) {
                    if (session.points[1]) renderer.strokeLine(session.points[0], session.points[1]);
                    renderer.strokeLine(session.points[0], mouse);
                }
                return;
            }
            if (session.mode === 'Dimension' || session.mode.includes('dimension')) {
                if (session.points.length === 2)
                    renderer.draw(
                        {
                            ...inputs.dimensionFields(),
                            kind: 'dimension',
                            a: session.points[0],
                            b: session.points[1],
                            p: mouse,
                            dim:
                                session.mode === 'Horizontal dimension'
                                    ? 'horizontal'
                                    : session.mode === 'Vertical dimension'
                                      ? 'vertical'
                                      : 'aligned',
                        },
                        false,
                        true,
                    );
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
