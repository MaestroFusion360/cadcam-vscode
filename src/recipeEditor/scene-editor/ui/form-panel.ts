import { renderHolePanel } from './hole-panel.js';
import type {
    FieldRenderer,
    SceneAction,
    SceneBody,
    SceneDocument,
    SceneHistory,
    SceneModel,
    SceneState,
} from '../types.js';
import type { Label, Status } from '../../types.js';
import type { SceneBridge } from '../../shared/core/messages.js';
import { element } from '../../shared/core/dom.js';
import { isArraySource, renameBody, setActionField, setObjectField } from '../document/scene-document.js';
import { booleanLabels } from '../document/scene-model.js';

/**
 * @param {SceneBody | SceneAction} item
 * @returns {item is SceneAction}
 */
function isSceneAction(item: SceneBody | SceneAction): item is SceneAction {
    return 'op' in item && typeof item.op === 'string';
}

/**
 * @param {string} value
 * @returns {value is keyof typeof booleanLabels}
 */
function isBooleanOperation(value: string): value is keyof typeof booleanLabels {
    return Object.hasOwn(booleanLabels, value);
}

// Renders existing recipe properties and the transforms for selected bodies.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {FieldRenderer} deps.fields
 * @param {typeof import("./tabs.js").setTab} deps.setTab
 * @param {SceneHistory} deps.history
 * @param {(prefix: string) => string} deps.nextId
 * @param {SceneBridge["post"]} deps.post
 * @param {Status} deps.status
 * @param {(state: SceneState) => SceneDocument} deps.documentValue
 * @param {(state: SceneState) => string} deps.documentSnapshot
 */
