/** Project forms for the fixed MiniCAD 0.9.40 schema; MiniCAD validates relationships. */
type Fields = import('../../../../types/protocol/preview.js').CamFields;
type Value = import('../../../../types/protocol/preview.js').CamValue;
type Tool = import('../../../../types/protocol/preview.js').CamTool;
type Setup = import('../../../../types/protocol/preview.js').CamSetup;
type Draft = import('../../../../types/protocol/preview.js').CamDraft;
type Field = { key: string; label: string; numeric?: boolean; choices?: string[]; size?: number; optional?: boolean };

export const machines = ['milling', 'turning', 'cutting'];
export const postprocessors = ['fanuc', 'itnc530', 'sin840d', 'amada_laser'];
export const toolTypes = [
    'mill_flat',
    'mill_bull',
    'mill_ball',
    'taper_ball_mill',
    'face_mill',
    'slot_mill',
    'chamfer_mill',
    'drill',
    'tap',
    'thread_mill',
];

const choiceLabels: Record<string, string> = {
    milling: 'Milling',
    turning: 'Turning',
    cutting: 'Laser cutting',
    fanuc: 'Fanuc',
    itnc530: 'Heidenhain ITNC 530',
    sin840d: 'Sinumerik 840D',
    amada_laser: 'AMADA Laser',
    mill_flat: 'Flat end mill',
    mill_bull: 'Bull nose end mill',
    mill_ball: 'Ball end mill',
    taper_ball_mill: 'Tapered ball end mill',
    face_mill: 'Face mill',
    slot_mill: 'Slot mill',
    chamfer_mill: 'Chamfer mill',
    drill: 'Drill',
    tap: 'Tap',
    thread_mill: 'Thread mill',
    diamond_80: '80° diamond insert',
    diamond_35: '35° diamond insert',
    groove: 'Grooving insert',
    thread: 'Threading insert',
    od: 'Outside diameter',
    id: 'Inside diameter',
    face: 'Face',
    cw: 'Clockwise',
    ccw: 'Counterclockwise',
};

/** Use the saved tool type, not the operation kind or a repeated default name. */
export function toolLabel(tool: Tool, text: (text: string) => string) {
    const type = tool.insert?.shape ?? tool.type;
    const kind = typeof type === 'string' ? text(choiceLabels[type] ?? type) : text('Tool');
    const diameter = tool.insert
        ? tool.insert.shape === 'drill'
            ? tool.insert.drill_diameter
            : undefined
        : tool.diameter;
    const size =
        typeof diameter === 'number'
            ? ` Ø${new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(diameter)} ${text('mm')}`
            : '';
    const name = tool.name.trim();
    const standard = new RegExp(`^(?:Tool|Инструмент|T)\\s*${tool.number}$`, 'i').test(name);
    return `T${tool.number} — ${kind}${size}${name && !standard ? ` — ${name}` : ''}`;
}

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

export function newTool(turning: boolean, number: number): Tool {
    return turning
        ? {
              number,
              name: `T${number}`,
              spindle_direction: 'cw',
              insert: {
                  number,
                  shape: 'diamond_80',
                  application: 'od',
                  nose_radius: 0.4,
                  insert_length: 12,
                  groove_width: 3,
                  orientation: 3,
                  drill_diameter: 10,
              },
          }
        : {
              number,
              name: `T${number}`,
              type: 'mill_flat',
              diameter: 10,
              h: number,
              d: number,
              tool_angle: 90,
              tip_diameter: 0,
              length: 50,
              flute_length: 30,
              body_length: 20,
              shank_diameter: 10,
              corner_radius: 0,
              taper_angle: 6,
              tip_angle: 118,
              thread_root_diameter: 8,
              thread_angle: 60,
              thread_tip_width: 0.1,
              spindle_direction: 'cw',
          };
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
        const families = setup.machine === 'turning' ? [true] : setup.machine === 'milling' ? [false] : [];
        for (const isTurning of families) {
            const family = document.createElement('details');
            const title = document.createElement('summary');
            title.textContent = text(isTurning ? 'Turning tools' : 'Milling tools');
            family.append(title);
            const table = isTurning ? turning : milling;
            const add = document.createElement('button');
            add.type = 'button';
            add.textContent = text('Add from library');
            add.onclick = async () => {
                const selected = await addFromLibrary?.(isTurning);
                if (!selected) return;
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
            family.append(add);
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
                family.append(entry);
                return entry;
            }
            for (const tool of table) appendTool(tool);
            toolsBody.append(family);
        }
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
