import { t } from '../core/localization';
import { record } from '../core/model';
import {
    RecipePrompts,
    choices,
    enter,
    integer,
    nonnegative,
    number,
    numbers,
    pick,
    positive,
    rows,
    textValue,
    yesNo,
} from './recipePrompts';
import { DrawingInfo, inspectDrawing, selectGeometry, Selection } from './selection';
import { turningOperation, turningKinds } from './turningRecipe';

type Machine = 'milling' | 'turning' | 'cutting';
export interface CamOperation {
    kind: string;
    name: string;
    parameters: Record<string, unknown>;
    select?: Selection;
    tool?: string;
    insert?: Record<string, unknown>;
}
export interface CamRecipe {
    version: 1;
    setup?: Record<string, unknown>;
    tools?: Record<string, Tool>;
    operations: CamOperation[];
}
type Tool = { tool: number; diameter: number; h?: number; d?: number };

const millingKinds = {
    contour: 'Contour milling',
    pocket: 'Pocket milling',
    adaptive: 'Adaptive clearing',
    engrave: 'Engraving',
    drilling: 'Drilling',
    face: 'Face milling',
    bore: 'Bore milling',
    threadmill: 'Thread milling',
} as const;
type MillingKind = keyof typeof millingKinds;

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

async function setupFor(ui: RecipePrompts, existing: unknown, fanucExport: boolean) {
    if (fanucExport && record(existing) && existing.machine === 'cutting') {
        throw new Error(t('The FANUC preset requires a milling or turning project.'));
    }
    if (
        record(existing) &&
        ['milling', 'turning', 'cutting'].includes(String(existing.machine)) &&
        (await yesNo(ui, 'Keep the saved machining setup?'))
    ) {
        const top = Array.isArray(existing.stock) && isNumber(existing.stock[5]) ? existing.stock[5] : undefined;
        return { machine: existing.machine as Machine, top };
    }
    const machine = await pick(
        ui,
        'Machine type',
        choices({ milling: 'Milling', turning: 'Turning', ...(fanucExport ? {} : { cutting: 'Laser cutting' }) }),
    );
    const name = await enter(ui, 'Program name or number');
    const wcs = await pick(
        ui,
        'Work offset',
        choices({ G54: 'G54', G55: 'G55', G56: 'G56', G57: 'G57', G58: 'G58', G59: 'G59' }),
    );
    const setup: Record<string, unknown> = { machine, name, wcs, lcs: 'wcs' };
    if (machine === 'turning') {
        setup.turning_stock = await numbers(
            ui,
            'Lathe stock (outer diameter, inner diameter, length, front Z; mm)',
            4,
            ([outer, inner, length]) => outer > inner && inner >= 0 && length > 0,
        );
        return { machine, setup };
    }
    if (machine === 'cutting') {
        setup.laser_material = await enter(ui, 'AMADA material code');
        setup.laser_thickness = await enter(ui, 'AMADA material thickness code');
        [setup.laser_wcs_x, setup.laser_wcs_y] = await numbers(ui, 'AMADA work origin (X Y in mm)', 2);
        return { machine, setup };
    }
    setup.postprocessor = fanucExport
        ? 'fanuc'
        : await pick(
              ui,
              'Postprocessor',
              choices({ fanuc: 'FANUC', sin840d: 'SINUMERIK 840D', itnc530: 'HEIDENHAIN iTNC 530' }),
          );
    const shape = await pick(ui, 'Stock shape', choices({ box: 'Box stock', cylinder: 'Cylindrical stock' }));
    if (shape === 'cylinder') {
        const cylinder = await numbers(
            ui,
            'Stock (centre X Y, diameter, Z min max; mm)',
            5,
            ([, , diameter, min, max]) => diameter > 0 && min < max,
        );
        setup.milling_cylinder = cylinder;
        return { machine, setup, top: cylinder[4] };
    }
    const stock = await numbers(
        ui,
        'Stock (X min max, Y min max, Z min max; mm)',
        6,
        ([x0, x1, y0, y1, z0, z1]) => x0 < x1 && y0 < y1 && z0 < z1,
    );
    setup.stock = stock;
    return { machine, setup, top: stock[5] };
}

