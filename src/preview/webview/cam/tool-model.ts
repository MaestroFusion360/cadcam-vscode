type Tool = import('../../../../types/protocol/preview.js').CamTool;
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

export const choiceLabels: Record<string, string> = {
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

const toolSize = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

/** Use the saved tool type, not the operation kind or a repeated default name. */
export function toolLabel(tool: Tool, text: (text: string) => string) {
    const type = tool.insert?.shape ?? tool.type;
    const kind = typeof type === 'string' ? text(choiceLabels[type] ?? type) : text('Tool');
    const diameter = tool.insert
        ? tool.insert.shape === 'drill'
            ? tool.insert.drill_diameter
            : undefined
        : tool.diameter;
    const size = typeof diameter === 'number' ? ` Ø${toolSize.format(diameter)} ${text('mm')}` : '';
    const name = tool.name.trim();
    const standard = new RegExp(`^(?:Tool|Инструмент|T)\\s*${tool.number}$`, 'i').test(name);
    return `T${tool.number} — ${kind}${size}${name && !standard ? ` — ${name}` : ''}`;
}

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
