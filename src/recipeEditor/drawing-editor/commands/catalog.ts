/** @type {[string, [string, string][]][]} */
export const TOOL_GROUPS: [string, [string, string][]][] = [
    [
        'Draw',
        [
            ['Line', 'line_2p'],
            ['Horizontal', 'line_horizontal'],
            ['Vertical', 'line_vertical'],
            ['Parallel line', 'line_parallel_p'],
            ['Perpendicular line', 'line_perpendicular'],
            ['Tangent line', 'line_tangent_pc'],
            ['Polyline', 'polylines_polyline'],
            ['Rectangle', 'line_rectangle'],
            ['Rectangle from center', 'line_rectangle_cen'],
            ['Regular polygon', 'line_polygon_cen_cor'],
            ['Circle', 'circle_center_radius'],
            ['Circle 2 points', 'circle_2_points'],
            ['Circle 3 points', 'circle_3_points'],
            ['Arc 3 points', 'arc_3_points'],
            ['Arc 2 points + R', 'arc_2_points_radius'],
            ['Arc angles', 'arc_center_point_angle'],
            ['Ellipse', 'ellipse_center_3_points'],
            ['Spline', 'spline_points'],
            ['Point', 'points'],
        ],
    ],
    [
        'Modify',
        [
            ['Move', 'move_copy'],
            ['Rotate', 'rotate'],
            ['Scale', 'scale'],
            ['Mirror', 'mirror'],
            ['Offset', 'offset'],
            ['Trim', 'trim'],
            ['Extend', 'extend'],
            ['Trim segment', 'break_out_trim'],
            ['Break element', 'split'],
            ['Join', 'merge'],
            ['Fillet', 'fillet'],
            ['Chamfer', 'bevel'],
            ['Rectangular Array', 'array-rectangular'],
            ['Circular Array', 'array-circular'],
            ['Delete', 'delete'],
        ],
    ],
    [
        'Annotations',
        [
            ['Surface Finish', 'Ra'],
            ['Datum', 'datum'],
            ['Geometric Tolerance', 'tolerance'],
            ['Text', 'text'],
            ['Hatch', 'hatch'],
            ['Dimension', 'dim_horizontal'],
            ['Linear dimension', 'dim_aligned'],
            ['Aligned dimension', 'dim_aligned'],
            ['Horizontal dimension', 'dim_horizontal'],
            ['Vertical dimension', 'dim_vertical'],
            ['Diameter dimension', 'dim_diameter'],
            ['Radius dimension', 'dim_radius'],
            ['Angular dimension', 'dim_angle'],
            ['Three-point dimension', 'dim_angle_points'],
            ['Center lines', 'snap_center'],
            ['Detail', 'detail'],
            ['View', 'view'],
            ['Section', 'section'],
            ['Thread', 'thread'],
            ['Position', 'position'],
            ['Leader', 'arrow'],
            ['Measure', 'distance_point_to_point'],
        ],
    ],
];

export const LINE_MODES = ['Line', 'Horizontal', 'Vertical', 'Parallel line', 'Perpendicular line', 'Tangent line'];

export const DRAW_COMMANDS = new Set(TOOL_GROUPS[0][1].map(([name]) => name));

/** @type {ReadonlyMap<string, import('../types.js').SymbolFamily>} */
export const SYMBOL_COMMANDS: ReadonlyMap<string, import('../types.js').SymbolFamily> = new Map([
    ['Surface Finish', 'surface'],
    ['Datum', 'datum'],
    ['Geometric Tolerance', 'gdt'],
]);

export const TRANSFORM_COMMANDS = new Set(['Move', 'Rotate', 'Scale', 'Mirror', 'Rectangular Array', 'Circular Array']);

export const TRIPLE_POINT_COMMANDS = new Set([
    'Circle 3 points',
    'Arc 3 points',
    'Ellipse',
    'Dimension',
    'Horizontal dimension',
    'Vertical dimension',
]);

export const VARIABLE_POINT_COMMANDS = new Set(['Polyline', 'Spline']);

export const ARRAY_COMMANDS = new Set(['Rectangular Array', 'Circular Array']);
