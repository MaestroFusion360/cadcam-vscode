// @ts-check
/** @import { AnnotationDialogs, ArrayCommands, CommandInputs, CommandSession, DrawingHit, DrawingStore, EditingCommands, Measurements, Pointer, ToolPanel, TransformCommands } from '../types.js' */
/** @import { Point2 } from '../../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { errorMessage, runSafely } from '../../js/core/errors.js';
import { magnitude } from '../../js/core/math.js';
import { leaderPlacement } from '../geometry/leader.js';
import { textArea } from '../geometry/text.js';
import { L, template } from '../i18n.js';
import { ARRAY_COMMANDS, TRANSFORM_COMMANDS, TRIPLE_POINT_COMMANDS, VARIABLE_POINT_COMMANDS } from './catalog.js';

import { angularMode, radialMode, placedDimension } from './dimension-input.js';
const { dist, sub } = G;

const EDIT_MODES = new Set([
    'Trim',
    'Trim segment',
    'Break element',
    'Fillet',
    'Chamfer',
    'Offset',
    'Parallel line',
    'Perpendicular line',
    'Tangent line',
]);

const TWO_POINT_DISTANCE_COMMANDS = new Set(['Measure']);

/** @param {string} mode */
const isDimensionMode = (mode) => mode === 'Dimension' || mode.includes('dimension');

// Runs the interactive command state machine: activation, point picking,
// completion and cancellation. Geometry and document work lives in dedicated
// command modules.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {CommandInputs} deps.inputs
 * @param {Measurements} deps.measurements
 * @param {EditingCommands} deps.editing
 * @param {TransformCommands} deps.transforms
 * @param {ArrayCommands} deps.arrays
 * @param {AnnotationDialogs} deps.annotations
 * @param {Pointer} deps.pointer
 * @param {(point: Point2, onlySegments?: boolean) => DrawingHit | null} deps.hit
 * @param {() => void} deps.render
 * @param {() => void} deps.refresh
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {ToolPanel} deps.toolPanel
 * @param {() => string} deps.getActiveLayer
 */
