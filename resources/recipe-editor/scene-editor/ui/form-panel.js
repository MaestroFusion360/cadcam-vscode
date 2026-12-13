import { element } from '../../js/core/dom.js';
import { setActionField, setObjectField } from '../document/scene-document.js';
import { booleanLabels } from '../document/scene-model.js';

// Renders existing recipe properties and the transforms for selected bodies.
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
}) {
    const { choiceInput, editorButton, fieldRow, hint, renderField } = fields;

    function renderForm() {
        setTab(state, state.tab);
        const form = element('form');
        form.replaceChildren();
        const item = model.currentList()[state.selected];
        if (!item) return;
        if (state.inspecting) renderInspectionForm(form, item);
        else if (model.isBodyList()) {
            if (state.selection.size === 1) renderSceneForm(form, item);
        } else {
            renderActionForm(
                form,
                item,
                (key, value) => {
                    setActionField(state, key, value, history.edit);
                    if (key === 'primitive') renderForm();
                },
                { stepIndex: state.selected },
            );
        }
    }

    function renderActionForm(form, action, change, { stepIndex, group = false } = {}) {
        const definition = model.opDef(action.op);
        if (!definition) return;
        const section = document.createElement('div');
        section.className = 'form-section';
        const heading = document.createElement('h3');
        heading.textContent = L(group ? 'Transform' : definition.label);
        section.append(heading);
        for (const field of definition.fields) {
            if (group && field.key === 'object') continue;
            let spec = field;
            if (field.kind === 'primitiveParameters') spec = { ...field, primitive: action.primitive };
            else if (group && field.key === 'point') spec = { ...field, label: L('Translation (X, Y, Z)') };
            section.append(renderField(spec, action[field.key], (value) => change(field.key, value)));
        }
        if (definition.fields.some((field) => ['select', 'face', 'reference_face', 'indices'].includes(field.key))) {
            const row = fieldRow(L('Inspect input topology'));
            const kind = choiceInput(
                ['face', 'edge', 'vertex'].map((value) => [value, L(value)]),
                action.select?.kind ?? (['fillet', 'chamfer'].includes(action.op) ? 'edge' : 'face'),
                () => {},
            );
            const body = document.createElement('input');
            body.setAttribute('list', 'scene-names');
            body.setAttribute('aria-label', L('Body'));
            body.placeholder = L('Body');
            body.value = action.object ?? '';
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

    function renderSceneForm(form, object) {
        const kind = object.primitive !== undefined ? 'primitive' : object.source !== undefined ? 'source' : 'boolean';
        const section = document.createElement('div');
        section.className = 'form-section';
        const heading = document.createElement('h3');
        heading.textContent = L('Body');
        section.append(heading);
        const nameRow = fieldRow(`${L('Name')}`, true);
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.id = nextId('body-name');
        nameRow.label.htmlFor = nameInput.id;
        nameInput.value = object.name ?? '';
        nameInput.addEventListener('input', () => setObjectField(state, 'name', nameInput.value, history.edit));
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
                    if (value === '' || !object.name?.trim()) return;
                    history.commit(
                        () =>
                            state.actions.push({ op: 'visible', object: object.name.trim(), value: value === 'true' }),
                        state.selected,
                    );
                },
            ),
        );
        section.append(visibility.row);
        if (kind === 'primitive') {
            const primitive = model.primitiveDef(object.primitive);
            const select = document.createElement('select');
            for (const item of state.primitives) {
                const option = document.createElement('option');
                option.value = item.id;
                option.textContent = L(item.label, item.label);
                select.append(option);
            }
            select.value = object.primitive;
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
            ]) {
                const row = fieldRow(L(labelKey));
                const select = document.createElement('select');
                for (const value of values) {
                    const option = document.createElement('option');
                    option.value = value;
                    option.textContent = key === 'boolean' ? L(booleanLabels[value] ?? value) : value;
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

    function renderInspectionForm(form, body) {
        const section = document.createElement('div');
        section.className = 'form-section';
        const stats = document.createElement('dl');
        stats.className = 'body-stats';
        const format = (value) =>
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
