import type { FieldChoice, FieldDef, OperationDef, ScenePrimitiveDef } from './opCatalogTypes';
import { sceneActions } from './minicad/sceneContract';
const layer: FieldDef = { key: 'layer', label: 'Target layer', kind: 'layer' };
export const pick = (count = 2, required = true): FieldDef => ({
    key: 'picks',
    label: 'Edges',
    kind: 'picks',
    required,
    count,
    help: 'Handle and a point on the kept edge. A polyline pick also needs its segment index.',
});
const choice = (value: string, label = value): FieldChoice => ({ value, label });
const quantity = (key: string, label: string, numericText = false): FieldDef => ({
    key,
    label,
    kind: 'number',
    exclusiveMin: 0,
    numericText,
});
const items: FieldDef = { key: 'items', label: 'Requirements items', kind: 'items' };
const requirementFields: FieldDef[] = [
    items,
    {
        key: 'template',
        label: 'Requirements template',
        kind: 'group',
        fields: [
            { key: 'version', label: 'Version', kind: 'integer', required: true, default: 1, values: [1] },
            { ...items, required: true },
            { ...quantity('width', 'Width (mm)'), required: true },
        ],
    },
    { key: 'origin', label: 'Origin', kind: 'point', help: 'Leave unset for automatic placement on creation.' },
    quantity('width', 'Width (mm)'),
    quantity('scale', 'Text scale'),
    { key: 'language', label: 'Language', kind: 'choice', choices: ['en', 'ru'].map((value) => choice(value)) },
];
const dimensionOverrides = (key: string, label: string): FieldDef => ({
    key,
    label,
    kind: 'array',
    item: { ...quantity('dimension', 'Size (mm)', true), required: true, nullable: true },
    help: 'Use the default size for any row or column without an override.',
});
const tableFields: FieldDef[] = [
    { key: 'cells', label: 'Cells', kind: 'cells' },
    quantity('height', 'Text height (mm)', true),
    quantity('column_width', 'Default column width (mm)', true),
    quantity('row_height', 'Default row height (mm)', true),
    dimensionOverrides('column_widths', 'Column widths'),
    dimensionOverrides('row_heights', 'Row heights'),
    ...(['merges', 'alignments'] as const).map((key): FieldDef => ({
        key,
        label: key === 'merges' ? 'Merged cells' : 'Cell alignments',
        kind: 'array',
        empty: true,
        item: {
            key: 'cell',
            label: 'Cell',
            kind: 'tuple',
            fields: [
                { key: 'row', label: 'Row index', kind: 'integer', min: 0, required: true, default: 0 },
                { key: 'column', label: 'Column index', kind: 'integer', min: 0, required: true, default: 0 },
                ...(key === 'merges'
                    ? [
                          {
                              key: 'rows',
                              label: 'Rows spanned',
                              kind: 'integer' as const,
                              min: 1,
                              required: true,
                              default: 1,
                          },
                          {
                              key: 'columns',
                              label: 'Columns spanned',
                              kind: 'integer' as const,
                              min: 1,
                              required: true,
                              default: 2,
                          },
                      ]
                    : [
                          {
                              key: 'alignment',
                              label: 'Alignment (DXF 1–9)',
                              kind: 'integer' as const,
                              min: 1,
                              max: 9,
                              required: true,
                              default: 5,
                          },
                      ]),
            ],
        },
    })),
];
export const LINEWEIGHTS = [
    -3, -2, -1, 0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211,
];
export const HATCH_PATTERNS = [
    'gost_metal',
    'gost_non-metal',
    'gost_stone',
    'gost_ceramics',
    'gost_concrete',
    'gost_glass',
    'gost_liquid',
    'gost_ground',
    'gost_ground1',
    'gost_artificial_stone',
    'gost_ferroconcrete',
    'gost_ferroconcrete1',
    'gost_wood1',
    'gost_sand',
    'gost_wood',
];
const hatchFields: FieldDef[] = [
    { key: 'pattern', label: 'Pattern', kind: 'choice', choices: HATCH_PATTERNS.map((value) => choice(value)) },
    quantity('scale', 'Pattern scale'),
    { key: 'angle', label: 'Angle (degrees)', kind: 'number' },
    { key: 'solid', label: 'Solid fill', kind: 'boolean' },
];
const corners: FieldDef = { key: 'corners', label: 'Corners', kind: 'corners' };

