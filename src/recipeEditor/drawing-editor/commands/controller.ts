import { draftModes, initDraft, buildDraft } from './drafting.js';
import { addAxes } from '../geometry/centerlines.js';
import type {
    AnnotationDialogs,
    ArrayCommands,
    CommandInputs,
    CommandSession,
    DrawingHit,
    DrawingStore,
    EditingCommands,
    Measurements,
    Pointer,
    ToolPanel,
    TransformCommands,
} from '../types.js';
import type { Point2 } from '../../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../shared/core/dom.js';
import { errorMessage, runSafely } from '../../shared/core/errors.js';
import { magnitude } from '../../shared/core/math.js';
import { leaderPlacement } from '../geometry/leader.js';
import { textArea } from '../geometry/text.js';
import { L, template } from '../i18n.js';
import {
    ARRAY_COMMANDS,
    SYMBOL_COMMANDS,
    TRANSFORM_COMMANDS,
    TRIPLE_POINT_COMMANDS,
    VARIABLE_POINT_COMMANDS,
} from './catalog.js';
import { symbolDefaults } from '../geometry/symbols.js';
import { CLIPBOARD_MODES, clipboardKind } from './clipboard.js';
import { CREATION_GEOMETRY_MODES } from './creation.js';

import { moveDimension, angularMode, radialMode, placedDimension, dimensionReady } from './dimension-input.js';
const { dist, sub } = G;