interface ToolChoice {
    key: string;
    name: string;
    kind?: string;
    tool: Tool;
}

function savedTools(report: Record<string, unknown>): ToolChoice[] {
    return rows(report.tools).flatMap(({ number, name, type, diameter, h, d }) =>
        isNumber(number) && isNumber(diameter) && diameter > 0
            ? [
                  {
                      key: String(number),
                      name: textValue(name),
                      kind: textValue(type),
                      tool: {
                          tool: number,
                          diameter,
                          ...(isNumber(h) ? { h } : {}),
                          ...(isNumber(d) ? { d } : {}),
                      },
                  },
              ]
            : [],
    );
}

async function toolFor(ui: RecipePrompts, kind: MillingKind, tools: ToolChoice[]) {
    const matches = tools.filter((item) =>
        item.kind
            ? kind === 'drilling'
                ? item.kind === 'drill' || item.kind === 'tap'
                : !['drill', 'tap'].includes(item.kind)
            : true,
    );
    const key = await pick(ui, 'Milling tool', [
        ...matches.map(({ key, name, tool }) => ({
            value: key,
            label: t('T{0} · {1} mm', key, String(tool.diameter)),
            description: name,
        })),
        { value: '', label: t('Define a tool') },
    ]);
    if (key) return matches.find((item) => item.key === key)!;
    const tool = await number(
        ui,
        'Tool number (1–9999)',
        (value) => integer(1, 9999)(value) && !tools.some(({ tool }) => tool.tool === value),
        'Enter an unused tool number.',
    );
    const diameter = await number(ui, 'Tool diameter (mm)', positive);
    const item = {
        key: String(tool),
        name: t('New tool'),
        kind: kind === 'drilling' ? 'drill' : 'mill_flat',
        tool: { tool, diameter },
    };
    tools.push(item);
    return item;
}

async function direction(ui: RecipePrompts) {
    return pick(
        ui,
        'Cut direction',
        choices({ keep: 'Keep source direction', cw: 'Clockwise', ccw: 'Counterclockwise' }),
    );
}