export const CONTOUR_SELECTION_FIELDS: FieldDef[] = [
    { key: 'outer', label: 'Outer profiles', kind: 'boolean' },
    { key: 'holes', label: 'Nested holes', kind: 'boolean' },
    {
        key: 'area',
        label: 'Area (mm²)',
        kind: 'group',
        empty: true,
        fields: [
            { key: 'min', label: 'Minimum', kind: 'number' },
            { key: 'max', label: 'Maximum', kind: 'number' },
        ],
    },
    {
        key: 'bounds',
        label: 'Bounds (mm)',
        kind: 'group',
        fields: ['xmin', 'xmax', 'ymin', 'ymax'].map((key) => ({ key, label: key, kind: 'number', required: true })),
    },
    {
        key: 'center',
        label: 'Centre (mm)',
        kind: 'group',
        fields: [
            { key: 'x', label: 'X', kind: 'number', required: true },
            { key: 'y', label: 'Y', kind: 'number', required: true },
            { key: 'tolerance', label: 'Tolerance (mm)', kind: 'number', min: 0 },
        ],
    },
];

export const CAM_OPERATION_KINDS = [
    'contour',
    'pocket',
    'adaptive',
    'engrave',
    'cutting',
    'drilling',
    'face',
    'bore',
    'threadmill',
] as const;

