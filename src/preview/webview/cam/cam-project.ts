/** Project forms for the fixed MiniCAD 0.9.40 schema; MiniCAD validates relationships. */
type Fields = import('../../../../types/protocol/preview.js').CamFields;
type Value = import('../../../../types/protocol/preview.js').CamValue;
type Tool = import('../../../../types/protocol/preview.js').CamTool;
type Setup = import('../../../../types/protocol/preview.js').CamSetup;
type Draft = import('../../../../types/protocol/preview.js').CamDraft;
type Field = { key: string; label: string; numeric?: boolean; choices?: string[]; size?: number; optional?: boolean };

export const machines = ['milling', 'turning', 'cutting'];
export const postprocessors = ['fanuc', 'itnc530', 'sin840d', 'amada_laser'];
import { toolLabel, toolTypes, choiceLabels } from './tool-model.js';
export { newTool, toolLabel, toolTypes } from './tool-model.js';

export const defaultSetup: Setup = {
    name: '1000',
    comment: '',
    wcs: 'G54',
    lcs: 'wcs',
    stock: [-50, 50, -50, 50, -10, 0],
    postprocessor: 'fanuc',
    post_formats: [],
    machine: 'milling',
    turning_stock: null,
    milling_cylinder: null,
    laser_material: 'O-CRS0',
    laser_thickness: '.120',
    laser_wcs_x: 50,
    laser_wcs_y: 50,
};

function validStock(key: string, values: number[]) {
    const [a, b, c, d, e, f] = values;
    switch (key) {
        case 'stock':
            return a < b && c < d && e < f;
        case 'milling_cylinder':
            return c > 0 && d < e;
        case 'turning_stock':
            return a > b && b >= 0 && c > 0;
        default:
            return true;
    }
}

/** Keep the full Setup while updating its dependent stock bounds. */
export function normalizeSetup(setup: Setup, key: string) {
    const machine = setup.machine;
    if (key === 'machine') {
        if (machine !== 'milling') setup.milling_cylinder = null;
        if (machine !== 'turning') setup.turning_stock = null;
        else setup.turning_stock ??= [50, 0, 100, 0];
        if (machine === 'cutting') setup.postprocessor = 'amada_laser';
        else if (machine === 'turning' || setup.postprocessor === 'amada_laser') setup.postprocessor = 'fanuc';
    }
    const cylinder = setup.milling_cylinder;
    const turning = setup.turning_stock;
    if (machine === 'milling' && Array.isArray(cylinder) && cylinder.length === 5) {
        const [x, y, diameter, low, high] = cylinder as number[];
        setup.stock = [x - diameter / 2, x + diameter / 2, y - diameter / 2, y + diameter / 2, low, high];
    } else if (machine === 'turning' && Array.isArray(turning) && turning.length === 4) {
        const [outer, , length, front] = turning as number[];
        setup.stock = [-outer / 2, outer / 2, -outer / 2, outer / 2, front - length, front];
    }
}

const millingFields: Field[] = [
    { key: 'type', label: 'Tool type', choices: toolTypes },
    ...Object.entries({
        diameter: 'Diameter (mm)',
        h: 'Length offset H',
        d: 'Radius offset D',
        tool_angle: 'Tool angle',
        tip_diameter: 'Tip diameter (mm)',
        length: 'Total length (mm)',
        flute_length: 'Flute length (mm)',
        body_length: 'Body length (mm)',
        shank_diameter: 'Shank diameter (mm)',
        corner_radius: 'Corner radius (mm)',
        taper_angle: 'Taper angle',
        tip_angle: 'Tip angle',
        thread_root_diameter: 'Thread root diameter (mm)',
        thread_angle: 'Thread angle',
        thread_tip_width: 'Thread tip width (mm)',
    }).map(([key, label]) => ({ key, label, numeric: true })),
];

const insertFields: Field[] = [
    { key: 'shape', label: 'Insert shape', choices: ['diamond_80', 'diamond_35', 'groove', 'thread', 'drill'] },
    { key: 'application', label: 'Application', choices: ['od', 'id', 'face'] },
    ...Object.entries({
        nose_radius: 'Nose radius (mm)',
        insert_length: 'Insert length (mm)',
        groove_width: 'Groove width (mm)',
        orientation: 'Tip orientation',
        drill_diameter: 'Drill diameter (mm)',
    }).map(([key, label]) => ({ key, label, numeric: true })),
];