async function millingParameters(ui: RecipePrompts, kind: MillingKind, tool: Tool, topOfStock?: number) {
    const face = kind === 'face';
    if (face && topOfStock === undefined) throw new Error(t('Face milling requires a machining setup with stock.'));
    const [top, bottom, safe] = face
        ? [
              topOfStock!,
              ...(await numbers(
                  ui,
                  'Bottom Z and Safe Z (mm)',
                  2,
                  ([bottom, safe]) => bottom < topOfStock! && safe > topOfStock!,
              )),
          ]
        : await numbers(
              ui,
              'Top Z, Bottom Z and Safe Z (mm)',
              3,
              ([top, bottom, safe]) =>
                  (kind === 'engrave' ? bottom <= top : bottom < top) &&
                  safe > top &&
                  (topOfStock === undefined || safe > topOfStock),
          );
    const [speed, feed, plunge] = await numbers(
        ui,
        'Spindle (rpm), cutting feed and plunge feed (mm/min)',
        3,
        (values) => values.every(positive),
    );
    const parameters = { top, bottom, safe, speed, feed, plunge, coolant: await yesNo(ui, 'Use coolant?') };
    const stepdown = ['contour', 'pocket', 'adaptive', 'engrave', 'face'].includes(kind)
        ? { stepdown: await number(ui, 'Maximum depth per pass (mm)', positive) }
        : {};
    const common = { ...parameters, ...stepdown };
    switch (kind) {
        case 'contour': {
            const side = await pick(
                ui,
                'Cutter side',
                choices({ inside: 'Inside', outside: 'Outside', center: 'On contour', left: 'Left', right: 'Right' }),
            );
            const chosenDirection = await direction(ui);
            const lead_enabled = await yesNo(ui, 'Use straight lead-in and lead-out?');
            const lead = lead_enabled
                ? await numbers(ui, 'Lead-in and lead-out lengths (mm)', 2, (values) => values.every(positive))
                : undefined;
            return {
                ...common,
                side,
                direction: chosenDirection,
                lead_enabled,
                ...(lead
                    ? {
                          lead_in: { line: true, mode: 'tangent', length: lead[0] },
                          lead_out: { line: true, mode: 'tangent', length: lead[1] },
                      }
                    : {}),
            };
        }
        case 'pocket': {
            const side = await pick(
                ui,
                'Pocket side',
                choices({
                    inside: 'Inside closed boundary',
                    left: 'Left of open boundary',
                    right: 'Right of open boundary',
                }),
            );
            const [stepover, stock_xy] = await numbers(
                ui,
                'Stepover and XY stock allowance (mm)',
                2,
                ([stepover, stock]) => stepover > 0 && stepover <= tool.diameter / 2 && stock >= 0,
            );
            return {
                ...common,
                side,
                stepover,
                stock_xy,
                direction: await direction(ui),
                pocket_order: await pick(
                    ui,
                    'Pocket pass order',
                    choices({ contour: 'By contour', depth: 'By depth' }),
                ),
                keep_tool_down: await yesNo(ui, 'Keep the tool down between passes?'),
            };
        }
        case 'adaptive': {
            const side = await pick(ui, 'Adaptive machining side', choices({ inside: 'Inside', outside: 'Outside' }));
            const [optimal_load, stock_xy, tolerance] = await numbers(
                ui,
                'Adaptive load, XY stock allowance and tolerance (mm)',
                3,
                ([load, stock, tolerance]) =>
                    load > 0 && load <= tool.diameter / 2 && stock >= 0 && tolerance >= 0.01 && tolerance <= 1,
            );
            const minimum_cutting_radius =
                side === 'inside' ? await number(ui, 'Minimum cutting radius (mm, 0 to disable)', nonnegative) : 0;
            return {
                ...common,
                side,
                optimal_load,
                stock_xy,
                tolerance,
                minimum_cutting_radius,
                direction: await direction(ui),
                entry_method: 'helix',
                keep_tool_down: true,
            };
        }
        case 'drilling': {
            const cycle = await pick(
                ui,
                'Drilling cycle',
                choices({
                    G81: 'G81 · Drilling',
                    G82: 'G82 · Dwell',
                    G83: 'G83 · Peck drilling',
                    G84: 'G84 · Tapping',
                    'G1/G0': 'G1/G0 · Explicit moves',
                }),
            );
            const retract = await number(ui, 'R plane (mm)', (value) => value >= top && value <= safe);
            const cycleFields: Record<string, number> = {};
            if (cycle === 'G82' || cycle === 'G83')
                cycleFields.dwell_ms = await number(ui, 'Dwell (ms)', integer(0, 99999999));
            if (cycle === 'G83') cycleFields.peck_depth = await number(ui, 'Peck depth (mm)', positive);
            if (cycle === 'G84') cycleFields.thread_pitch = await number(ui, 'Thread pitch (mm)', positive);
            return { ...common, cycle, retract, ...cycleFields };
        }
        case 'face': {
            const [stepover, overrun, stock_z] = await numbers(
                ui,
                'Face stepover, overrun and axial stock allowance (mm)',
                3,
                ([stepover, overrun, stock]) => stepover > 0 && stepover <= tool.diameter && overrun >= 0 && stock >= 0,
            );
            return {
                ...common,
                stepover,
                overrun,
                stock_z,
                direction: await pick(ui, 'Face pass direction', choices({ zigzag: 'Zigzag', oneway: 'One way' })),
            };
        }
        case 'bore': {
            const bore_mode = await pick(ui, 'Bore mode', choices({ internal: 'Internal', external: 'External' }));
            const [bore_diameter, helix_step] = await numbers(
                ui,
                'Finished diameter and axial step per revolution (mm)',
                2,
                ([diameter, step]) =>
                    diameter > 0 && step > 0 && (bore_mode === 'external' || diameter > tool.diameter),
            );
            const radial_step =
                bore_mode === 'internal'
                    ? await number(
                          ui,
                          'Radial step (mm, 0 for no radial passes)',
                          (value) => value >= 0 && value <= tool.diameter,
                      )
                    : 0;
            return {
                ...common,
                bore_mode,
                bore_diameter,
                helix_step,
                radial_step,
                milling_direction: await pick(
                    ui,
                    'Milling direction',
                    choices({ climb: 'Climb', conventional: 'Conventional' }),
                ),
                lead_to_center: bore_mode === 'internal' && (await yesNo(ui, 'Lead to the bore centre?')),
            };
        }
        case 'threadmill': {
            const internal =
                (await pick(ui, 'Thread location', choices({ internal: 'Internal', external: 'External' }))) ===
                'internal';
            const handedness = await pick(ui, 'Thread handedness', choices({ right: 'Right hand', left: 'Left hand' }));
            const [pitch, major_diameter, minor_diameter] = await numbers(
                ui,
                'Pitch, major and minor diameters (mm)',
                3,
                ([pitch, major, minor]) =>
                    pitch > 0 && minor > 0 && major > minor && (!internal || minor > tool.diameter),
            );
            const passes = await number(ui, 'Radial passes', integer(1, 1000));
            const lead_radius = await number(ui, 'Thread lead radius (mm)', positive);
            return { ...common, internal, handedness, pitch, major_diameter, minor_diameter, passes, lead_radius };
        }
        case 'engrave':
            return {
                ...common,
                tolerance: await number(ui, 'Text outline tolerance (mm)', positive),
                direction: await direction(ui),
            };
    }
}