export const CAD_OPERATIONS: readonly OperationDef[] = [
    {
        op: 'line',
        label: 'Line',
        description: 'Line segment between two points.',
        mode: 'both',
        fields: [
            { key: 'start', label: 'Start point', kind: 'point', required: true, default: [0, 0] },
            { key: 'end', label: 'End point', kind: 'point', required: true, default: [100, 0] },
            layer,
        ],
    },
    {
        op: 'circle',
        label: 'Circle',
        description: 'Circle from a centre and a positive radius.',
        mode: 'both',
        fields: [
            { key: 'center', label: 'Centre', kind: 'point', required: true, default: [0, 0] },
            {
                key: 'radius',
                label: 'Radius',
                kind: 'number',
                required: true,
                exclusiveMin: 0,
                step: 0.01,
                default: 25,
            },
            layer,
        ],
    },
    {
        op: 'dimension',
        label: 'Dimension',
        description:
            'Native editable dimension with measured geometry, placement, symbol and explicit tolerance or ISO fit.',
        mode: 'both',
        fields: [
            {
                key: 'kind',
                label: 'Dimension type',
                kind: 'choice',
                required: true,
                choices: ['horizontal', 'vertical', 'aligned', 'angular', 'radius', 'diameter'].map((value) =>
                    choice(value),
                ),
            },
            { key: 'location', label: 'Dimension line location', kind: 'point', required: true },
            {
                key: 'points',
                label: 'Measured points',
                kind: 'array',
                item: { key: 'point', label: 'Point', kind: 'point', required: true },
                help: 'Two points for a linear dimension, three (vertex, first ray, second ray) for angular. Omit for radial dimensions.',
            },
            {
                key: 'select',
                label: 'Circle or arc',
                kind: 'selection',
                help: 'Required only for radius/diameter; select exactly one source entity, e.g. {"types":["CIRCLE"],"layers":["HOLES"]}.',
            },
            { key: 'source_index', label: 'Polyline arc segment index', kind: 'integer', min: 0 },
            {
                key: 'symbol',
                label: 'Dimension symbol',
                kind: 'text',
                empty: true,
                help: 'Use □ for square, %%c for diameter, R for radius. Omit for the native default.',
            },
            {
                key: 'fit',
                label: 'ISO tolerance grade',
                kind: 'text',
                help: 'For example H7; deviations are calculated from the measured size. Do not combine with tolerance.',
            },
            {
                key: 'tolerance',
                label: 'Explicit tolerance',
                kind: 'group',
                fields: [
                    {
                        key: 'format',
                        label: 'Tolerance format',
                        kind: 'choice',
                        required: true,
                        choices: ['symmetric', 'deviations', 'limits'].map((value) => choice(value)),
                    },
                    { key: 'upper', label: 'Upper deviation', kind: 'number', required: true },
                    {
                        key: 'lower',
                        label: 'Lower deviation',
                        kind: 'number',
                        help: 'Optional for symmetric (negative of upper), required otherwise.',
                    },
                ],
            },
            quantity('height', 'Text height (mm)'),
            quantity('arrow_size', 'Arrow size (mm)'),
            {
                key: 'placement',
                label: 'Arrow placement',
                kind: 'choice',
                choices: ['auto', 'inside', 'outside'].map((value) => choice(value)),
            },
            { key: 'show_fit', label: 'Show fit grade', kind: 'boolean' },
            layer,
        ],
    },
    {
        op: 'arc',
        label: 'Arc',
        description: 'Circular arc with a signed sweep.',
        mode: 'both',
        fields: [
            { key: 'center', label: 'Centre', kind: 'point', required: true, default: [0, 0] },
            {
                key: 'radius',
                label: 'Radius',
                kind: 'number',
                required: true,
                exclusiveMin: 0,
                step: 0.01,
                default: 25,
            },
            {
                key: 'start_angle',
                label: 'Start angle (degrees)',
                kind: 'number',
                required: true,
                step: 0.01,
                default: 0,
            },
            {
                key: 'sweep',
                label: 'Signed sweep (degrees)',
                kind: 'number',
                required: true,
                step: 0.01,
                default: 90,
            },
            layer,
        ],
    },
    {
        op: 'rectangle',
        label: 'Rectangle',
        description: 'Axis-aligned rectangle from two opposite corners.',
        mode: 'both',
        fields: [
            { key: 'start', label: 'First corner', kind: 'point', required: true, default: [0, 0] },
            { key: 'end', label: 'Opposite corner', kind: 'point', required: true, default: [70, 50] },
            layer,
        ],
    },
    {
        op: 'lwpolyline',
        label: 'Polyline',
        description: 'Lightweight polyline with exact bulge arc segments.',
        mode: 'both',
        fields: [
            { key: 'vertices', label: 'Vertices', kind: 'vertices', required: true },
            { key: 'closed', label: 'Closed', kind: 'boolean', required: true, default: false },
            layer,
        ],
    },
    {
        op: 'layer',
        label: 'Layer',
        description: 'Create or configure a layer.',
        mode: 'both',
        fields: [
            { key: 'name', label: 'Layer name', kind: 'text', required: true },
            { key: 'color', label: 'DXF colour (ACI 1–255)', kind: 'integer', min: 1, max: 255 },
            { key: 'lineweight', label: 'Lineweight', kind: 'integer', values: LINEWEIGHTS },
            { key: 'linetype', label: 'Existing linetype', kind: 'text', empty: true },
            { key: 'visible', label: 'Visible', kind: 'boolean' },
            { key: 'locked', label: 'Locked', kind: 'boolean' },
        ],
    },
    {
        op: 'fastener',
        label: 'Standard fastener',
        description: 'Native editable fastener symbol from the built-in catalogue.',
        mode: 'both',
        fields: [
            { key: 'standard', label: 'Standard', kind: 'text', required: true },
            { key: 'size', label: 'Size', kind: 'text', required: true },
            quantity('length', 'Length (mm)'),
            quantity('pitch', 'Thread pitch (mm)'),
            quantity('engagement_pitch', 'Engagement pitch (mm)'),
            { key: 'execution', label: 'Execution', kind: 'integer', min: 1 },
            { key: 'x', label: 'X', kind: 'number' },
            { key: 'y', label: 'Y', kind: 'number' },
            { key: 'rotation', label: 'Rotation (degrees)', kind: 'number' },
            {
                key: 'representation',
                label: 'Views',
                kind: 'choice',
                choices: ['front', 'side', 'both'].map((value) => choice(value)),
            },
            layer,
        ],
    },
    {
        op: 'requirements',
        label: 'Technical requirements',
        description: 'Native technical requirements text block.',
        mode: 'both',
        fields: [...requirementFields, layer],
    },
    {
        op: 'table',
        label: 'Table',
        description: 'Native editable table.',
        mode: 'both',
        fields: [
            { ...tableFields[0], required: true },
            ...tableFields.slice(1),
            { key: 'x', label: 'X', kind: 'number', numericText: true },
            { key: 'y', label: 'Y', kind: 'number', numericText: true },
            { key: 'rotation', label: 'Rotation (degrees)', kind: 'number', numericText: true },
            layer,
        ],
    },
    {
        op: 'requirements_edit',
        label: 'Edit technical requirements',
        description: 'Edit the contents and placement of one requirements block.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Requirements block', kind: 'selection', required: true },
            ...requirementFields,
        ],
    },
    {
        op: 'table_edit',
        label: 'Edit table',
        description: 'Edit the cells or formatting of one table.',
        mode: 'both',
        fields: [{ key: 'select', label: 'Table', kind: 'selection', required: true }, ...tableFields],
    },
    {
        op: 'hatch',
        label: 'Hatch',
        description: 'Hatch selected boundaries and islands or a region picked by point.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Boundaries and islands', kind: 'selection', required: true },
            {
                key: 'point',
                label: 'Point inside region',
                kind: 'point',
                help: 'Leave unset to use selected closed contours.',
            },
            ...hatchFields,
            layer,
        ],
    },
    {
        op: 'hatch_edit',
        label: 'Edit hatch',
        description: 'Change the appearance of an existing hatch.',
        mode: 'both',
        fields: [{ key: 'select', label: 'Hatch', kind: 'selection', required: true }, ...hatchFields],
    },
    {
        op: 'text_edit',
        label: 'Edit text',
        description: 'Change an existing TEXT or MTEXT annotation.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Text entity', kind: 'selection', required: true },
            { key: 'text', label: 'Text content', kind: 'multiline', required: true },
        ],
    },
    {
        op: 'move',
        label: 'Move',
        description: 'Move or copy selected geometry.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Geometry', kind: 'selection', required: true },
            { key: 'delta', label: 'Displacement', kind: 'point', required: true, default: [10, 0] },
            { key: 'copy', label: 'Keep the original', kind: 'boolean', default: false },
            layer,
        ],
    },
    {
        op: 'rotate',
        label: 'Rotate',
        description: 'Rotate selected geometry about a centre.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Geometry', kind: 'selection', required: true },
            { key: 'center', label: 'Centre', kind: 'point', required: true, default: [0, 0] },
            { key: 'angle', label: 'Angle (degrees)', kind: 'number', required: true, default: 90 },
            { key: 'copy', label: 'Keep the original', kind: 'boolean', default: false },
            layer,
        ],
    },
    {
        op: 'scale',
        label: 'Scale',
        description: 'Scale selected geometry about a centre.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Geometry', kind: 'selection', required: true },
            { key: 'center', label: 'Centre', kind: 'point', required: true, default: [0, 0] },
            { key: 'factor', label: 'Scale factor', kind: 'number', required: true, exclusiveMin: 0, default: 2 },
            { key: 'copy', label: 'Keep the original', kind: 'boolean', default: false },
            layer,
        ],
    },
    {
        op: 'mirror',
        label: 'Mirror',
        description: 'Mirror selected geometry across an axis.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Geometry', kind: 'selection', required: true },
            { key: 'axis', label: 'Mirror axis', kind: 'axis', required: true },
            { key: 'copy', label: 'Keep the original', kind: 'boolean', default: false },
            layer,
        ],
    },
    {
        op: 'offset',
        label: 'Offset',
        description: 'Offset selected contours or curves.',
        mode: 'both',
        fields: [
            { key: 'select', label: 'Geometry', kind: 'selection', required: true },
            { key: 'distance', label: 'Offset distance', kind: 'number', required: true, exclusiveMin: 0, default: 2 },
            {
                key: 'side',
                label: 'Side',
                kind: 'choice',
                required: true,
                choices: [choice('left'), choice('right'), choice('inside'), choice('outside')],
                default: 'left',
            },
            {
                key: 'method',
                label: 'Method',
                kind: 'choice',
                choices: [choice('contour'), choice('curve')],
                default: 'contour',
            },
            {
                key: 'corner',
                label: 'Corner',
                kind: 'choice',
                choices: [choice('round'), choice('cut')],
                default: 'round',
            },
            { key: 'keep_degenerate', label: 'Keep degenerate results', kind: 'boolean', default: false },
            { key: 'replace', label: 'Replace originals', kind: 'boolean', default: false },
            layer,
        ],
    },
    {
        op: 'trim',
        label: 'Trim',
        description: 'Trim edges or remove a polyline segment.',
        mode: 'both',
        fields: [
            {
                key: 'mode',
                label: 'Mode',
                kind: 'choice',
                choices: [choice('first'), choice('both'), choice('segment')],
                default: 'first',
            },
            pick(),
            { key: 'cutters', label: 'Cutters (segment mode)', kind: 'selection' },
            layer,
        ],
    },
    {
        op: 'fillet',
        label: 'Fillet',
        description: 'Round the corner between two edges.',
        mode: 'both',
        fields: [
            pick(2, false),
            corners,
            layer,
            { key: 'radius', label: 'Fillet radius', kind: 'number', required: true, exclusiveMin: 0, default: 1 },
        ],
    },
    {
        op: 'chamfer',
        label: 'Chamfer',
        description: 'Bevel the corner between two edges.',
        mode: 'both',
        fields: [
            pick(2, false),
            corners,
            layer,
            { key: 'distance', label: 'Chamfer distance', kind: 'number', required: true, exclusiveMin: 0, default: 1 },
        ],
    },
    {
        op: 'join',
        label: 'Join',
        description: 'Join selected geometry.',
        mode: 'both',
        fields: [{ key: 'select', label: 'Geometry', kind: 'selection', required: true }, layer],
    },
    {
        op: 'delete',
        label: 'Delete',
        description: 'Delete selected geometry.',
        mode: 'both',
        fields: [{ key: 'select', label: 'Geometry', kind: 'selection', required: true }],
    },
] as const;

