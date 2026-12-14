// @ts-check
/** @import { SceneModel, SceneState } from '../types.js' */
/** @import { Label } from '../../types.js' */
import { clone } from '../../js/core/math.js';

// Renders the recursive field schema shared by scene bodies, operations,
// topology selectors and operation parameter maps.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {(prefix: string) => string} deps.nextId
 * @param {typeof import("../../js/core/math.js").optionalNumber} deps.num
 * @param {SceneModel} deps.model
 */
export function createFieldRenderer({ state, L, nextId, num, model }) {
    function fieldRow(labelText, required) {
        const row = document.createElement('div');
        row.className = 'field-row';
        const label = document.createElement('label');
        label.textContent = labelText + (required ? ' *' : '');
        return { row, label };
    }

    function hint(text) {
        if (!text) return undefined;
        const node = document.createElement('p');
        node.className = 'hint';
        node.textContent = text;
        return node;
    }

    function editorButton(label, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = L(label);
        button.addEventListener('click', action);
        return button;
    }

    function choiceInput(entries, current, change) {
        const select = document.createElement('select');
        const options =
            entries.some(([value]) => value === current) || current === '' ? entries : [...entries, [current, current]];
        for (const [value, label] of options) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            select.append(option);
        }
        select.value = current;
        select.addEventListener('change', () => change(select.value));
        return select;
    }

    /**
     * @param {string} current
     * @param {(name: string) => void} change
     * @param {number} [stepIndex]
     */
    function bodyInput(current, change, stepIndex) {
        return choiceInput(
            [['', L('Choose a body')], ...model.referenceNames(stepIndex).map((name) => [name, name])],
            current,
            change,
        );
    }

    function fieldDefault(field) {
        if (field.default !== undefined) return clone(field.default);
        if (field.nullable) return null;
        if (field.kind === 'tuple') return field.fields.map(fieldDefault);
        if (field.kind === 'group')
            return Object.fromEntries(
                field.fields
                    .filter((member) => member.default !== undefined || member.required)
                    .map((member) => [member.key, fieldDefault(member)]),
            );
        if (field.kind === 'array') return [];
        if (field.kind === 'integer' || field.kind === 'number') return field.min ?? null;
        if (field.kind === 'choice') return field.required ? field.choices[0]?.value : undefined;
        return undefined;
    }

    function renderGroup(field, value, change) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = value;
        const draw = () => {
            box.replaceChildren();
            if (current === undefined || current === null) {
                box.append(
                    editorButton('Set value', () => {
                        current = fieldDefault({
                            ...field,
                            kind: 'group',
                            nullable: false,
                            fields: field.fields ?? [],
                        });
                        change(current);
                        draw();
                    }),
                );
                return;
            }
            for (const member of field.fields ?? []) {
                box.append(
                    renderField(member, current[member.key], (next) => {
                        current = { ...current, [member.key]: next };
                        if (next === undefined) delete current[member.key];
                        change(current);
                    }),
                );
            }
            if (!field.required)
                box.append(
                    editorButton('Unset', () => {
                        current = undefined;
                        change(undefined);
                        draw();
                    }),
                );
        };
        draw();
        return box;
    }

    function renderArray(value, change, renderItem, initial, options = {}) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let values = Array.isArray(value) ? [...value] : undefined;
        const update = (index, item) => {
            values = values.map((value, position) => (position === index ? item : value));
            change(values);
        };
        const draw = () => {
            box.replaceChildren();
            (values ?? []).forEach((item, index) => {
                const entry = document.createElement('div');
                entry.className = 'array-entry';
                entry.append(renderItem(item, (next) => update(index, next)));
                const actions = document.createElement('div');
                actions.className = 'inline-actions';
                if (options.ordered || options.key === 'rotate') {
                    for (const [delta, label] of /** @type {[number, string][]} */ ([
                        [-1, 'Up'],
                        [1, 'Down'],
                    ])) {
                        const target = index + delta;
                        const button = editorButton(label, () => {
                            const next = [...values];
                            [next[index], next[target]] = [next[target], next[index]];
                            values = next;
                            change(values);
                            draw();
                        });
                        button.disabled = target < 0 || target >= values.length;
                        actions.append(button);
                    }
                }
                actions.append(
                    editorButton('Delete', () => {
                        values = values.filter((_, position) => position !== index);
                        change(values);
                        draw();
                    }),
                );
                entry.append(actions);
                box.append(entry);
            });
            box.append(
                editorButton('Add', () => {
                    values = [...(values ?? []), initial()];
                    change(values);
                    draw();
                }),
            );
            if (values !== undefined && !options.required)
                box.append(
                    editorButton('Unset', () => {
                        values = undefined;
                        change(undefined);
                        draw();
                    }),
                );
            if (values === undefined && options.empty)
                box.append(
                    editorButton('Set empty list', () => {
                        values = [];
                        change(values);
                        draw();
                    }),
                );
        };
        draw();
        return box;
    }

    function renderSelector(value, change, depth) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = value;
        const kinds = Object.keys(state.topologySelectors);
        const draw = () => {
            box.replaceChildren(
                choiceInput([['', L('Unset')], ...kinds.map((kind) => [kind, kind])], current?.kind ?? '', (kind) => {
                    current = kind ? { kind } : undefined;
                    change(current);
                    draw();
                }),
            );
            if (!current) return;
            const kind = current.kind;
            if (depth > 32) {
                box.append(hint(L('Selector nesting limit exceeded')));
                return;
            }
            const set = (key, next) => {
                current = { ...current, [key]: next };
                if (next === undefined) delete current[key];
                change(current);
            };
            const fields = Object.hasOwn(state.topologySelectors, kind) ? state.topologySelectors[kind] : [];
            for (const field of fields) {
                box.append(
                    renderField({ ...field, depth: depth + 1 }, current[field.key], (next) => set(field.key, next)),
                );
            }
        };
        draw();
        return box;
    }

    function renderParameterValue(value, change) {
        const box = document.createElement('div');
        let current = value;
        /** @type {[string, string, unknown][]} */
        const types = [
            ['text', 'Text', ''],
            ['number', 'Number', 0],
            ['boolean', 'Boolean', false],
            ['array', 'List', []],
            ['parameterMap', 'Object', {}],
            ['null', 'Null', null],
        ];
        const draw = () => {
            const type =
                current === null
                    ? 'null'
                    : Array.isArray(current)
                      ? 'array'
                      : typeof current === 'object'
                        ? 'parameterMap'
                        : typeof current === 'string'
                          ? 'text'
                          : typeof current;
            const set = (next) => {
                current = next ?? null;
                change(current);
            };
            box.replaceChildren(
                choiceInput(
                    types.map(([key, label]) => [key, L(label)]),
                    String(type),
                    (kind) => {
                        set(clone(types.find(([key]) => key === kind)[2]));
                        draw();
                    },
                ),
            );
            if (type === 'array')
                box.append(
                    renderArray(current, set, renderParameterValue, () => null, {
                        required: true,
                        ordered: true,
                    }),
                );
            else if (type === 'parameterMap') box.append(renderParameterMap(current, set));
            else if (type !== 'null')
                box.append(
                    renderField({ key: 'value', label: 'Value', kind: type, required: true }, current, (next) =>
                        set(type === 'text' ? (next ?? '') : next),
                    ),
                );
        };
        draw();
        return box;
    }

    function renderParameterMap(value, change) {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = { ...value };
        const draw = () => {
            box.replaceChildren();
            for (const key of Object.keys(current)) {
                const entry = document.createElement('div');
                entry.className = 'array-entry';
                const title = document.createElement('strong');
                title.textContent = key;
                entry.append(
                    title,
                    renderParameterValue(current[key], (next) => {
                        current = { ...current, [key]: next };
                        change(current);
                    }),
                    editorButton('Delete', () => {
                        const next = { ...current };
                        delete next[key];
                        current = next;
                        change(current);
                        draw();
                    }),
                );
                box.append(entry);
            }
            const input = document.createElement('input');
            input.setAttribute('aria-label', L('Parameter name'));
            input.placeholder = L('Parameter name');
            box.append(
                input,
                editorButton('Add', () => {
                    const key = input.value.trim();
                    if (!key || Object.hasOwn(current, key)) return;
                    current = { ...current, [key]: null };
                    change(current);
                    draw();
                }),
            );
        };
        draw();
        return box;
    }

    function renderField(field, value, change) {
        const { row, label } = fieldRow(L(field.label, field.label), field.required);
        switch (field.kind) {
            case 'boolean': {
                if (!field.required || field.nullable) {
                    row.append(
                        label,
                        choiceInput(
                            [
                                ['', L('Default')],
                                ['true', L('Yes')],
                                ['false', L('No')],
                            ],
                            value === undefined ? '' : String(value),
                            (next) => change(next === '' ? undefined : next === 'true'),
                        ),
                    );
                } else {
                    row.classList.add('inline');
                    const input = document.createElement('input');
                    input.type = 'checkbox';
                    input.checked = value === true;
                    input.addEventListener('change', () => change(input.checked));
                    label.prepend(input);
                    row.append(label);
                }
                break;
            }
            case 'number':
            case 'integer': {
                if (field.values) {
                    row.append(
                        label,
                        choiceInput(
                            [['', L('Default')], ...field.values.map((item) => [String(item), String(item)])],
                            value === undefined ? '' : String(value),
                            (next) => change(num(next)),
                        ),
                    );
                    break;
                }
                const input = document.createElement('input');
                input.type = 'number';
                input.inputMode = 'decimal';
                input.step = field.kind === 'integer' ? '1' : String(field.step ?? 'any');
                if (field.min !== undefined) input.min = String(field.min);
                if (field.max !== undefined) input.max = String(field.max);
                input.value = value === undefined || value === null || value === '' ? '' : String(value);
                input.addEventListener('input', () =>
                    change(input.value === '' && field.nullable ? null : num(input.value)),
                );
                row.append(label, input);
                break;
            }
            case 'reference': {
                const select = bodyInput(
                    typeof value === 'string' ? value : '',
                    (name) => change(name || undefined),
                    field.stepIndex,
                );
                select.id = nextId(field.key);
                label.htmlFor = select.id;
                row.append(label, select);
                break;
            }
            case 'text': {
                const input = document.createElement('input');
                input.type = 'text';
                input.value = typeof value === 'string' ? value : '';
                input.addEventListener('input', () => change(input.value || (field.nullable ? null : undefined)));
                row.append(label, input);
                if (field.nullable)
                    row.append(
                        editorButton('Clear material', () => {
                            input.value = '';
                            change(null);
                        }),
                    );
                break;
            }
            case 'choice': {
                const entries = [
                    ['', L(field.required ? 'Select' : 'Default')],
                    ...(field.choices ?? []).map(({ value, label }) => [value, L(label)]),
                ];
                row.append(
                    label,
                    choiceInput(entries, value ?? '', (next) => change(next || undefined)),
                );
                break;
            }
            case 'vector': {
                const count = field.count ?? 3;
                const current = Array.isArray(value) ? [...value] : [];
                const axes = ['X', 'Y', 'Z'].slice(0, count);
                const grid = document.createElement('div');
                grid.className = 'number-grid';
                grid.style.gridTemplateColumns = `repeat(${count}, minmax(0,1fr))`;
                for (let index = 0; index < count; index += 1) {
                    const cell = document.createElement('label');
                    cell.textContent = axes[index];
                    const input = document.createElement('input');
                    input.type = 'number';
                    input.step = 'any';
                    input.value = current[index] ?? '';
                    input.addEventListener('input', () => {
                        current[index] = num(input.value);
                        const next = Array.from({ length: count }, (_, position) => current[position] ?? null);
                        change(next.every((item) => item === null) ? undefined : next);
                    });
                    cell.append(input);
                    grid.append(cell);
                }
                row.append(label, grid);
                break;
            }
            case 'array':
                row.append(
                    label,
                    renderArray(
                        value,
                        change,
                        (item, update) => renderField(field.item, item, (next) => update(next ?? null)),
                        () => fieldDefault(field.item),
                        field,
                    ),
                );
                break;
            case 'group':
                row.append(label, renderGroup(field, value, change));
                break;
            case 'primitiveParameters':
                row.append(
                    label,
                    renderGroup({ ...field, fields: model.primitiveDef(field.primitive)?.fields }, value, change),
                );
                break;
            case 'tuple': {
                const values = Array.isArray(value) ? [...value] : [];
                const box = document.createElement('div');
                box.className = 'selection-box';
                for (const [index, member] of field.fields.entries()) {
                    box.append(
                        renderField(member, values[index], (next) => {
                            values[index] = next ?? null;
                            change([...values]);
                        }),
                    );
                }
                row.append(label, box);
                break;
            }
            case 'selector':
                row.append(label, renderSelector(value, change, field.depth ?? 0));
                break;
            case 'parameterMap':
                row.append(label, renderParameterMap(value, change));
                break;
            default: {
                const input = document.createElement('input');
                input.type = 'text';
                input.value = value === undefined || value === null ? '' : String(value);
                input.addEventListener('input', () => change(input.value));
                row.append(label, input);
            }
        }
        const help = hint(field.help ? L(field.help, field.help) : '');
        const control = row.querySelector('input, select, textarea');
        if (control) {
            if (!control.id) control.id = nextId(field.key);
            label.htmlFor = control.id;
        }
        if (help) row.append(help);
        return row;
    }

    return {
        bodyInput,
        choiceInput,
        editorButton,
        fieldRow,
        hint,
        renderField,
    };
}
