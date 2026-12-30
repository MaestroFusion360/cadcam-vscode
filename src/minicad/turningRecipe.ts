import { t } from '../core/localization';
import { record } from '../core/model';
import type { CamOperation } from './camRecipe';
import {
    RecipePrompts,
    choices,
    integer,
    nonnegative,
    number,
    numbers,
    pick,
    positive,
    textValue,
    yesNo,
} from './recipePrompts';
import { DrawingInfo, selectGeometry } from './selection';

export const turningKinds = {
    turn_face: 'Lathe facing',
    turn_rough: 'Lathe roughing',
    turn_finish: 'Lathe finishing',
    turn_groove: 'Lathe grooving',
    turn_bore: 'Lathe boring',
    turn_thread: 'Lathe threading',
    turn_drilling: 'Lathe drilling',
} as const;
type Kind = keyof typeof turningKinds;
type ToolRecord = Record<string, unknown>;

function matches(kind: Kind, insert: ToolRecord) {
    if (kind === 'turn_drilling') return insert.shape === 'drill';
    if (kind === 'turn_groove') return insert.shape === 'groove';
    if (kind === 'turn_thread') return insert.shape === 'thread';
    if (kind === 'turn_face' && insert.application !== 'od') return false;
    if (kind === 'turn_bore' && insert.application !== 'id') return false;
    return ['diamond_80', 'diamond_35'].includes(String(insert.shape));
}

function orientations(kind: Kind, application: string) {
    if (kind === 'turn_thread') return application === 'id' ? ['6'] : ['8'];
    const normal = application === 'id' ? '2' : '3';
    if (kind === 'turn_finish') return [normal, application === 'id' ? '1' : '4'];
    if (kind === 'turn_groove' && application === 'face') return ['3'];
    return [normal];
}

async function insertFor(ui: RecipePrompts, kind: Kind, tools: ToolRecord[]) {
    const saved = tools.filter((item) => record(item.insert) && matches(kind, item.insert));
    const key = await pick(ui, 'Turning tool', [
        ...saved.map(({ number, name, insert }) => ({
            value: String(number),
            label: t('T{0} · {1}', String(number), textValue(name)),
            description: record(insert) ? textValue(insert.shape) : '',
        })),
        { value: '', label: t('Define a turning tool') },
    ]);
    if (key) return { insert: { number: Number(key) } };
    const toolNumber = await number(
        ui,
        'Turning tool number (1–99)',
        (value) => integer(1, 99)(value) && !tools.some(({ number }) => number === value),
        'Enter an unused tool number.',
    );
    const application =
        kind === 'turn_bore' || kind === 'turn_drilling'
            ? 'id'
            : kind === 'turn_face'
              ? 'od'
              : await pick(
                    ui,
                    'Turning application',
                    choices({
                        od: 'External diameter',
                        id: 'Internal diameter',
                        ...(kind === 'turn_groove' ? { face: 'Face groove' } : {}),
                    }),
                );
    const shape =
        kind === 'turn_drilling'
            ? 'drill'
            : kind === 'turn_thread'
              ? 'thread'
              : kind === 'turn_groove'
                ? 'groove'
                : await pick(ui, 'Insert shape', choices({ diamond_80: '80° diamond', diamond_35: '35° diamond' }));
    const offered = orientations(kind, application);
    const orientation = Number(
        await pick(
            ui,
            'Insert tip orientation',
            offered.map((value) => ({ value, label: value })),
        ),
    );
    const insert: ToolRecord = { number: toolNumber, application, shape, orientation };
    if (shape === 'drill') {
        [insert.drill_diameter, insert.insert_length] = await numbers(
            ui,
            'Axial drill diameter and usable length (mm)',
            2,
            (values) => values.every(positive),
        );
    } else {
        insert.insert_length = await number(ui, 'Insert length (mm)', positive);
        if (shape === 'groove') {
            [insert.groove_width, insert.nose_radius] = await numbers(
                ui,
                'Groove width and insert nose radius (mm)',
                2,
                ([width, radius]) => width > 0 && radius >= 0 && 2 * radius <= width,
            );
        } else {
            insert.nose_radius = await number(ui, 'Insert nose radius (mm)', positive);
        }
    }
    const spindle_direction = await pick(
        ui,
        'Spindle direction',
        choices({ cw: 'Clockwise', ccw: 'Counterclockwise' }),
    );
    tools.push({ number: toolNumber, name: t('New tool'), insert });
    return { insert, spindle_direction };
}