export const CAD_MAP: ReadonlyMap<string, OperationDef> = new Map(
    CAD_OPERATIONS.map((operation) => [operation.op, operation]),
);

export const SCENE_PRIMITIVES: readonly ScenePrimitiveDef[] = [
    {
        id: 'box',
        label: 'Box',
        fields: [{ key: 'size', label: 'Size (X, Y, signed Z)', kind: 'vector', count: 3, default: [70, 50, 10] }],
    },
    {
        id: 'cylinder',
        label: 'Cylinder',
        fields: [
            { key: 'radius', label: 'Radius', kind: 'number', exclusiveMin: 0, default: 20 },
            { key: 'height', label: 'Signed height', kind: 'number', default: 40 },
        ],
    },
    {
        id: 'sphere',
        label: 'Sphere',
        fields: [{ key: 'radius', label: 'Radius', kind: 'number', exclusiveMin: 0, default: 20 }],
    },
    {
        id: 'cone',
        label: 'Cone',
        fields: [
            { key: 'radius', label: 'Base radius', kind: 'number', min: 0, default: 20 },
            { key: 'top_radius', label: 'Top radius', kind: 'number', min: 0, default: 0 },
            { key: 'height', label: 'Signed height', kind: 'number', default: 40 },
        ],
    },
    {
        id: 'torus',
        label: 'Torus',
        fields: [
            { key: 'major_radius', label: 'Major radius', kind: 'number', exclusiveMin: 0, default: 25 },
            { key: 'minor_radius', label: 'Minor radius', kind: 'number', exclusiveMin: 0, default: 5 },
        ],
    },
    {
        id: 'prism',
        label: 'Prism',
        fields: [
            { key: 'sides', label: 'Sides (3–128)', kind: 'integer', min: 3, max: 128, default: 6 },
            { key: 'radius', label: 'Radius', kind: 'number', exclusiveMin: 0, default: 20 },
            { key: 'height', label: 'Signed height', kind: 'number', default: 40 },
        ],
    },
    {
        id: 'pyramid',
        label: 'Pyramid',
        fields: [
            { key: 'sides', label: 'Sides (3–128)', kind: 'integer', min: 3, max: 128, default: 4 },
            { key: 'radius', label: 'Base radius', kind: 'number', exclusiveMin: 0, default: 20 },
            { key: 'top_radius', label: 'Top radius', kind: 'number', min: 0, default: 0 },
            { key: 'height', label: 'Signed height', kind: 'number', default: 40 },
        ],
    },
] as const;

export const SCENE_MAP: ReadonlyMap<string, ScenePrimitiveDef> = new Map(
    SCENE_PRIMITIVES.map((primitive) => [primitive.id, primitive]),
);

export const SCENE_ACTIONS = sceneActions(SCENE_PRIMITIVES.map(({ id }) => id));
export const SCENE_ACTION_MAP = new Map(SCENE_ACTIONS.map((operation) => [operation.op, operation]));
