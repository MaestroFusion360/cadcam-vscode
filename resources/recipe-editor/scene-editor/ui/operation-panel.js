// @ts-check
/** @import { ApplyGroupTransform, BooleanPanel, FieldRenderer, FormPanel, SceneCommands, SceneModel, SceneState, SceneView } from '../types.js' */
/** @import { Label, Status } from '../../types.js' */
import { element } from '../../js/core/dom.js';
import { clone } from '../../js/core/math.js';
import { isArraySource } from '../document/scene-document.js';
import { primitivePlacement } from '../scene/primitive-planes.js';

const boxDimensions = ['Width', 'Length', 'Height'];
const lengthLabels = { height: 'Height', radius: 'Bottom radius', top_radius: 'Top radius' };
const operations = [
    ['pivot', 'Base point'],
    ['position', 'Position'],
    ['transform', 'Transform'],
    ['primitives', 'Primitives'],
    ['boolean', 'Boolean'],
    ['feature', 'Fillet / Chamfer'],
    ['circular_array', 'Circular array'],
    ['rectangular_array', 'Rectangular array'],
    ['section', 'Section'],
    ['hole', 'Holes'],
];
const operationTools = {
    transform: [
        ['rotate', 'Rotate'],
        ['mirror', 'Mirror'],
        ['scale', 'Scale'],
    ],
    feature: [
        ['fillet', 'Fillet'],
        ['chamfer', 'Chamfer'],
    ],
};
const groupTransforms = {
    position: ({ point }) => ({ translate: point?.map((coordinate) => coordinate ?? 0) }),
    rotate: ({ axis, angle }) => ({ rotate: [[axis, angle]] }),
    mirror: ({ axis }) => ({ mirror: axis }),
    scale: ({ factor }) => ({ scale: factor }),
};

/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {FieldRenderer} deps.fields
 * @param {SceneCommands} deps.commands
 * @param {BooleanPanel} deps.booleanPanel
 * @param {FormPanel} deps.formPanel
 * @param {ApplyGroupTransform} deps.applyGroupTransform
 * @param {ReturnType<typeof import("./canvas-picking.js").createCanvasPicking>} deps.canvasPicking
 * @param {SceneView} deps.view
 * @param {Status} deps.status
 */