const EDIT_MODES = new Set([
    'Trim',
    'Extend',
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

/** @type {Record<'copy' | 'cut' | 'paste', string>} */
const CLIPBOARD_MESSAGES: Record<'copy' | 'cut' | 'paste', string> = {
    copy: 'Copied {0} entities',
    cut: 'Cut {0} entities',
    paste: 'Pasted {0} entities',
};

/** @param {string} mode */
const isDimensionMode = (mode: string) =>
    mode === 'Dimension' || (mode !== 'Reposition dimension' && mode.includes('dimension'));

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
 * @param {()=>void} [deps.closeHatch]
 * @param {ReturnType<typeof import('./clipboard.js').createClipboard>} deps.clipboard
 * @param {Pointer} deps.pointer
 * @param {(point: Point2, onlySegments?: boolean) => DrawingHit | null} deps.hit
 * @param {() => void} deps.render
 * @param {() => void} deps.refresh
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {ToolPanel} deps.toolPanel
 * @param {() => string} deps.getActiveLayer
 * @param {() => void} deps.focusCanvas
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
    closeHatch,
    clipboard,
    pointer,
    hit,
    render,
    refresh,
    tell,
    toolPanel,
    getActiveLayer,
    focusCanvas,
}: {
    store: DrawingStore;
    session: CommandSession;
    inputs: CommandInputs;
    measurements: Measurements;
    editing: EditingCommands;
    transforms: TransformCommands;
    arrays: ArrayCommands;
    annotations: AnnotationDialogs;
    closeHatch?: () => void;
    clipboard: ReturnType<typeof import('./clipboard.js').createClipboard>;
    pointer: Pointer;
    hit: (point: Point2, onlySegments?: boolean) => DrawingHit | null;
    render: () => void;
    refresh: () => void;
    tell: (text: string, error?: boolean) => void;
    toolPanel: ToolPanel;
    getActiveLayer: () => string;
    focusCanvas: () => void;
}) {
    /** @param {import('../types.js').Shape} shape @returns {import('../types.js').DrawingEntity} */
    function asDraft(shape: import('../types.js').Shape): import('../types.js').DrawingEntity {
        return { ...shape, id: -1, layer: '0' } as import('../types.js').DrawingEntity;
    }
    function defaultCreationDraft() {
        if (!CREATION_GEOMETRY_MODES.has(session.mode)) return undefined;
        try {
            const shape = inputs.defaultCreation();
            return shape ? asDraft(shape) : undefined;
        } catch {
            return undefined;
        }
    }
    /** @param {Point2[]} points */
    function saveDraft(points: Point2[]) {
        const shape = buildDraft(session, measurements, points);
        const target = session.draftTarget;
        store.change(
            () => {
                if (target) {
                    const current = store.find(target.id);
                    if (!current || !store.editable(current)) throw Error(L('Select an annotation'));
                    Object.assign(current, shape);
                } else store.setSelection([store.put(shape, getActiveLayer()).id]);
            },
            target ? [target.id] : [],
        );
        activate('Select');
        refresh();
        finish();
    }
    /** @param {Point2} p */
    function commitDimension(p: Point2, fixed = false) {
        const dimension = placedDimension(session, inputs, fixed ? inputs.dimensionLocation(p) : p);
        store.change(() => store.put(dimension, getActiveLayer()), []);
        session.dimensionOptions = session.dimensionDefaults;
        element('coordinate').value = '';
        element('coordinate-y').value = '';
        finish(L('Dimension created'));
    }
    /** @param {DrawingHit} found */
    function acceptEdge(found: DrawingHit) {
        const segment = found.segment;
        if (!segment || !['circle', 'line', 'rectangle', 'arc', 'polyline'].includes(found.entity.kind)) return false;
        const curved = Math.abs(segment.bulge) > 1e-12;
        if (curved && !(radialMode(session.mode) || session.mode === 'Dimension')) return false;
        if (!curved && radialMode(session.mode)) return false;
        if (!curved) {
            if (session.mode === 'Horizontal dimension' && Math.abs(segment.start[0] - segment.end[0]) < 1e-9)
                return false;
            if (session.mode === 'Vertical dimension' && Math.abs(segment.start[1] - segment.end[1]) < 1e-9)
                return false;
            session.setPoints([
                [segment.start[0], segment.start[1]],
                [segment.end[0], segment.end[1]],
            ]);
        }
        session.setPicks([found]);
        return true;
    }
    /** @param {import('../types.js').DrawingEntity} entity */
    function reposition(entity: import('../types.js').DrawingEntity) {
        cancel();
        session.repositionId = entity.id;
        session.mode = 'Reposition dimension';
        updateTool();
        render();
    }
    function promptFor() {
        if (session.repositionId !== undefined) return L('Place the dimension');
        if (isDimensionMode(session.mode) && dimensionReady(session)) return L('Place the dimension');
        if (session.draftTarget) return L('Edit the parameters and press Apply');
        const n = session.points.length;
        if (draftModes.has(session.mode) && n === 0) return L('Pick the insertion point');
        if (session.mode === 'Detail' && n === 1) return L('Pick the radius point');
        if (session.mode === 'Section' && n >= 2 && element('macro-broken').checked)
            return L('Pick the next vertex or the viewing side, then Apply');
        if (session.mode === 'Section' && n === 1) return L('Pick the section end');
        if ((session.mode === 'Section' && n >= 2) || (session.mode === 'View' && n))
            return L('Pick the viewing direction');
        if ((session.mode === 'Position' && n === 1) || (session.mode === 'Detail' && n === 2))
            return L('Pick the leader elbow');
        if (session.mode === 'Position' && n === 2) return L('Pick the shelf end');
        if (session.mode === 'Center lines') return L('Select a circle');
        if (session.mode === 'Select')
            return element('mode') ? L('Select entities. Drag left to right: window; right to left: crossing.') : '';
        if (session.mode === CLIPBOARD_MODES.copy) return L('Pick the copy base point. Click or press Enter.');
        if (session.mode === CLIPBOARD_MODES.cut) return L('Pick the cut base point. Click or press Enter.');
        if (session.mode === CLIPBOARD_MODES.paste) return L('Pick the paste insertion point. Click or press Enter.');
        if (SYMBOL_COMMANDS.has(session.mode)) return L('Pick annotation insertion point.');
        if (TRANSFORM_COMMANDS.has(session.mode) && !store.selectedEntities().length)
            return L('Select entities, then press Enter or click the command again.');
        if (radialMode(session.mode) || (session.mode === 'Dimension' && session.picks.length))
            return L(session.picks.length ? 'Place the dimension' : 'Pick a circle or arc');
        if (
            [
                'Dimension',
                'Linear dimension',
                'Aligned dimension',
                'Horizontal dimension',
                'Vertical dimension',
            ].includes(session.mode)
        ) {
            if (session.points.length) return L('Pick the second extension point');
            return session.mode === 'Dimension'
                ? L('Pick an edge, circle, arc or first point')
                : L('Pick an edge or the first point');
        }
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
        if (session.mode === 'Extend')
            return L(
                session.picks.length ? 'Pick the extension boundary' : 'Pick the line or arc near the end to extend',
            );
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
        if (session.mode === 'Measure' && element('measure-kind').value === 'distance')
            return L(session.points.length ? 'Pick the second measurement point' : 'Pick the first measurement point');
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
    function finish(text?: string) {
        session.creation = undefined;
        session.propertyPreview = undefined;
        session.resetPoints();
        session.setPicks([]);
        session.creation = defaultCreationDraft();
        tell(text || promptFor());
        render();
        focusCanvas();
    }

    /** @param {import('../types.js').Shape} shape */
    function finishCreation(shape: import('../types.js').Shape) {
        const name = session.mode;
        session.propertyPreview = undefined;
        let createdShape = shape;
        if (['Line', 'Horizontal', 'Vertical'].includes(name) && shape.kind === 'line' && element('infinite').checked) {
            const [first, second] = shape.vertices;
            if (first && second)
                createdShape = {
                    kind: 'xline',
                    p: [first[0], first[1]],
                    direction: G.unit(G.sub([first[0], first[1]], [second[0], second[1]])),
                };
        }
        const centerlines = !element('centerlines-field').hidden && element('centerlines').checked;
        store.change(() => {
            const created = store.put(createdShape, getActiveLayer());
            if (centerlines) addAxes(store, created);
            store.setSelection([created.id]);
        }, []);
        session.creation = undefined;
        activate('Select');
        refresh();
        finish(template('{0} created', L(name)));
    }

    function cancel() {
        closeHatch?.();
        if (element('text-dialog').open) element('text-dialog').close();
        if (element('tolerance-dialog').open) element('tolerance-dialog').close();
        if (element('symbol-dialog').open) element('symbol-dialog').close();
        if (isDimensionMode(session.mode)) {
            try {
                session.dimensionStyle = inputs.dimensionStyle();
            } catch {
                /* Keep the last valid style. */
            }
        }
        clipboard.cancelPending();
        session.reset();
        pointer.setDrag(null);
        updateTool();
        render();
        focusCanvas();
    }

    /**
     * Start choosing the base point for copy/cut or the insertion point for
     * paste. The clipboard is only touched after a point is accepted.
     * @param {'copy' | 'cut' | 'paste'} kind
     */
    function beginClipboard(kind: 'copy' | 'cut' | 'paste') {
        clipboard.prepare(kind);
        if (session.mode !== 'Select') session.reset();
        session.measurement = undefined;
        session.mode = CLIPBOARD_MODES[kind];
        session.resetPoints();
        session.setPicks([]);
        pointer.setDrag(null);
        updateTool();
        render();
        focusCanvas();
    }

    /** @type {number[]} */
    let dimensionPreselected: number[] = [];
    /** @param {string} nextMode */
    function activate(nextMode: string) {
        session.measurement = undefined;
        session.propertyPreview = undefined;
        clipboard.cancelPending();
        if (nextMode === 'Center lines') {
            const circles = store.selectedEntities().filter((e) => e.kind === 'circle');
            if (circles.length) {
                store.change(() => circles.forEach((c) => addAxes(store, c)), []);
                return;
            }
        }
        if (nextMode === 'Delete') {
            if (store.selectedEntities().length)
                store.change(() => store.remove(store.selectedEntities().map((entity) => entity.id)), []);
            return;
        }
        if (nextMode === 'Join' && store.selectedEntities().length >= 2) {
            editing.join();
            return;
        }
        if (session.mode !== nextMode) {
            const wasDimension = isDimensionMode(session.mode);
            const nextDimension = isDimensionMode(nextMode);
            const previousCurve = wasDimension ? session.picks.find((p) => p.segment?.bulge) : undefined;
            if (nextDimension && !wasDimension) dimensionPreselected = store.selectedEntities().map((e) => e.id);
            if (!nextDimension) dimensionPreselected = [];
            if (wasDimension && !nextDimension) {
                try {
                    session.dimensionStyle = inputs.dimensionStyle();
                } catch {
                    /* Keep the last valid style. */
                }
            }
            session.draftTarget = undefined;
            session.repositionId = undefined;
            session.creation = undefined;
            if (draftModes.has(nextMode)) initDraft(measurements, nextMode);
            session.mode = nextMode;
            session.resetPoints();
            session.setPicks([]);
            if (nextDimension) {
                if (!wasDimension) inputs.setDimensionStyle(session.dimensionStyle);
                session.dimensionOptions = session.dimensionDefaults;
                const selected = dimensionPreselected.flatMap((id) => {
                    const e = store.find(id);
                    return e ? [e] : [];
                });
                if (previousCurve && (nextMode === 'Dimension' || radialMode(nextMode))) {
                    const e = store.find(previousCurve.entity.id);
                    if (e?.vertices) {
                        const segment = [...new G.Contour(e.vertices, e.closed).segments()][previousCurve.index];
                        if (segment?.bulge) acceptEdge({ ...previousCurve, entity: e, segment });
                    }
                }
                if (
                    !session.picks.length &&
                    nextMode !== 'Three-point dimension' &&
                    (selected.length === 1 || (nextMode === 'Angular dimension' && selected.length === 2))
                ) {
                    for (const entity of selected) {
                        if (!entity.vertices || !['circle', 'arc', 'line'].includes(entity.kind)) continue;
                        const segment = [...new G.Contour(entity.vertices, entity.closed).segments()][0];
                        if (!segment) continue;
                        const found = {
                            entity,
                            segment,
                            index: 0,
                            point: [segment.start[0], segment.start[1]] as Point2,
                        };
                        if (nextMode === 'Angular dimension') {
                            if (entity.kind !== 'line') continue;
                            const first = session.picks[0]?.segment;
                            if (!first || G.line_intersection(first.start, first.end, segment.start, segment.end))
                                session.picks.push(found);
                        } else acceptEdge(found);
                    }
                }
                store.setSelection([]);
            }
        }
        updateTool();
        if (CREATION_GEOMETRY_MODES.has(session.mode)) session.creation = defaultCreationDraft();
        if (nextMode === 'Hatch') editing.hatchSelection();
        render();
        focusCanvas();
    }

    /** @param {Point2} point @param {Point2} [raw] */
    function pick(point: Point2, raw: Point2 = point) {
        try {
            if (session.repositionId !== undefined) {
                const entity = store.find(session.repositionId);
                if (entity?.kind !== 'dimension' || !store.editable(entity)) throw Error(L('Select a dimension'));
                store.change(() => moveDimension(entity, point), [entity.id]);
                cancel();
                return;
            }
            if (session.mode === 'Center lines') {
                const circle = hit(raw)?.entity;
                if (circle?.kind !== 'circle') throw Error(L('Select a circle'));
                store.change(() => addAxes(store, circle), []);
                finish();
                return;
            }
            const kind = clipboardKind(session.mode);
            if (kind) {
                const count = clipboard.pick(kind, point);
                activate('Select');
                finish(template(CLIPBOARD_MESSAGES[kind], count));
                return;
            }
            const count = draftModes.get(session.mode);
            if (count) {
                if (session.draftTarget) return;
                if (
                    session.points.length === 1 &&
                    ['Position', 'Section', 'Detail', 'View'].includes(session.mode) &&
                    G.dist(session.points[0], point) < 1e-9
                )
                    throw Error(L('Points must differ'));
                const points = [...session.points, point];
                if (points.length < count || (session.mode === 'Section' && element('macro-broken').checked)) {
                    session.points.push(point);
                    tell(promptFor());
                    render();
                    return;
                }
                saveDraft(points);
                return;
            }
            const symbolFamily = SYMBOL_COMMANDS.get(session.mode);
            if (symbolFamily) {
                const name = session.mode;
                let created = 0;
                store.change(() => {
                    created = store.put(
                        symbolDefaults(symbolFamily, point, measurements.mmToModel(5)),
                        getActiveLayer(),
                    ).id;
                }, []);
                store.setSelection([created]);
                refresh();
                activate('Select');
                finish(template('{0} created', L(name)));
                return;
            }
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
                const selected = hit(raw)?.entity;
                if (selected?.kind !== 'hatch') editing.hatchAt(raw);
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
                if (
                    !found ||
                    (!store.editable(found.entity) &&
                        !(session.mode === 'Extend' && session.picks.length && store.visible(found.entity)))
                )
                    throw Error(L('Pick an editable curve'));
                if (session.mode === 'Offset') {
                    editing.offset(found);
                    return;
                }
                if (editing.applyCurveCommand(found, point)) return;
                tell(promptFor());
                render();
                return;
            }
            if (isDimensionMode(session.mode)) {
                if (dimensionReady(session)) {
                    commitDimension(point, true);
                    return;
                }
                if (!angularMode(session.mode) && !session.points.length) {
                    const found = hit(raw, true);
                    if (found && acceptEdge(found)) {
                        updateTool();
                        render();
                        return;
                    }
                    if (radialMode(session.mode)) throw Error(L('Pick a circle or arc'));
                }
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
                    store.change(() => store.put(dimension, getActiveLayer()), []);
                    finish(L('Dimension created'));
                    return;
                }
                updateTool();
                render();
                return;
            }
            if (
                session.mode === 'Measure' &&
                element('measure-kind').value === 'distance' &&
                session.points.length === 0
            )
                session.measurement = undefined;
            session.points.push(point);
            if (TWO_POINT_DISTANCE_COMMANDS.has(session.mode) && session.points.length === 2) {
                const difference = sub(session.points[1], session.points[0]);
                const first = session.points[0];
                const second = session.points[1];
                if (first && second) session.measurement = { a: first, b: second };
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
                finish(L('Array center set. Press Apply to create the array.'));
                return;
            }
            if (session.mode === 'Rectangular Array' && session.points.length === 2) {
                const [dx, dy] = sub(session.points[1], session.points[0]);
                measurements.setLengthField('spacing-x', dx);
                measurements.setLengthField('spacing-y', dy);
                finish(L('Array spacing set. Press Apply to create the array.'));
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
            if (isDimensionMode(session.mode)) {
                if (session.points.length === 2) {
                    const [a, b] = session.points;
                    if (
                        dist(a, b) < 1e-9 ||
                        (session.mode === 'Horizontal dimension' && Math.abs(a[0] - b[0]) < 1e-9) ||
                        (session.mode === 'Vertical dimension' && Math.abs(a[1] - b[1]) < 1e-9)
                    ) {
                        session.points.pop();
                        throw Error(L('Dimension must have a nonzero measured length'));
                    }
                }
                tell(promptFor());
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
                store.change(() => {
                    const created = store.put(entity, getActiveLayer());
                    if (!element('centerlines-field').hidden && element('centerlines').checked) addAxes(store, created);
                    store.setSelection([created.id]);
                }, []);
                toolPanel.showOrigin(session.points[0]);
                finish(template('{0} created', L(session.mode)));
            } else {
                tell(promptFor());
                render();
            }
        } catch (error) {
            tell(errorMessage(error), true);
            if (
                !isDimensionMode(session.mode) &&
                !draftModes.has(session.mode) &&
                session.points.length > 1 &&
                !angularMode(session.mode)
            )
                session.points.pop();
            render();
        }
    }

    function complete(closed = false) {
        try {
            if (session.repositionId !== undefined && pointer.mouse) {
                pick(pointer.mouse);
                return;
            }
            if (isDimensionMode(session.mode) && dimensionReady(session)) {
                if (pointer.mouse) commitDimension(pointer.mouse, true);
                else annotations.openTolerance();
                return;
            }
            if (session.draftTarget) {
                saveDraft([]);
                return;
            }
            if (session.mode === 'Section' && session.points.length >= 3) {
                saveDraft(session.points);
                return;
            }
            const kind = clipboardKind(session.mode);
            if (kind) {
                const point = pointer.mouse ?? pointer.rawMouse;
                if (!point) {
                    tell(promptFor());
                    return;
                }
                pick(point);
                return;
            }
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
                store.change(() => {
                    const created = store.put(entity, getActiveLayer());
                    store.setSelection([created.id]);
                }, []);
                finish(template('{0} created', L(session.mode)));
                return;
            }
            if (!store.selectedEntities().length) tell(promptFor());
            else tell(L('Selection ready'));
        } catch (error) {
            tell(errorMessage(error), true);
        }
    }

    return {
        reposition,
        commitDimension,
        activate,
        beginClipboard,
        cancel,
        complete,
        finish,
        finishCreation,
        pick,
        promptFor,
        updateTool,
    };
}
