import type {
    ApplyGroupTransform,
    BooleanPanel,
    FieldRenderer,
    FormPanel,
    SceneAction,
    SceneCommands,
    SceneModel,
    SceneState,
    SceneView,
    SolidTransform,
} from '../types.js';
import type { Label, Point3, Status } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { clone } from '../../shared/core/math.js';
import { isArraySource } from '../document/scene-document.js';
import { primitivePlacement } from '../scene/primitive-planes.js';

type PrimitiveParameters = Record<string, unknown> & { size?: unknown[] };

const boxDimensions = ['Width', 'Length', 'Height'];
const lengthLabels = { height: 'Height', radius: 'Bottom radius', top_radius: 'Top radius' };
/** @type {readonly (readonly [string, string])[]} */
const operations: readonly (readonly [string, string])[] = [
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
/** @type {Record<'transform' | 'feature', readonly (readonly [string, string])[]>} */
const operationTools: Record<'transform' | 'feature', readonly (readonly [string, string])[]> = {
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

/**
 * @param {unknown} value
 * @returns {number}
 */
function coordinateOrZero(value: unknown): number {
    if (value === null || value === undefined) return 0;
    return typeof value === 'number' ? value : Number(value);
}

/**
 * @param {unknown} value
 * @returns {value is unknown[]}
 */
function isUnknownArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

/** @param {SceneAction} action @returns {SolidTransform} */
function positionTransform(action: SceneAction): SolidTransform {
    const { point } = action;
    if (!isUnknownArray(point)) return { translate: undefined };
    const [x, y, z] = point;
    /** @type {Point3} */
    const translate: Point3 = [coordinateOrZero(x), coordinateOrZero(y), coordinateOrZero(z)];
    return { translate };
}

/** @param {SceneAction} action @returns {SolidTransform} */
function rotateTransform(action: SceneAction): SolidTransform {
    const { axis, angle } = action;
    /** @type {[string, number]} */
    const rotation: [string, number] = [typeof axis === 'string' ? axis : '', typeof angle === 'number' ? angle : NaN];
    return { rotate: [rotation] };
}

/** @param {SceneAction} action @returns {SolidTransform} */
function mirrorTransform(action: SceneAction): SolidTransform {
    const { axis } = action;
    return { mirror: typeof axis === 'string' ? axis : undefined };
}

/** @param {SceneAction} action @returns {SolidTransform} */
function scaleTransform(action: SceneAction): SolidTransform {
    const { factor } = action;
    return { scale: typeof factor === 'number' ? factor : NaN };
}

const groupTransforms = {
    position: positionTransform,
    rotate: rotateTransform,
    mirror: mirrorTransform,
    scale: scaleTransform,
};

/**
 * @param {string} op
 * @returns {op is keyof typeof operationTools}
 */
function isOperationTool(op: string): op is keyof typeof operationTools {
    return Object.hasOwn(operationTools, op);
}

/**
 * @param {string} op
 * @returns {op is keyof typeof groupTransforms}
 */
function isGroupTransformKey(op: string): op is keyof typeof groupTransforms {
    return Object.hasOwn(groupTransforms, op);
}

/**
 * @param {string} key
 * @returns {key is keyof typeof lengthLabels}
 */
function isLengthLabelKey(key: string): key is keyof typeof lengthLabels {
    return Object.hasOwn(lengthLabels, key);
}

/**
 * @param {readonly unknown[]} values
 * @returns {values is Point3}
 */
function isFinitePoint3(values: readonly unknown[]): values is Point3 {
    return values.length === 3 && values.every((value) => typeof value === 'number' && Number.isFinite(value));
}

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
}: {
    state: SceneState;
    L: Label;
    model: SceneModel;
    fields: FieldRenderer;
    commands: SceneCommands;
    booleanPanel: BooleanPanel;
    formPanel: FormPanel;
    applyGroupTransform: ApplyGroupTransform;
    canvasPicking: ReturnType<typeof import('./canvas-picking.js').createCanvasPicking>;
    view: SceneView;
    status: Status;
}) {
    let primitiveId = 'box';
    /** @type {Map<string, PrimitiveParameters>} */
    const dimensions: Map<string, PrimitiveParameters> = new Map();
    /** @type {unknown[]} */
    const offsets: unknown[] = [0, 0, 0];
    /** @type {import('../types.js').SceneAction} */
    let draft: import('../types.js').SceneAction = { op: '' };
    /** @type {string | undefined} */
    let selectedBody: string | undefined = '';
    let worldPivot = false;

    /**
     * @param {string | undefined} operation
     * @param {string} [tool]
     */
    function selectOperation(operation: string | undefined, tool?: string) {
        state.showProperties = false;
        if (!operation) {
            if (state.operation === 'measure') state.operation = 'primitives';
            state.showProperties = state.selected >= 0;
            view.renderAll();
            return;
        }
        const selectedTool = tool ?? (isOperationTool(operation) ? operationTools[operation][0][0] : operation);
        if (operation === 'boolean') return booleanPanel.openBoolean();
        if (state.operation !== operation || draft.op !== selectedTool) {
            draft = actionDraft(selectedTool);
            worldPivot = false;
        }
        if (['circular_array', 'rectangular_array'].includes(selectedTool)) {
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

    /**
     * @param {string} op
     * @param {string | undefined} [object]
     * @returns {SceneAction}
     */
    function actionDraft(op: string, object?: string | undefined): SceneAction {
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

    /** @param {string | undefined} body @param {import('../../types.js').Point3} point */
    function pickPivot(body: string | undefined, point: import('../../types.js').Point3) {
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
            const button = node as HTMLButtonElement;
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
            const tool = button instanceof HTMLElement ? button.dataset.bodyTransform : undefined;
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
            const button = node as HTMLButtonElement;
            const active = button.dataset.primitive
                ? operation === 'primitives' && button.dataset.primitive === primitiveId
                : operation === button.dataset.operation;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
        for (const button of element('transform-tools').children) {
            const active = ('dataset' in button && (button as HTMLElement).dataset.bodyTransform) === activeTool;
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

    /**
     * @param {HTMLElement} form
     */
    function renderAction(form: HTMLElement) {
        const tools = isOperationTool(state.operation) ? operationTools[state.operation] : undefined;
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
            const operationLabel = operations.find(([key]) => key === state.operation)?.[1] ?? state.operation;
            tool.setAttribute('aria-label', L(operationLabel));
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
        const action: import('../types.js').SceneAction = { ...(object && { object }), ...draft };
        for (const key of Object.keys(action)) {
            if (action[key] === undefined) delete action[key];
        }
        const toGroupTransform = isGroupTransformKey(action.op) ? groupTransforms[action.op] : undefined;
        const group = Boolean(toGroupTransform && model.isBodyList() && state.selection.size > 1);
        /** @param {string} key @param {unknown} value */
        const change = (key: string, value: unknown) => {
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
            if (action.op === 'measure')
                return showPicker('measure', 'Pick one or two faces or edges.', (selection) => {
                    // Measuring should not require a second click on the Measure button.
                    commands.applyOperation(action, selection);
                });
            if (action.op === 'chamfer' && action.size2 !== undefined)
                return showPicker('chamfer', 'Pick edges and a reference face on the same body.');
            showPicker('feature', 'Select faces or edges on the canvas.');
        }
        /**
         * @param {Parameters<typeof canvasPicking.activateTopology>[0]} mode
         * @param {string} message
         * @param {Parameters<typeof canvasPicking.activateTopology>[1]} [onPick]
         */
        function showPicker(
            mode: Parameters<typeof canvasPicking.activateTopology>[0],
            message: string,
            onPick?: Parameters<typeof canvasPicking.activateTopology>[1],
        ) {
            canvasPicking.activateTopology(mode, onPick);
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
                        action.object ?? '',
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
                    if (group) {
                        if (toGroupTransform) applyGroupTransform(toGroupTransform(action));
                    } else {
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

    /**
     * @param {string} label
     * @param {() => void} action
     * @returns {HTMLButtonElement}
     */
    function operationButton(label: string, action: () => void): HTMLButtonElement {
        const button = fields.editorButton(label, action);
        button.id = 'run-operation';
        button.className = 'wide primary';
        if (label === 'Create') button.dataset.create = '';
        return button;
    }

    /**
     * @param {string} label
     * @param {unknown} value
     * @param {(value: unknown) => void} change
     * @param {Partial<import('../../../../src/catalog/opCatalogTypes.js').FieldDef>} [spec]
     * @returns {HTMLDivElement}
     */
    function numericRow(
        label: string,
        value: unknown,
        change: (value: unknown) => void,
        spec: Partial<import('../../../../src/catalog/opCatalogTypes.js').FieldDef> = {},
    ): HTMLDivElement {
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

    /**
     * @param {string} title
     */
    function group(title: string) {
        const section = document.createElement('section');
        const heading = document.createElement('h3');
        heading.textContent = L(title);
        section.append(heading);
        return section;
    }

    /**
     * @param {HTMLElement} form
     */
    function renderPrimitive(form: HTMLElement) {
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
                const sizeValues = (parameters.size ??= [0, 0, 0]);
                boxDimensions.forEach((label, index) => {
                    size.append(
                        numericRow(
                            label,
                            sizeValues[index],
                            (value) => {
                                sizeValues[index] = value;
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
                          : isLengthLabelKey(field.key)
                            ? lengthLabels[field.key]
                            : field.label;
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

    /**
     * @param {import('../../../../src/catalog/opCatalogTypes.js').ScenePrimitiveDef} primitive
     * @param {PrimitiveParameters} parameters
     */
    function createPrimitive(
        primitive: import('../../../../src/catalog/opCatalogTypes.js').ScenePrimitiveDef,
        parameters: PrimitiveParameters,
    ) {
        /** @type {Record<string, unknown>} */
        const values: Record<string, unknown> = {};
        for (const field of primitive.fields) {
            const value = parameters[field.key] ?? (Object.hasOwn(parameters, field.key) ? undefined : 0);
            if (field.key === 'size') {
                if (!isUnknownArray(value)) return status(L('Enter valid primitive dimensions.'), 'error');
                const [width, length, height] = value;
                if (
                    typeof width !== 'number' ||
                    typeof length !== 'number' ||
                    typeof height !== 'number' ||
                    !(width > 0 && length > 0 && Number.isFinite(height) && height !== 0)
                )
                    return status(L('Enter valid primitive dimensions.'), 'error');
            } else if (
                typeof value !== 'number' ||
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
            (primitive.id === 'torus' &&
                typeof values.minor_radius === 'number' &&
                typeof values.major_radius === 'number' &&
                values.minor_radius >= values.major_radius)
        )
            return status(L('Enter valid primitive dimensions.'), 'error');
        if (!isFinitePoint3(offsets)) return status(L('Recipe dimensions must be finite.'), 'error');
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