function changedToolNumbers(base: Tool[], current: Tool[]) {
    const previous = new Map(base.map((tool) => [tool.number, JSON.stringify(tool)]));
    const changed = new Set(previous.keys());
    for (const tool of current) {
        if (previous.get(tool.number) === JSON.stringify(tool)) changed.delete(tool.number);
        else changed.add(tool.number);
    }
    return changed;
}

export function projectForms(
    parent: HTMLElement,
    project: { setup?: Setup; tools?: Tool[] },
    state: Draft | undefined,
    changed: () => void,
    text: (text: string) => string,
    loadTools?: () => void,
    addFromLibrary?: (isTurning: boolean) => Promise<Tool | undefined>,
    saveToLibrary?: (isTurning: boolean, tool: Tool) => Promise<void>,
) {
    let baseSetup = structuredClone({ ...defaultSetup, ...project.setup });
    let baseMilling = structuredClone((project.tools ?? []).filter((tool) => !tool.insert));
    let baseTurning = structuredClone((project.tools ?? []).filter((tool) => tool.insert));
    let setup = structuredClone({ ...baseSetup, ...state?.setup });
    let milling = structuredClone(state?.tools ?? baseMilling);
    let turning = structuredClone(state?.turning_tools ?? baseTurning);
    let pending: Pick<Draft, 'setup' | 'tools' | 'turning_tools'> = {
        ...(state?.setup ? { setup: state.setup } : {}),
        ...(state?.tools ? { tools: state.tools } : {}),
        ...(state?.turning_tools ? { turning_tools: state.turning_tools } : {}),
    };
    const setupBox = document.createElement('details');
    const setupTitle = document.createElement('summary');
    setupTitle.textContent = text('Setup');
    setupBox.append(setupTitle);
    const setupBody = document.createElement('div');
    setupBox.append(setupBody);
    const toolsBox = document.createElement('details');
    const toolsTitle = document.createElement('summary');
    toolsTitle.textContent = text('Project tools');
    toolsBox.append(toolsTitle);
    const toolsBody = document.createElement('div');
    toolsBox.append(toolsBody);
    toolsBox.addEventListener('toggle', () => {
        if (toolsBox.open) loadTools?.();
    });
    const root = document.createElement('div');
    root.className = 'cam-project-forms';
    root.append(setupBox, toolsBox);
    parent.append(root);

    function control(body: HTMLElement, object: Fields, field: Field, commit: (key: string) => void) {
        const label = document.createElement('label');
        label.className = 'cam-parameter-field';
        label.dataset.projectField = field.key;
        const caption = document.createElement('span');
        caption.textContent = text(field.label);
        const input = field.choices ? document.createElement('select') : document.createElement('input');
        const value = object[field.key];
        if (input instanceof HTMLSelectElement) {
            for (const choice of new Set([...(field.choices ?? []), ...(typeof value === 'string' ? [value] : [])])) {
                const option = document.createElement('option');
                option.value = choice;
                option.textContent = text(choiceLabels[choice] ?? choice);
                input.append(option);
            }
        } else {
            input.type = field.numeric ? 'number' : 'text';
            input.step = field.key === 'number' ? '1' : 'any';
            input.required = !field.optional && (field.numeric === true || field.size !== undefined);
            if (field.size) input.placeholder = `${field.size} ${text('numbers separated by commas')}`;
        }
        input.value =
            value === null || value === undefined ? '' : Array.isArray(value) ? value.join(', ') : String(value);
        input.setAttribute('aria-label', text(field.label));
        input.onchange = () => {
            let next: Value = input.value;
            input.setCustomValidity('');
            if (field.size) {
                next = input.value.trim()
                    ? input.value
                          .trim()
                          .split(/[\s,;]+/)
                          .map(Number)
                    : null;
                if (
                    (!next && !field.optional) ||
                    (next && (next.length !== field.size || !next.every(Number.isFinite)))
                )
                    input.setCustomValidity(text('Enter the required finite numbers.'));
                else if (next && !validStock(field.key, next as number[]))
                    input.setCustomValidity(text('Check stock bounds, diameters and length.'));
            } else if (field.numeric) {
                next = input.value === '' && field.optional ? null : Number(input.value);
                if (next !== null && (!input.value.trim() || !Number.isFinite(next)))
                    input.setCustomValidity(text('Enter the required finite numbers.'));
            }
            if (field.key === 'number') {
                const table = turning.some((tool) => tool === object) ? turning : milling;
                if (
                    typeof next !== 'number' ||
                    !Number.isSafeInteger(next) ||
                    next < 1 ||
                    next > (table === turning ? 99 : 9999) ||
                    table.some((tool) => tool !== object && tool.number === next)
                ) {
                    input.setCustomValidity(text('Enter an unused tool number.'));
                }
            }
            if (input.checkValidity()) {
                object[field.key] = next;
                commit(field.key);
            } else {
                input.reportValidity();
                changed();
            }
        };
        label.append(caption, input);
        body.append(label);
    }

    function renderSetup() {
        setupBody.replaceChildren();
        const fields: Field[] = [
            { key: 'machine', label: 'Machine', choices: machines },
            { key: 'name', label: 'Program name' },
            { key: 'comment', label: 'Comment' },
            { key: 'wcs', label: 'Work offset', choices: ['G54', 'G55', 'G56', 'G57', 'G58', 'G59'] },
            { key: 'lcs', label: 'Coordinate system' },
            {
                key: 'postprocessor',
                label: 'Postprocessor',
                choices:
                    setup.machine === 'turning'
                        ? ['fanuc']
                        : setup.machine === 'cutting'
                          ? ['amada_laser']
                          : postprocessors.filter((value) => value !== 'amada_laser'),
            },
        ];
        if (setup.machine === 'milling')
            fields.push(
                { key: 'stock', label: 'Stock bounds: X min/max, Y min/max, Z min/max', size: 6 },
                {
                    key: 'milling_cylinder',
                    label: 'Milling cylinder: X, Y, diameter, Z min/max',
                    size: 5,
                    optional: true,
                },
            );
        if (setup.machine === 'turning')
            fields.push({
                key: 'turning_stock',
                label: 'Turning stock: outer/inner diameter, length, front Z',
                size: 4,
                optional: true,
            });
        if (setup.machine === 'cutting')
            fields.push(
                { key: 'laser_material', label: 'Laser material code' },
                { key: 'laser_thickness', label: 'Laser thickness code' },
                { key: 'laser_wcs_x', label: 'Laser WCS X', numeric: true },
                { key: 'laser_wcs_y', label: 'Laser WCS Y', numeric: true },
            );
        for (const field of fields)
            control(setupBody, setup, field, (key) => {
                // Editing bounds explicitly switches cylindrical milling stock back to a box.
                if (key === 'stock') setup.milling_cylinder = null;
                normalizeSetup(setup, key);
                pending.setup = structuredClone(setup);
                changed();
                if (['machine', 'milling_cylinder', 'stock', 'turning_stock'].includes(key)) renderSetup();
                if (key === 'machine') renderTools();
            });
    }

    function rememberTools(isTurning: boolean) {
        if (isTurning) pending.turning_tools = structuredClone(turning);
        else pending.tools = structuredClone(milling);
        changed();
    }

    function renderTools() {
        toolsBody.replaceChildren();
        if (setup.machine !== 'turning' && setup.machine !== 'milling') return;
        const isTurning = setup.machine === 'turning';
        const table = isTurning ? turning : milling;
        const add = document.createElement('button');
        add.type = 'button';
        add.textContent = text('Add from library');
        add.onclick = async () => {
            const selected = await addFromLibrary?.(isTurning);
            if (
                !selected ||
                table !== (isTurning ? turning : milling) ||
                (isTurning ? 'turning' : 'milling') !== setup.machine
            )
                return;
            const limit = isTurning ? 99 : 9999;
            const used = new Set(table.map((tool) => tool.number));
            const original = selected.number;
            const number =
                original > 0 && original <= limit && !used.has(original)
                    ? original
                    : Array.from({ length: limit }, (_, index) => index + 1).find((value) => !used.has(value));
            if (number === undefined) return;
            const tool = structuredClone(selected);
            tool.number = number;
            if (tool.insert) tool.insert.number = number;
            else {
                if (tool.h === original) tool.h = number;
                if (tool.d === original) tool.d = number;
            }
            table.push(tool);
            const entry = appendTool(tool);
            entry.open = true;
            rememberTools(isTurning);
            entry.querySelector('summary')?.focus();
            entry.scrollIntoView?.({ block: 'start' });
        };
        toolsBody.append(add);
        function appendTool(tool: Tool) {
            const entry = document.createElement('details');
            const title = document.createElement('summary');
            title.textContent = toolLabel(tool, text);
            entry.append(title);
            const commit = () => {
                title.textContent = toolLabel(tool, text);
                rememberTools(isTurning);
            };
            control(entry, tool, { key: 'number', label: 'Tool number', numeric: true }, () => {
                if (tool.insert) tool.insert.number = tool.number;
                commit();
            });
            control(entry, tool, { key: 'name', label: 'Tool name' }, commit);
            control(
                entry,
                tool,
                { key: 'spindle_direction', label: 'Spindle direction', choices: ['cw', 'ccw'] },
                commit,
            );
            for (const field of isTurning ? insertFields : millingFields)
                control(entry, isTurning ? (tool.insert ?? {}) : tool, field, commit);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'cam-remove-tool';
            remove.textContent = text('Remove tool');
            remove.onclick = () => {
                table.splice(table.indexOf(tool), 1);
                entry.remove();
                rememberTools(isTurning);
                add.focus();
            };
            entry.append(remove);
            const save = document.createElement('button');
            save.type = 'button';
            save.textContent = text('Save to library');
            save.onclick = async () => {
                if (!saveToLibrary) return;
                save.disabled = true;
                try {
                    await saveToLibrary(isTurning, tool);
                } finally {
                    save.disabled = false;
                }
            };
            entry.append(save);
            toolsBody.append(entry);
            return entry;
        }
        for (const tool of table) appendTool(tool);
    }
    renderSetup();
    renderTools();
    return {
        draft: () => structuredClone(pending),
        changes: () => ({
            setup: !!pending.setup && JSON.stringify(setup) !== JSON.stringify(baseSetup),
            milling: pending.tools && changedToolNumbers(baseMilling, milling),
            turning: pending.turning_tools && changedToolNumbers(baseTurning, turning),
        }),
        tools: (isTurning: boolean) => (isTurning ? turning : milling),
        machine: () => setup.machine,
        loadTools(tools: Tool[]) {
            if (pending.tools === undefined) {
                baseMilling = structuredClone(tools.filter((tool) => !tool.insert));
                milling = structuredClone(baseMilling);
            }
            if (pending.turning_tools === undefined) {
                baseTurning = structuredClone(tools.filter((tool) => tool.insert));
                turning = structuredClone(baseTurning);
            }
            renderTools();
        },
        valid: () =>
            [...root.querySelectorAll('input,select')].every((input) => (input as HTMLInputElement).checkValidity()),
        accept(state: Draft) {
            pending = {
                ...(state.setup ? { setup: state.setup } : {}),
                ...(state.tools ? { tools: state.tools } : {}),
                ...(state.turning_tools ? { turning_tools: state.turning_tools } : {}),
            };
            if (state.setup) setup = structuredClone(state.setup);
            else baseSetup = structuredClone(setup);
            if (state.tools) milling = structuredClone(state.tools);
            else baseMilling = structuredClone(milling);
            if (state.turning_tools) turning = structuredClone(state.turning_tools);
            else baseTurning = structuredClone(turning);
            renderSetup();
            renderTools();
        },
        /** Restore one draft snapshot captured by the panel. Families absent from
the draft fall back to the current baseline (including loaded tools). */
        restore(state: Draft) {
            pending = {
                ...(state.setup ? { setup: structuredClone(state.setup) } : {}),
                ...(state.tools ? { tools: structuredClone(state.tools) } : {}),
                ...(state.turning_tools ? { turning_tools: structuredClone(state.turning_tools) } : {}),
            };
            setup = structuredClone(pending.setup ?? baseSetup);
            milling = structuredClone(pending.tools ?? baseMilling);
            turning = structuredClone(pending.turning_tools ?? baseTurning);
            renderSetup();
            renderTools();
        },
    };
}