async function cuttingOperation(ui: RecipePrompts, drawing: DrawingInfo, name: string): Promise<CamOperation> {
    const select = await selectGeometry(ui, drawing);
    const [top, bottom, safe] = await numbers(
        ui,
        'Top Z, Bottom Z and Safe Z (mm)',
        3,
        ([top, bottom, safe]) => bottom < top && safe > top,
    );
    const [diameter, feed] = await numbers(ui, 'Kerf width (mm) and cutting feed (mm/min)', 2, (values) =>
        values.every(positive),
    );
    return {
        kind: 'cutting',
        name,
        select,
        parameters: { top, bottom, safe, diameter, feed, direction: await direction(ui) },
    };
}

export async function buildCamRecipe(ui: RecipePrompts, source: string, fanucExport = false): Promise<CamRecipe> {
    ui = { ...ui, activeFile: source };
    const { drawing, report } = await inspectDrawing(ui, source);
    if (!record(report)) throw new Error(t('MiniCAD did not return drawing information.'));
    const { machine, setup, top } = await setupFor(ui, report.setup, fanucExport);
    const availableTools = savedTools(report);
    const tools: Record<string, Tool> = {};
    const turningTools = rows(report.turning_tool_table);
    const operations: CamOperation[] = [];
    do {
        const kind =
            machine === 'turning'
                ? await pick(ui, 'Turning operation', choices(turningKinds))
                : machine === 'cutting'
                  ? 'cutting'
                  : await pick(ui, 'Milling operation', choices(millingKinds));
        const name = await enter(ui, 'Machining operation name');
        if (kind.startsWith('turn_')) {
            operations.push(await turningOperation(ui, kind as keyof typeof turningKinds, name, drawing, turningTools));
        } else if (kind === 'cutting') {
            operations.push(await cuttingOperation(ui, drawing, name));
        } else {
            const milling = kind as MillingKind;
            const select =
                milling === 'face'
                    ? undefined
                    : await selectGeometry(ui, drawing, {
                          closed: milling === 'adaptive',
                          types: milling === 'engrave' ? ['TEXT', 'MTEXT'] : undefined,
                      });
            const { key, tool } = await toolFor(ui, milling, availableTools);
            tools[key] = tool;
            operations.push({
                kind: milling,
                name,
                ...(select ? { select } : {}),
                tool: key,
                parameters: await millingParameters(ui, milling, tool, top),
            });
        }
    } while (await yesNo(ui, 'Add another machining operation?'));
    return { version: 1, ...(setup ? { setup } : {}), ...(Object.keys(tools).length ? { tools } : {}), operations };
}
