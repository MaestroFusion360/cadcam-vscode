import type { SceneModel, SceneState } from '../types.js';
import type { Label } from '../../types.js';
import { clone } from '../../shared/core/math.js';

type RenderFieldSpec = Omit<
    import('../../../../src/catalog/opCatalogTypes.js').FieldDef,
    'kind' | 'fields' | 'item'
> & {
    kind: string;
    fields?: readonly RenderFieldSpec[];
    item?: RenderFieldSpec;
    depth?: number;
    primitive?: string;
    stepIndex?: number;
};
type ArrayRenderOptions = { required?: boolean; empty?: boolean; ordered?: boolean; key?: string };
type ValueChange = (value: unknown) => void;

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * @param {unknown} value
 * @returns {value is unknown[]}
 */
function isUnknownArray(value: unknown): value is unknown[] {
    return Array.isArray(value);
}

// Renders the recursive field schema shared by scene bodies, operations,
// topology selectors and operation parameter maps.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {(prefix: string) => string} deps.nextId
 * @param {typeof import("../../shared/core/math.js").optionalNumber} deps.num
 * @param {SceneModel} deps.model
 */
export function createFieldRenderer({
    state,
    L,
    nextId,
    num,
    model,
}: {
    state: SceneState;
    L: Label;
    nextId: (prefix: string) => string;
    num: typeof import('../../shared/core/math.js').optionalNumber;
    model: SceneModel;
}) {
    /**
     * @param {string} labelText
     * @param {boolean} [required]
     * @returns {{ row: HTMLDivElement, label: HTMLLabelElement }}
     */
    function fieldRow(labelText: string, required?: boolean): { row: HTMLDivElement; label: HTMLLabelElement } {
        const row = document.createElement('div');
        row.className = 'field-row';
        const label = document.createElement('label');
        label.textContent = labelText + (required ? ' *' : '');
        return { row, label };
    }

    /**
     * @param {string | null} text
     */
    function hint(text: string | null) {
        if (!text) return undefined;
        const node = document.createElement('p');
        node.className = 'hint';
        node.textContent = text;
        return node;
    }

    /**
     * @param {string} label
     * @param {() => void} action
     * @returns {HTMLButtonElement}
     */
    function editorButton(label: string, action: () => void): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = L(label);
        button.addEventListener('click', action);
        return button;
    }

    /**
     * @param {readonly (readonly string[])[]} entries
     * @param {string} current
     * @param {(value: string) => void} change
     * @returns {HTMLSelectElement}
     */
    function choiceInput(
        entries: readonly (readonly string[])[],
        current: string,
        change: (value: string) => void,
    ): HTMLSelectElement {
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
     * @returns {HTMLSelectElement}
     */
    function bodyInput(current: string, change: (name: string) => void, stepIndex?: number): HTMLSelectElement {
        return choiceInput(
            [['', L('Choose a body')], ...model.referenceNames(stepIndex).map((name) => [name, name])],
            current,
            change,
        );
    }

    /**
     * @param {RenderFieldSpec} field
     * @returns {unknown}
     */
    function fieldDefault(field: RenderFieldSpec): unknown {
        if (field.default !== undefined) return clone(field.default);
        if (field.nullable) return null;
        if (field.kind === 'tuple') return (field.fields ?? []).map(fieldDefault);
        if (field.kind === 'group') {
            /** @type {[string, unknown][]} */
            const entries: [string, unknown][] = [];
            for (const member of field.fields ?? []) {
                if (member.default === undefined && !member.required) continue;
                entries.push([member.key, fieldDefault(member)]);
            }
            return Object.fromEntries(entries);
        }
        if (field.kind === 'array') return [];
        if (field.kind === 'integer' || field.kind === 'number') return field.min ?? null;
        if (field.kind === 'choice') return field.required ? field.choices?.[0]?.value : undefined;
        return undefined;
    }

    /**
     * @param {RenderFieldSpec} field
     * @param {unknown} value
     * @param {ValueChange} change
     * @returns {HTMLDivElement}
     */
    function renderGroup(field: RenderFieldSpec, value: unknown, change: ValueChange): HTMLDivElement {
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
            if (!isRecord(current)) return;
            const groupValue = current;
            for (const member of field.fields ?? []) {
                box.append(
                    renderField(member, groupValue[member.key], (next) => {
                        const nextValue = isRecord(current) ? { ...current } : {};
                        if (next === undefined) delete nextValue[member.key];
                        else nextValue[member.key] = next;
                        current = nextValue;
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

    /**
     * @param {unknown} value
     * @param {ValueChange} change
     * @param {(item: unknown, update: ValueChange) => Node} renderItem
     * @param {() => unknown} initial
     * @param {ArrayRenderOptions} [options]
     * @returns {HTMLDivElement}
     */
    function renderArray(
        value: unknown,
        change: ValueChange,
        renderItem: (item: unknown, update: ValueChange) => Node,
        initial: () => unknown,
        options: ArrayRenderOptions = {},
    ): HTMLDivElement {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        /** @type {unknown[] | undefined} */
        let values: unknown[] | undefined = isUnknownArray(value) ? [...value] : undefined;
        /**
         * @param {number} index
         * @param {unknown} item
         */
        const update = (index: number, item: unknown) => {
            values = (values ?? []).map((value, position) => (position === index ? item : value));
            change(values);
        };
        const draw = () => {
            box.replaceChildren();
            const list = values ?? [];
            list.forEach((item, index) => {
                const entry = document.createElement('div');
                entry.className = 'array-entry';
                entry.append(renderItem(item, (next) => update(index, next)));
                const actions = document.createElement('div');
                actions.className = 'inline-actions';
                if (options.ordered || options.key === 'rotate') {
                    for (const [delta, label] of [
                        [-1, 'Up'],
                        [1, 'Down'],
                    ] as [number, string][]) {
                        const target = index + delta;
                        const button = editorButton(label, () => {
                            const next = [...(values ?? [])];
                            [next[index], next[target]] = [next[target], next[index]];
                            values = next;
                            change(values);
                            draw();
                        });
                        button.disabled = target < 0 || target >= list.length;
                        actions.append(button);
                    }
                }
                actions.append(
                    editorButton('Delete', () => {
                        values = (values ?? []).filter((_, position) => position !== index);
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

    /**
     * @param {unknown} value
     * @param {ValueChange} change
     * @param {number} depth
     * @returns {HTMLDivElement}
     */
    function renderSelector(value: unknown, change: ValueChange, depth: number): HTMLDivElement {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = value;
        const kinds = Object.keys(state.topologySelectors);
        const draw = () => {
            const currentKind = isRecord(current) && typeof current.kind === 'string' ? current.kind : '';
            box.replaceChildren(
                choiceInput([['', L('Unset')], ...kinds.map((kind) => [kind, kind])], currentKind, (kind) => {
                    current = kind ? { kind } : undefined;
                    change(current);
                    draw();
                }),
            );
            if (!isRecord(current)) return;
            const kind = current.kind;
            if (typeof kind !== 'string') return;
            if (depth > 32) {
                const message = hint(L('Selector nesting limit exceeded'));
                if (message) box.append(message);
                return;
            }
            const selectorValue = current;
            /**
             * @param {string} key
             * @param {unknown} next
             */
            const set = (key: string, next: unknown) => {
                const nextValue = isRecord(current) ? { ...current } : {};
                if (next === undefined) delete nextValue[key];
                else nextValue[key] = next;
                current = nextValue;
                change(current);
            };
            const fields = Object.hasOwn(state.topologySelectors, kind) ? state.topologySelectors[kind] : [];
            for (const field of fields) {
                box.append(
                    renderField({ ...field, depth: depth + 1 }, selectorValue[field.key], (next) =>
                        set(field.key, next),
                    ),
                );
            }
        };
        draw();
        return box;
    }

    /**
     * @param {unknown} value
     * @param {ValueChange} change
     * @returns {HTMLDivElement}
     */
    function renderParameterValue(value: unknown, change: ValueChange): HTMLDivElement {
        const box = document.createElement('div');
        let current = value;
        /** @type {[string, string, unknown][]} */
        const types: [string, string, unknown][] = [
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
            /** @param {unknown} next */
            const set = (next: unknown) => {
                current = next ?? null;
                change(current);
            };
            box.replaceChildren(
                choiceInput(
                    types.map(([key, label]) => [key, L(label)]),
                    String(type),
                    (kind) => {
                        const entry = types.find(([key]) => key === kind);
                        if (!entry) return;
                        set(clone(entry[2]));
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

    /**
     * @param {unknown} value
     * @param {ValueChange} change
     * @returns {HTMLDivElement}
     */
    function renderParameterMap(value: unknown, change: ValueChange): HTMLDivElement {
        const box = document.createElement('div');
        box.className = 'selection-box structured-field';
        let current = isRecord(value) ? { ...value } : {};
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

    /**
     * @param {RenderFieldSpec} field
     * @param {unknown} value
     * @param {ValueChange} change
     * @returns {HTMLDivElement}
     */
    function renderField(field: RenderFieldSpec, value: unknown, change: ValueChange): HTMLDivElement {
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
                    choiceInput(entries, String(value ?? ''), (next) => change(next || undefined)),
                );
                break;
            }
            case 'vector': {
                const count = field.count ?? 3;
                const current = isUnknownArray(value) ? [...value] : [];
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
                    const component = current[index];
                    input.value = component === undefined || component === null ? '' : String(component);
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
            case 'array': {
                const item = field.item;
                if (item)
                    row.append(
                        label,
                        renderArray(
                            value,
                            change,
                            (entry, update) => renderField(item, entry, (next) => update(next ?? null)),
                            () => fieldDefault(item),
                            field,
                        ),
                    );
                break;
            }
            case 'group':
                row.append(label, renderGroup(field, value, change));
                break;
            case 'primitiveParameters': {
                const primitiveFields = field.primitive ? model.primitiveDef(field.primitive)?.fields : undefined;
                row.append(label, renderGroup({ ...field, fields: primitiveFields }, value, change));
                break;
            }
            case 'tuple': {
                const values = isUnknownArray(value) ? [...value] : [];
                const box = document.createElement('div');
                box.className = 'selection-box';
                for (const [index, member] of (field.fields ?? []).entries()) {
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