export function createFormPanel({
    state,
    L,
    model,
    fields,
    setTab,
    history,
    nextId,
    post,
    status,
    documentValue,
    documentSnapshot,
}: {
    state: SceneState;
    L: Label;
    model: SceneModel;
    fields: FieldRenderer;
    setTab: typeof import('./tabs.js').setTab;
    history: SceneHistory;
    nextId: (prefix: string) => string;
    post: SceneBridge['post'];
    status: Status;
    documentValue: (state: SceneState) => SceneDocument;
    documentSnapshot: (state: SceneState) => string;
}) {
    const { choiceInput, editorButton, fieldRow, hint, renderField } = fields;

    function renderForm() {
        setTab(state, state.tab);
        const form = element('form');
        form.replaceChildren();
        if (!state.inspecting && !state.showProperties) return;
        const item = model.isBodyList() ? state.objects[state.selected] : state.actions[state.selected];
        if (!item) return;
        if (state.inspecting) renderInspectionForm(form, item);
        else if (model.isBodyList()) {
            if (state.selection.size === 1) renderSceneForm(form, item);
        } else if (isSceneAction(item)) {
            const step = state.actions[state.selected];
            renderActionForm(
                form,
                step,
                (key, value) => {
                    if (key === 'name' && ['copy', 'create'].includes(step.op)) {
                        let accepted = false;
                        history.commit(() => {
                            accepted = renameBody(state, step, value);
                        }, state.selected);
                        if (!accepted) status(L('Enter a unique nonempty body name.'), 'error');
                        return;
                    }
                    setActionField(state, key, value, history.edit);
                    if (key === 'object' && ['circular_array', 'rectangular_array'].includes(step.op)) {
                        setActionField(state, 'source_action', undefined, history.edit);
                        renderForm();
                    }
                    if (key === 'primitive') renderForm();
                },
                { stepIndex: state.selected },
            );
        }
    }

    /**
     * @param {HTMLElement} form
     * @param {import("../types.js").SceneAction} action
     * @param {(key: string, value: unknown) => void} change
     * @param {{ stepIndex?: number, group?: boolean, worldPivot?: boolean }} options
     */
    function renderActionForm(
        form: HTMLElement,
        action: import('../types.js').SceneAction,
        change: (key: string, value: unknown) => void,
        {
            stepIndex,
            group = false,
            worldPivot = false,
        }: { stepIndex?: number; group?: boolean; worldPivot?: boolean } = {},
    ) {
        const definition = model.opDef(action.op);
        if (!definition) return;
        const section = document.createElement('div');
        section.className = 'scene-fields';
        const heading = document.createElement('h3');
        heading.textContent = L(group ? 'Transform' : definition.label);
        if (stepIndex !== undefined) section.append(heading);
        const feature = action.op === 'fillet' || action.op === 'chamfer';
        if (action.op === 'hole') {
            if (stepIndex !== undefined) {
                for (const field of definition.fields) {
                    if (field.key === 'object' || field.key === 'face')
                        section.append(renderField(field, action[field.key], (value) => change(field.key, value)));
                }
            }
            renderHolePanel(section, action, change, definition, fields, L);
            form.append(section);
            return;
        }
        for (const field of definition.fields) {
            if (field.key === 'source_action') {
                const row = fieldRow(L('Array source'));
                const entries = [['', L('Entire body')]];
                state.actions.slice(0, stepIndex).forEach((source, index) => {
                    if (isArraySource(source) && source.object === action.object)
                        entries.push([String(index), `${index + 1}. ${L(model.opDef(source.op)?.label ?? source.op)}`]);
                });
                const select = choiceInput(
                    entries,
                    action.source_action === undefined ? '' : String(action.source_action),
                    (value) => change('source_action', value === '' ? undefined : Number(value)),
                );
                select.id = nextId('array-source');
                row.label.htmlFor = select.id;
                row.row.append(row.label, select);
                section.append(row.row);
                continue;
            }
            if (stepIndex === undefined && field.key === 'reference_face') continue;
            if (group && field.key === 'object') continue;
            if (feature && (field.key === 'object' || field.key === 'select')) continue;
            if (action.op === 'pivot' && (field.key === 'mode' || field.key === 'point')) continue;
            /** @type {import("../../../../src/catalog/opCatalogTypes.js").FieldDef & { primitive?: string }} */
            let spec: import('../../../../src/catalog/opCatalogTypes.js').FieldDef & { primitive?: string } = field;
            if (field.kind === 'primitiveParameters') spec = { ...field, primitive: action.primitive };
            else if (group && field.key === 'point') spec = { ...field, label: 'Translation (X, Y, Z)' };
            else if (action.op === 'position' && field.key === 'point')
                spec = { ...field, label: 'World position (X, Y, Z)' };
            if (stepIndex !== undefined && field.key === 'name' && ['copy', 'create'].includes(action.op)) {
                const row = fieldRow(L('Name'), Boolean(field.required));
                const input = document.createElement('input');
                input.type = 'text';
                input.id = nextId('action-name');
                row.label.htmlFor = input.id;
                input.value = action.name ?? '';
                input.addEventListener('change', () => change(field.key, input.value));
                row.row.append(row.label, input);
                section.append(row.row);
            } else section.append(renderField(spec, action[field.key], (value) => change(field.key, value)));
        }
        if (action.op === 'pivot') renderPivotFields(section, action, change, worldPivot);
        if (
            !feature &&
            definition.fields.some((field) => ['select', 'face', 'reference_face', 'indices'].includes(field.key))
        ) {
            const row = fieldRow(L('Inspect input topology'));
            const kind = choiceInput(
                ['face', 'edge', 'vertex'].map((value) => [value, L(value)]),
                action.select?.kind ?? (['fillet', 'chamfer'].includes(action.op) ? 'edge' : 'face'),
                () => {},
            );
            const body = fields.bodyInput(action.object ?? '', () => {}, stepIndex);
            body.setAttribute('aria-label', L('Body'));
            row.row.append(
                row.label,
                body,
                kind,
                editorButton('Inspect', () => {
                    const object = body.value;
                    if (!object.trim()) {
                        status(L('Choose a body to inspect.'), 'error');
                        return;
                    }
                    const id = ++state.requestId;
                    const current = documentValue(state);
                    state.topologyRequest = {
                        id,
                        snapshot: documentSnapshot(state),
                        base: state.recipeBase,
                        index: state.selected,
                        list: state.sceneList,
                        operation: state.operation,
                    };
                    status(L('Reading topology from MiniCAD…'));
                    post({
                        type: 'topology',
                        id,
                        base: state.recipeBase,
                        object,
                        kind: kind.value,
                        document:
                            stepIndex === undefined
                                ? current
                                : { ...current, actions: state.actions.slice(0, stepIndex) },
                    });
                }),
            );
            section.append(row.row);
        }
        form.append(section);
        const help = definition.description !== definition.label && hint(L(definition.description));
        if (help) form.append(help);
    }

    /**
     * @param {HTMLElement} section
     * @param {import('../types.js').SceneAction} action
     * @param {(key: string, value: unknown) => void} change
     * @param {boolean} worldPivot
     */
    function renderPivotFields(
        section: HTMLElement,
        action: import('../types.js').SceneAction,
        change: (key: string, value: unknown) => void,
        worldPivot: boolean,
    ) {
        const row = fieldRow(L('Pivot mode'), true);
        const point = document.createElement('div');
        const mode = choiceInput(
            [
                ['center', L('Center')],
                ['min', L('Minimum corner')],
                ['origin', L('Origin')],
                ['custom', L('Custom coordinates')],
            ],
            action.mode ?? 'center',
            (value) => {
                change('mode', value);
                if (value !== 'custom') {
                    worldPivot = false;
                    change('point', undefined);
                }
                drawPoint();
            },
        );
        mode.id = nextId('pivot-mode');
        row.label.htmlFor = mode.id;
        row.row.append(row.label, mode);
        section.append(row.row, point);
        function drawPoint() {
            point.hidden = mode.value !== 'custom';
            point.replaceChildren();
            if (!point.hidden)
                point.append(
                    renderField(
                        {
                            key: 'point',
                            label: worldPivot ? 'World position (X, Y, Z)' : 'Local base point (X, Y, Z)',
                            kind: 'vector',
                            required: true,
                        },
                        action.point,
                        (value) => change('point', value),
                    ),
                );
        }
        drawPoint();
    }

    /**
     * @param {HTMLElement} form
     * @param {SceneBody} object
     */
    function renderSceneForm(form: HTMLElement, object: SceneBody) {
        const kind = object.primitive !== undefined ? 'primitive' : object.source !== undefined ? 'source' : 'boolean';
        const section = document.createElement('div');
        section.className = 'scene-fields';
        const heading = document.createElement('h3');
        heading.textContent = L('Body');
        section.append(heading);
        const nameRow = fieldRow(`${L('Name')}`, true);
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.id = nextId('body-name');
        nameRow.label.htmlFor = nameInput.id;
        nameInput.value = object.name ?? '';
        nameInput.addEventListener('change', () => {
            let accepted = false;
            history.commit(() => {
                accepted = renameBody(state, object, nameInput.value);
            }, state.selected);
            if (!accepted) status(L('Enter a unique nonempty body name.'), 'error');
        });
        nameRow.row.append(nameRow.label, nameInput);
        section.append(nameRow.row);
        const visibility = fieldRow(L('Visible'));
        visibility.row.append(
            visibility.label,
            choiceInput(
                [
                    ['', L('Add visibility action')],
                    ['true', L('Yes')],
                    ['false', L('No')],
                ],
                '',
                (value) => {
                    const objectName = object.name;
                    if (value === '' || !objectName?.trim()) return;
                    history.commit(
                        () => state.actions.push({ op: 'visible', object: objectName.trim(), value: value === 'true' }),
                        state.selected,
                    );
                },
            ),
        );
        section.append(visibility.row);
        if (kind === 'primitive') {
            const primitive = object.primitive ? model.primitiveDef(object.primitive) : undefined;
            const select = document.createElement('select');
            for (const item of state.primitives) {
                const option = document.createElement('option');
                option.value = item.id;
                option.textContent = L(item.label, item.label);
                select.append(option);
            }
            select.value = object.primitive ?? '';
            const primitiveRow = fieldRow(L('Primitive'));
            select.id = nextId('primitive');
            primitiveRow.label.htmlFor = select.id;
            select.addEventListener('change', () => {
                setObjectField(state, 'primitive', select.value, history.edit);
                renderForm();
            });
            primitiveRow.row.append(primitiveRow.label, select);
            section.append(primitiveRow.row);
            for (const field of primitive?.fields ?? []) {
                section.append(
                    renderField(field, object[field.key], (value) =>
                        setObjectField(state, field.key, value, history.edit),
                    ),
                );
            }
        } else if (kind === 'source') {
            const row = fieldRow(L('STEP or STL source'), true);
            const input = document.createElement('input');
            input.type = 'text';
            input.id = nextId('body-source');
            row.label.htmlFor = input.id;
            input.value = object.source ?? '';
            input.addEventListener('input', () => setObjectField(state, 'source', input.value, history.edit));
            input.addEventListener('change', renderForm);
            row.row.append(row.label, input);
            section.append(row.row);
            section.append(
                renderField(
                    { key: 'assembly', label: 'Preserve STEP assembly', kind: 'boolean' },
                    object.assembly,
                    (value) => setObjectField(state, 'assembly', value, history.edit),
                ),
            );
        } else {
            const index = state.objects.indexOf(object);
            const earlier = (index < 0 ? state.objects : state.objects.slice(0, index))
                .map((item) => item?.name)
                .filter((name) => typeof name === 'string' && name.trim());
            for (const [key, labelKey, values] of [
                ['boolean', 'Boolean operation', ['union', 'cut', 'intersection']],
                ['base', 'Base body', earlier],
                ['tool', 'Tool body', earlier],
            ] as ['boolean' | 'base' | 'tool', string, string[]][]) {
                const row = fieldRow(L(labelKey));
                const select = document.createElement('select');
                for (const value of values) {
                    const option = document.createElement('option');
                    option.value = value;
                    option.textContent =
                        key === 'boolean' ? L(isBooleanOperation(value) ? booleanLabels[value] : value) : value;
                    select.append(option);
                }
                const currentValue = object[key] ?? '';
                select.value = currentValue;
                if (currentValue && select.value !== currentValue) {
                    const option = document.createElement('option');
                    option.value = currentValue;
                    option.textContent = currentValue;
                    select.append(option);
                    select.value = currentValue;
                }
                select.addEventListener('change', () => setObjectField(state, key, select.value, history.edit));
                select.id = nextId(key);
                row.label.htmlFor = select.id;
                row.row.append(row.label, select);
                section.append(row.row);
            }
        }
        if (state.transform && object.transform !== undefined) {
            section.append(
                renderField(state.transform, object.transform, (value) =>
                    setObjectField(state, 'transform', value, history.edit),
                ),
            );
        }
        form.append(section);
    }

    /**
     * @param {HTMLElement} form
     * @param {SceneBody} body
     */
    function renderInspectionForm(form: HTMLElement, body: SceneBody) {
        const section = document.createElement('div');
        section.className = 'scene-fields';
        const stats = document.createElement('dl');
        stats.className = 'body-stats';
        /** @param {unknown} value @returns {string} */
        const format = (value: unknown): string =>
            typeof value === 'number' && Number.isFinite(value)
                ? value.toLocaleString(document.documentElement.lang, { maximumFractionDigits: 3 })
                : '';
        const bounds = Array.isArray(body.bounds)
            ? body.bounds.map((span) => (Array.isArray(span) ? span.map(format).join(' → ') : format(span))).join(' / ')
            : '';
        for (const [name, value] of [
            ['Type', model.sceneSummary(body)],
            ['Triangles', format(body.triangles)],
            ['Surface area', format(body.area ?? body.surface_area)],
            ['Volume', format(body.volume)],
            ['Bounds', bounds],
            ['Visible', L(body.visible === false ? 'No' : 'Yes')],
        ]) {
            if (value === '') continue;
            const term = document.createElement('dt');
            const detail = document.createElement('dd');
            term.textContent = L(name);
            detail.textContent = value;
            stats.append(term, detail);
        }
        section.append(stats);
        form.append(section);
    }

    return { renderActionForm, renderForm };
}