export async function turningOperation(
    ui: RecipePrompts,
    kind: Kind,
    name: string,
    drawing: DrawingInfo,
    tools: ToolRecord[],
): Promise<CamOperation> {
    const select = kind === 'turn_face' || kind === 'turn_drilling' ? undefined : await selectGeometry(ui, drawing);
    const { insert, spindle_direction } = await insertFor(ui, kind, tools);
    const spindle_mode =
        kind === 'turn_thread' || kind === 'turn_drilling'
            ? 'G97'
            : await pick(ui, 'Spindle mode', choices({ G97: 'G97 · rpm', G96: 'G96 · constant surface speed' }));
    const feed_mode =
        kind === 'turn_thread'
            ? 'G99'
            : await pick(ui, 'Feed mode', choices({ G99: 'G99 · mm/rev', G98: 'G98 · mm/min' }));
    const speed = await number(ui, spindle_mode === 'G97' ? 'Spindle speed (rpm)' : 'Surface speed (m/min)', positive);
    const feed = await number(
        ui,
        kind === 'turn_thread' ? 'Thread pitch (mm)' : feed_mode === 'G99' ? 'Feed (mm/rev)' : 'Feed (mm/min)',
        positive,
    );
    const clearance = await number(ui, 'Approach clearance (mm)', positive);
    const parameters: ToolRecord = {
        spindle_mode,
        feed_mode,
        speed,
        feed,
        clearance,
        coolant: await yesNo(ui, 'Use coolant?'),
        ...(spindle_direction ? { spindle_direction } : {}),
    };
    if (spindle_mode === 'G96') parameters.max_rpm = await number(ui, 'Maximum spindle speed (rpm)', positive);
    switch (kind) {
        case 'turn_drilling':
            [parameters.drill_depth, parameters.peck_depth] = await numbers(
                ui,
                'Axial depth and peck depth (mm, 0 for no peck)',
                2,
                ([depth, peck]) => depth > 0 && peck >= 0,
            );
            break;
        case 'turn_thread':
            [parameters.thread_start_z, parameters.thread_end_z] = await numbers(
                ui,
                'Thread start and end Z (mm)',
                2,
                ([start, end]) => start > end,
            );
            [parameters.thread_depth, parameters.thread_first_depth, parameters.thread_min_depth] = await numbers(
                ui,
                'Total, first and minimum radial thread depth (mm)',
                3,
                ([total, first, min]) => total >= first && first >= min && min > 0,
            );
            parameters.thread_finish_passes = await number(ui, 'Thread finish passes (1–99)', integer(1, 99));
            break;
        case 'turn_face':
            parameters.face_z = await number(ui, 'Facing target Z (mm)');
            parameters.radial_step = await number(ui, 'Axial pass depth (mm)', positive);
            break;
        default:
            if (kind !== 'turn_finish') parameters.radial_step = await number(ui, 'Radial pass depth (mm)', positive);
            [parameters.allowance, parameters.axial_allowance] = await numbers(
                ui,
                'Radial and axial stock allowance (mm)',
                2,
                (values) => values.every(nonnegative),
            );
            if (kind === 'turn_rough') {
                parameters.rough_direction = await pick(
                    ui,
                    'Roughing passes',
                    choices({ z: 'Axial (Z)', x: 'Radial (X, external only)' }),
                );
                parameters.finish_rough = await yesNo(ui, 'Include final roughing pass?');
            }
            if (kind === 'turn_bore') parameters.finish_bore = await yesNo(ui, 'Include a finishing bore pass?');
            if (kind === 'turn_finish')
                parameters.reverse_finish = await yesNo(ui, 'Finish from the rear towards the front?');
    }
    return { kind, name, insert, parameters, ...(select ? { select } : {}) };
}