export function createOperationPanel({
    state,
    L,
    model,
    fields,
    commands,
    booleanPanel,
    formPanel,
    applyGroupTransform,
    canvasPicking,
    view,
    status,
}) {
    let primitiveId = 'box';
    const dimensions = new Map();
    /** @type {import("../../types.js").Point3} */
    const offsets = [0, 0, 0];
    /** @type {import('../types.js').SceneAction} */
    let draft = { op: '' };
    let selectedBody = '';
    let worldPivot = false;

    function selectOperation(operation, tool = operationTools[operation]?.[0][0] ?? operation) {
        state.showProperties = false;
        if (!operation) {
            if (state.operation === 'measure') state.operation = 'primitives';
            state.showProperties = state.selected >= 0;
            view.renderAll();
            return;
        }
        if (operation === 'boolean') return booleanPanel.openBoolean();
        if (state.operation !== operation || draft.op !== tool) {
            draft = actionDraft(tool);
            worldPivot = false;
        }
        if (['circular_array', 'rectangular_array'].includes(tool)) {
            delete draft.source_action;
            delete draft.object;
            const source = state.actions[state.selected];
            if (state.sceneList === 'actions' && state.selection.size === 1 && isArraySource(source)) {
                draft.object = source.object;
                draft.source_action = state.selected;
                selectedBody = source.object;
            }
        }
        state.booleanEdit = null;
        state.operation = operation;
        state.tab = 'params';
        view.renderAll();
    }

    function actionDraft(op, object) {
        const definition = model.opDef(op);
        const action = Object.fromEntries(
            (definition?.fields ?? [])
                .filter((field) => field.default !== undefined)
                .map((field) => [field.key, clone(field.default)]),
        );
        return {
            ...action,
            op,
            ...(op === 'hole' && { offsets: [0, 0] }),
            ...(op === 'pivot' && { mode: 'center' }),
            ...(object && { object }),
        };
    }

    /** @param {string} body @param {import('../../types.js').Point3} point */
    function pickPivot(body, point) {
        state.sceneList = 'objects';
        model.setSelection(state.objects.findIndex((item) => model.bodyName(item) === body));
        selectedBody = model.itemTarget(state.selected);
        state.showProperties = false;
        state.booleanEdit = null;
        state.operation = 'pivot';
        state.tab = 'params';
        draft = { op: 'pivot', object: body, mode: 'custom', point };
        worldPivot = true;
        view.renderAll();
    }

    function initOperationPanel() {
        const select = element('operation-kind');
        select.replaceChildren(
            new Option(L('Select operation'), ''),
            ...operations.map(([key, label]) => new Option(L(label), key)),
        );
        select.addEventListener('change', () => selectOperation(select.value));
        for (const node of element('solid-tools').children) {
            const button = /** @type {HTMLButtonElement} */ (node);
            button.addEventListener('click', () => {
                const { primitive, operation } = button.dataset;
                if (primitive) {
                    primitiveId = primitive;
                    selectOperation('primitives');
                } else {
                    selectOperation(operation);
                    if (operation === 'hole') document.getElementById('hole-thread')?.focus();
                }
            });
        }
        for (const button of element('transform-tools').children) {
            const tool = 'dataset' in button && /** @type {HTMLElement} */ (button).dataset.bodyTransform;
            button.addEventListener('click', () =>
                selectOperation(tool === 'position' ? 'position' : 'transform', tool),
            );
        }
        element('measure').addEventListener('click', () => {
            if (state.operation === 'measure' && !state.showProperties && state.canvasPick) {
                element('run-operation').click();
            } else selectOperation('measure');
        });
        element('operation-picker').hidden = false;
    }

    function render() {
        if (state.inspecting) return;
        const measuring = state.operation === 'measure' && !state.showProperties;
        element('measure').classList.toggle('active', measuring);
        element('measure').setAttribute('aria-pressed', String(measuring));
        element('operation-kind').value = state.showProperties || measuring ? '' : state.operation;
        const operation = state.showProperties ? '' : state.operation;
        const activeTool = operation === 'position' || operation === 'transform' ? draft.op : '';
        for (const node of element('solid-tools').children) {
            const button = /** @type {HTMLButtonElement} */ (node);
            const active = button.dataset.primitive
                ? operation === 'primitives' && button.dataset.primitive === primitiveId
                : operation === button.dataset.operation;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        for (const button of element('transform-tools').children) {
            const active =
                ('dataset' in button && /** @type {HTMLElement} */ (button).dataset.bodyTransform) === activeTool;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        const form = element('operation-form');
        form.replaceChildren();
        if (
            state.showProperties ||
            (!['feature', 'hole', 'measure'].includes(state.operation) &&
                !(state.operation === 'primitives' && state.primitivePlane === 'face'))
        )
            canvasPicking.clear();
        if (state.showProperties) return;
        if (state.operation === 'primitives') renderPrimitive(form);
        else if (state.operation !== 'boolean') renderAction(form);
    }

    function renderAction(form) {
        const tools = operationTools[state.operation];
        if (tools) {
            const tool = fields.choiceInput(
                tools.map(([op, label]) => [op, L(label)]),
                draft.op,
                (op) => {
                    draft = actionDraft(op, draft.object);
                    worldPivot = false;
                    render();
                    view.updateButtons();
                    element('operation-tool').focus();
                },
            );
            tool.id = 'operation-tool';
            tool.setAttribute('aria-label', L(operations.find(([key]) => key === state.operation)[1]));
            form.append(tool);
        }
        const feature = ['feature', 'hole', 'measure'].includes(state.operation);
        const object = feature ? undefined : model.itemTarget(state.selected);
        if (selectedBody !== object) {
            selectedBody = object;
            delete draft.object;
            delete draft.select;
            delete draft.source_action;
            if (worldPivot) delete draft.point;
            worldPivot = false;
        }
        /** @type {import('../types.js').SceneAction} */
        const action = { ...(object && { object }), ...draft };
        for (const key of Object.keys(action)) {
            if (action[key] === undefined) delete action[key];
        }
        const toGroupTransform = groupTransforms[action.op];
        const group = Boolean(toGroupTransform && model.isBodyList() && state.selection.size > 1);
        /** @param {string} key @param {unknown} value */
        const change = (key, value) => {
            const moved = key === 'object' && action.object !== value;
            draft[key] = value;
            if (action.op === 'pivot' && key === 'mode' && value !== 'custom') worldPivot = false;
            if (moved && action.op === 'pivot') {
                worldPivot = false;
                delete draft.point;
                delete action.point;
            }
            if (value === undefined) delete action[key];
            else action[key] = value;
            if (moved && ['circular_array', 'rectangular_array'].includes(action.op)) {
                delete draft.source_action;
                render();
            }
            if (moved && action.op === 'pivot') render();
            if (action.op === 'chamfer' && key === 'size2') activateFeature();
        };
        function activateFeature() {
            if (action.op === 'hole') return showPicker('face', 'Pick a face on the model.');
            if (action.op === 'measure') return showPicker('measure', 'Pick one or two faces or edges.');
            if (action.op === 'chamfer' && action.size2 !== undefined)
                return showPicker('chamfer', 'Pick edges and a reference face on the same body.');
            showPicker('feature', 'Select faces or edges on the canvas.');
        }
        /** @param {Parameters<typeof canvasPicking.activateTopology>[0]} mode @param {string} message */
        function showPicker(mode, message) {
            canvasPicking.activateTopology(mode);
            hint.textContent = L(message);
        }
        const hint = document.createElement('span');
        if (action.op === 'measure') {
            const heading = document.createElement('h3');
            heading.textContent = L('Measurement');
            form.append(heading);
        } else formPanel.renderActionForm(form, action, change, { group, worldPivot });
        if (feature) {
            activateFeature();
            form.append(hint);
        }
        if (action.op === 'pivot' || (action.op === 'position' && !group)) {
            form.append(
                fields.editorButton('Pick on canvas', () => {
                    canvasPicking.activatePoint(
                        action.op === 'pivot' ? 'pivot' : 'position',
                        action.object,
                        (point) => {
                            if (action.op === 'pivot') return pickPivot(action.object, point);
                            change('point', point);
                            render();
                            view.updateButtons();
                        },
                    );
                }),
            );
        }
        if (draft.op === 'section') {
            form.append(
                fields.editorButton('Clear display section', () => {
                    commands.applyOperation({ op: 'clear_section', object: action.object });
                }),
            );
        }
        form.append(
            operationButton(
                action.op === 'pivot' ? 'Set base point' : action.op === 'measure' ? 'Measure' : 'Apply',
                () => {
                    if (group) applyGroupTransform(toGroupTransform(action));
                    else {
                        const tool = state.canvasPick;
                        commands.applyOperation(
                            action,
                            feature && tool && 'selection' in tool ? tool.selection() : undefined,
                            action.op === 'pivot' && action.mode === 'custom' && worldPivot,
                        );
                    }
                },
            ),
        );
    }

    function operationButton(label, action) {
        const button = fields.editorButton(label, action);
        button.id = 'run-operation';
        button.className = 'wide primary';
        if (label === 'Create') button.dataset.create = '';
        return button;
    }

    function numericRow(label, value, change, spec = {}) {
        const row = fields.renderField(
            { key: label, label, kind: 'number', ...spec, required: false, step: 1 },
            value,
            change,
        );
        const unit = document.createElement('span');
        unit.textContent = spec.kind === 'integer' ? '' : L('mm');
        row.classList.add('scene-length');
        row.append(unit);
        return row;
    }

    function group(title) {
        const section = document.createElement('section');
        const heading = document.createElement('h3');
        heading.textContent = L(title);
        section.append(heading);
        return section;
    }

    function renderPrimitive(form) {
        const primitive = model.primitiveDef(primitiveId) ?? state.primitives[0];
        if (!primitive) return;
        const choice = fields.choiceInput(
            state.primitives.map(({ id, label }) => [id, L(label)]),
            primitive.id,
            (value) => {
                primitiveId = value;
                render();
                element('primitive-kind').focus();
                view.updateButtons();
            },
        );
        choice.id = 'primitive-kind';
        choice.setAttribute('aria-label', L('Primitive'));
        const parameters = dimensions.get(primitive.id) ?? {};
        dimensions.set(primitive.id, parameters);
        const size = group('Dimensions');
        for (const field of primitive.fields) {
            if (field.key === 'size') {
                parameters.size ??= [0, 0, 0];
                boxDimensions.forEach((label, index) => {
                    size.append(
                        numericRow(
                            label,
                            parameters.size[index],
                            (value) => {
                                parameters.size[index] = value;
                            },
                            index === 2 ? {} : { min: 0 },
                        ),
                    );
                });
            } else {
                const label =
                    field.key === 'sides'
                        ? 'Sides'
                        : field.key === 'radius' && primitive.id !== 'cone'
                          ? 'Radius'
                          : (lengthLabels[field.key] ?? field.label);
                const spec = { ...field, label, min: field.min ?? field.exclusiveMin };
                size.append(
                    numericRow(
                        label,
                        parameters[field.key] ?? (Object.hasOwn(parameters, field.key) ? '' : 0),
                        (value) => {
                            parameters[field.key] = value;
                        },
                        spec,
                    ),
                );
            }
        }
        const position = group('Offsets');
        ['X', 'Y', 'Z'].forEach((axis, index) => {
            position.append(
                numericRow(axis, offsets[index], (value) => {
                    offsets[index] = value;
                }),
            );
        });
        const onFace = state.primitivePlane === 'face';
        if (onFace) canvasPicking.activateTopology('face');
        const planeRow = document.createElement('div');
        planeRow.className = 'scene-plane-row';
        const label = document.createElement('label');
        const show = document.createElement('input');
        show.type = 'checkbox';
        show.checked = state.showPrimitivePlanes;
        show.addEventListener('change', () => {
            state.showPrimitivePlanes = show.checked;
            if (onFace) {
                state.primitivePlane = '';
                render();
                view.sync3d();
                return;
            }
            plane.hidden = !show.checked;
            support.hidden = show.checked;
            view.sync3d();
        });
        label.append(show);
        const showText = document.createElement('span');
        showText.textContent = L('Show planes');
        label.append(showText);
        const support = document.createElement('span');
        support.textContent = onFace ? L('Pick a face on the model.') : state.primitivePlane || L('Base plane');
        support.hidden = show.checked;
        const plane = fields.choiceInput(
            [['', L('Base plane')], ...['XY', 'XZ', 'YZ'].map((name) => [name, name])],
            state.primitivePlane,
            (value) => {
                state.primitivePlane = value;
                support.textContent = value || L('Base plane');
                view.sync3d();
            },
        );
        plane.id = 'primitive-plane';
        plane.setAttribute('aria-label', L('Construction plane'));
        plane.hidden = !show.checked;
        const face = fields.editorButton('On face', () => {
            state.primitivePlane = onFace ? '' : 'face';
            state.showPrimitivePlanes = false;
            render();
            view.updateButtons();
            view.sync3d();
        });
        face.setAttribute('aria-pressed', String(onFace));
        planeRow.append(label, support, plane, face);
        form.append(
            choice,
            size,
            position,
            planeRow,
            operationButton('Create', () => createPrimitive(primitive, parameters)),
        );
    }

    function createPrimitive(primitive, parameters) {
        const values = {};
        for (const field of primitive.fields) {
            const value = parameters[field.key] ?? (Object.hasOwn(parameters, field.key) ? undefined : 0);
            if (field.key === 'size') {
                const [width, length, height] = value;
                if (!(width > 0 && length > 0 && Number.isFinite(height) && height !== 0))
                    return status(L('Enter valid primitive dimensions.'), 'error');
            } else if (
                !Number.isFinite(value) ||
                (field.key === 'height' && value === 0) ||
                (field.kind === 'integer' && !Number.isInteger(value)) ||
                value < (field.min ?? -Infinity) ||
                value > (field.max ?? Infinity) ||
                value <= (field.exclusiveMin ?? -Infinity)
            ) {
                return status(L('Enter valid primitive dimensions.'), 'error');
            }
            values[field.key] = clone(value);
        }
        if (
            (primitive.id === 'cone' && !values.radius && !values.top_radius) ||
            (primitive.id === 'torus' && values.minor_radius >= values.major_radius)
        )
            return status(L('Enter valid primitive dimensions.'), 'error');
        if (!offsets.every(Number.isFinite)) return status(L('Recipe dimensions must be finite.'), 'error');
        if (state.primitivePlane === 'face') {
            const tool = state.canvasPick;
            commands.applyOperation(
                {
                    op: 'create',
                    primitive: primitive.id,
                    name: commands.nextBodyName(),
                    parameters: values,
                    offsets: [...offsets],
                },
                tool && 'selection' in tool ? tool.selection() : undefined,
            );
            return;
        }
        const transform = primitivePlacement(state.primitivePlane, offsets);
        commands.addSceneItem({
            primitive: primitive.id,
            ...values,
            ...(Object.keys(transform).length && { transform }),
        });
    }

    return { initOperationPanel, render, pickPivot };
}