export function createCommandController({
    store,
    session,
    inputs,
    measurements,
    editing,
    transforms,
    arrays,
    annotations,
    pointer,
    hit,
    render,
    refresh,
    tell,
    toolPanel,
    getActiveLayer,
}) {
    function promptFor() {
        if (session.mode === 'Select')
            return element('mode') ? L('Select entities. Drag left to right: window; right to left: crossing.') : '';
        if (TRANSFORM_COMMANDS.has(session.mode) && !store.selectedEntities().length)
            return L('Select entities, then press Enter or click the command again.');
        if (radialMode(session.mode) || (session.mode === 'Dimension' && session.picks.length))
            return L(session.picks.length ? 'Place the dimension' : 'Pick a circle or arc');
        if (session.mode === 'Angular dimension')
            return L(
                ['Pick the first straight edge', 'Pick the second straight edge', 'Place the dimension'][
                    session.picks.length
                ],
            );
        if (session.mode === 'Three-point dimension')
            return L(
                ['Pick the angle vertex', 'Pick the first ray', 'Pick the second ray', 'Place the dimension'][
                    session.points.length
                ],
            );
        if (session.mode === 'Join') return L('Select connected entities and press Enter.');
        if (session.mode === 'Trim')
            return L(session.picks.length ? 'Pick the cutting segment.' : 'Pick the segment on the side to KEEP.');
        if (session.mode === 'Trim segment')
            return L('Click the portion to remove; all other visible curves act as cutters.');
        if (session.mode === 'Fillet' || session.mode === 'Chamfer')
            return L(session.picks.length ? 'Pick the second kept segment.' : 'Pick the first kept segment.');
        if (session.mode === 'Offset') return L('Set the distance and side, then pick a curve.');
        if (session.mode === 'Hatch') return L('Click inside a closed boundary. Set spacing and angle.');
        if (session.mode === 'Text')
            return L(
                session.points.length
                    ? 'Pick the opposite corner of the text area.'
                    : 'Pick the first corner of the text area.',
            );
        if (session.mode === 'Leader')
            return [L('Pick the arrow tip.'), L('Pick the elbow.'), L('Pick the shelf end.')][
                Math.min(session.points.length, 2)
            ];
        if (session.mode === 'Measure' && element('measure-kind').value !== 'distance')
            return L('Pick an object to measure.');
        if (session.mode === 'Circular Array') return L('Pick or enter the center, then finish the array.');
        if (session.mode === 'Rectangular Array')
            return L('Set the spacing or pick two points, then finish the array.');
        if (session.mode === 'Break element') return L('Pick a segment at the break point.');
        if (session.mode === 'Parallel line' && session.picks.length)
            return L('Pick the start point. A fixed offset uses the side you pick.');
        if (
            session.mode === 'Parallel line' ||
            session.mode === 'Perpendicular line' ||
            session.mode === 'Tangent line'
        )
            return L(session.picks.length ? 'Pick insertion point.' : 'Pick the reference curve.');
        if (VARIABLE_POINT_COMMANDS.has(session.mode)) return L('Pick points; Enter finishes, C closes a polyline.');
        if (session.mode === 'Move' || session.mode === 'Mirror')
            return L(session.points.length ? 'Pick destination / axis end.' : 'Pick base point / axis start.');
        if (session.mode === 'Rotate' || session.mode === 'Scale')
            return !session.points.length
                ? L('Pick center.')
                : session.points.length === 1
                  ? L('Pick reference point, or Enter uses numeric Value.')
                  : L('Pick new direction / distance.');
        return TRIPLE_POINT_COMMANDS.has(session.mode)
            ? template('Pick point {0} of 3', session.points.length + 1)
            : template('Pick point {0}', session.points.length + 1);
    }

    function updateTool() {
        toolPanel.sync(session.mode);
        tell(promptFor());
    }

    /**
     * @param {string} [text]
     */
    function finish(text) {
        session.resetPoints();
        session.setPicks([]);
        tell(text || promptFor());
        render();
    }

    function cancel() {
        if (element('text-dialog').open) element('text-dialog').close();
        if (element('tolerance-dialog').open) element('tolerance-dialog').close();
        if (isDimensionMode(session.mode)) {
            try {
                session.dimensionStyle = inputs.dimensionStyle();
            } catch {
                /* Keep the last valid style. */
            }
        }
        session.reset();
        pointer.setDrag(null);
        updateTool();
        render();
    }

    /**
     * @param {string} nextMode
     */
    function activate(nextMode) {
        if (nextMode === 'Delete') {
            if (store.selectedEntities().length)
                store.change(() => store.remove(store.selectedEntities().map((entity) => entity.id)));
            return;
        }
        if (nextMode === 'Join' && store.selectedEntities().length >= 2) {
            editing.join();
            return;
        }
        if (session.mode !== nextMode) {
            const wasDimension = isDimensionMode(session.mode);
            const nextDimension = isDimensionMode(nextMode);
            if (wasDimension && !nextDimension) {
                try {
                    session.dimensionStyle = inputs.dimensionStyle();
                } catch {
                    /* Keep the last valid style. */
                }
            }
            element('infinite').checked = false;
            if (nextMode === 'Parallel line') {
                element('parallel-offset').value = '';
                element('parallel-both').checked = false;
            }
            session.mode = nextMode;
            session.resetPoints();
            session.setPicks([]);
            if (nextDimension) {
                if (!wasDimension) inputs.setDimensionStyle(session.dimensionStyle);
                session.dimensionOptions = session.dimensionDefaults;
            }
            if (
                [
                    'Offset',
                    'Fillet',
                    'Chamfer',
                    'Tangent line',
                    'Parallel line',
                    'Perpendicular line',
                    'Arc angles',
                    'Arc 2 points + R',
                ].includes(nextMode)
            )
                measurements.setLengthField('value', measurements.mmToModel(5));
            if (nextMode === 'Scale') element('value').value = '2';
            if (nextMode === 'Rotate') element('value').value = '45';
            if (nextMode === 'Circular Array') element('sweep').value = '360';
            if (['Move', 'Rotate', 'Scale', 'Mirror', 'Offset'].includes(nextMode))
                element('copy').checked = nextMode === 'Mirror' || nextMode === 'Offset';
            if (nextMode === 'Hatch') {
                measurements.setLengthField('value', measurements.mmToModel(3));
                element('value2').value = '45';
            }
        }
        updateTool();
        render();
    }

    /** @param {Point2} point @param {Point2} [raw] */
    function pick(point, raw = point) {
        try {
            if (TRANSFORM_COMMANDS.has(session.mode) && !store.selectedEntities().length) {
                const found = hit(raw);
                if (found && store.editable(found.entity)) {
                    store.selection.add(found.entity.id);
                    refresh();
                    tell(promptFor());
                }
                return;
            }
            if (session.mode === 'Join') {
                const found = hit(raw);
                if (found && store.editable(found.entity)) {
                    store.selection.add(found.entity.id);
                    refresh();
                }
                return;
            }
            if (session.mode === 'Text') {
                if (!session.points.length) {
                    session.points.push(point);
                    tell(promptFor());
                    render();
                } else {
                    const area = textArea(session.points[0], point);
                    if (area.width < 1e-8 || area.boxHeight < 1e-8)
                        throw Error(L('Pick two opposite corners of the text area'));
                    annotations.openText({ ...area, kind: 'text' });
                }
                return;
            }
            if (session.mode === 'Leader') {
                if (session.points.length < 2) {
                    if (session.points.length && dist(session.points[0], point) < 1e-9)
                        throw Error(L('Pick an elbow distinct from the arrow tip'));
                    session.points.push(point);
                    tell(promptFor());
                    render();
                } else {
                    runSafely(
                        () =>
                            annotations.openText({
                                ...measurements.leaderSizes(),
                                kind: 'leader',
                                points: leaderPlacement(session.points[0], session.points[1], point),
                                text: 'A',
                            }),
                        (error) => tell(errorMessage(error), true),
                    );
                }
                return;
            }
            if (session.mode === 'Hatch') {
                editing.hatchAt(raw);
                return;
            }
            if (session.mode === 'Measure' && element('measure-kind').value !== 'distance') {
                finish(editing.measure(hit(raw)?.entity, element('measure-kind').value));
                return;
            }
            if (EDIT_MODES.has(session.mode)) {
                if (session.picks.some(({ entity }) => store.find(entity.id) !== entity || !store.editable(entity))) {
                    session.setPicks([]);
                    throw Error(L('Pick an editable curve'));
                }
                if (editing.referenceCommands.has(session.mode) && session.picks.length) {
                    editing.referenceLine(session.picks[0], point, raw);
                    return;
                }
                const found = hit(raw, true);
                if (!found || !store.editable(found.entity)) throw Error(L('Pick an editable curve'));
                if (session.mode === 'Offset') {
                    editing.offset(found);
                    return;
                }
                if (editing.applyCurveCommand(found, point)) return;
                tell(promptFor());
                render();
                return;
            }
            if (radialMode(session.mode) || (session.mode === 'Dimension' && !session.points.length)) {
                if (session.picks.length) {
                    const dimension = placedDimension(session, inputs, point);
                    store.change(() => store.put(dimension, getActiveLayer()));
                    finish(L('Dimension created'));
                    return;
                }
                const found = hit(raw, true);
                if (found?.segment && Math.abs(found.segment.bulge) > 1e-12) {
                    session.setPicks([found]);
                    updateTool();
                    render();
                    return;
                }
                if (radialMode(session.mode)) throw Error(L('Pick a circle or arc'));
            }
            if (angularMode(session.mode)) {
                if (session.mode === 'Angular dimension' && session.picks.length < 2) {
                    const found = hit(raw, true);
                    const segment = found?.segment;
                    if (!segment || Math.abs(segment.bulge) > 1e-12) throw Error(L('Pick a straight edge'));
                    const first = session.picks[0]?.segment;
                    if (first && !G.line_intersection(first.start, first.end, segment.start, segment.end))
                        throw Error(L('The lines must not be parallel or coincident'));
                    session.picks.push(found);
                } else if (session.mode === 'Three-point dimension' && session.points.length < 3) {
                    const [center, a] = session.points;
                    if (center && dist(center, point) < 1e-9) throw Error(L('Pick a point away from the vertex'));
                    if (
                        a &&
                        Math.abs(G.cross(sub(a, center), sub(point, center))) <=
                            1e-9 * dist(center, a) * dist(center, point)
                    )
                        throw Error(L('Choose two non-collinear rays'));
                    session.points.push(point);
                } else {
                    const dimension = placedDimension(session, inputs, point);
                    store.change(() => store.put(dimension, getActiveLayer()));
                    finish(L('Dimension created'));
                    return;
                }
                updateTool();
                render();
                return;
            }
            session.points.push(point);
            if (TWO_POINT_DISTANCE_COMMANDS.has(session.mode) && session.points.length === 2) {
                const difference = sub(session.points[1], session.points[0]);
                finish(
                    template(
                        'Distance {0} {1} | ΔX {2} | ΔY {3}',
                        measurements.lengthText(magnitude(difference)),
                        measurements.displayUnit,
                        measurements.lengthText(difference[0]),
                        measurements.lengthText(difference[1]),
                    ),
                );
                return;
            }
            if (session.mode === 'Circular Array') {
                measurements.setLengthField('center-x', point[0]);
                measurements.setLengthField('center-y', point[1]);
                finish(L('Array center set. Finish applies the array.'));
                return;
            }
            if (session.mode === 'Rectangular Array' && session.points.length === 2) {
                const [dx, dy] = sub(session.points[1], session.points[0]);
                measurements.setLengthField('spacing-x', dx);
                measurements.setLengthField('spacing-y', dy);
                finish(L('Array spacing set. Finish applies the array.'));
                return;
            }
            if (TRANSFORM_COMMANDS.has(session.mode)) {
                if (
                    ((session.mode === 'Move' || session.mode === 'Mirror') && session.points.length === 2) ||
                    ((session.mode === 'Rotate' || session.mode === 'Scale') && session.points.length === 3)
                )
                    transforms.applyTransform(session.points);
                else tell(promptFor());
                render();
                return;
            }
            if (session.mode === 'Dimension' || session.mode.includes('dimension')) {
                if (session.points.length === 3) {
                    const [a, b, p] = session.points;
                    const dim =
                        session.mode === 'Horizontal dimension'
                            ? 'horizontal'
                            : session.mode === 'Vertical dimension'
                              ? 'vertical'
                              : 'aligned';
                    const length =
                        dim === 'horizontal'
                            ? Math.abs(b[0] - a[0])
                            : dim === 'vertical'
                              ? Math.abs(b[1] - a[1])
                              : dist(a, b);
                    if (length < 1e-8 || !Number.isFinite(inputs.value()) || inputs.value() <= 0) {
                        if (length < 1e-8) session.setPoints([a]);
                        else session.points.pop();
                        throw Error(L('Pick two distinct dimension points and use a positive text height'));
                    }
                    let fields;
                    try {
                        fields = inputs.dimensionFields(length);
                    } catch (error) {
                        session.points.pop();
                        throw error;
                    }
                    store.change(() => store.put({ ...fields, kind: 'dimension', a, b, p, dim }, getActiveLayer()));
                    finish(L('Dimension created'));
                } else tell(promptFor());
                render();
                return;
            }
            if (VARIABLE_POINT_COMMANDS.has(session.mode)) {
                tell(promptFor());
                render();
                return;
            }
            if (
                session.mode === 'Point' ||
                session.mode === 'Arc angles' ||
                session.points.length === (TRIPLE_POINT_COMMANDS.has(session.mode) ? 3 : 2)
            ) {
                const entity = inputs.construct(session.points);
                store.change(() => store.put(entity, getActiveLayer()));
                finish(template('{0} created', L(session.mode)));
            } else {
                tell(promptFor());
                render();
            }
        } catch (error) {
            tell(errorMessage(error), true);
            if (session.points.length > 1 && !angularMode(session.mode)) session.points.pop();
            render();
        }
    }

    function complete(closed = false) {
        try {
            if (ARRAY_COMMANDS.has(session.mode)) {
                arrays.apply();
                return;
            }
            if (session.mode === 'Join') {
                editing.join();
                return;
            }
            if ((session.mode === 'Rotate' || session.mode === 'Scale') && session.points.length === 1) {
                transforms.applyTransform(session.points);
                return;
            }
            if (VARIABLE_POINT_COMMANDS.has(session.mode)) {
                const entity = inputs.construct(session.points, closed);
                store.change(() => store.put(entity, getActiveLayer()));
                finish(template('{0} created', L(session.mode)));
                return;
            }
            if (!store.selectedEntities().length) tell(promptFor());
            else tell(L('Selection ready'));
        } catch (error) {
            tell(errorMessage(error), true);
        }
    }

    return { activate, cancel, complete, finish, pick, promptFor, updateTool };
}
