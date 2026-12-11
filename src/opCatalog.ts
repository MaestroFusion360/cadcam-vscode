import { t } from './localization';
import { record } from './model';
import { sceneActions, SOLID_BOOLEANS, SOLID_TRANSFORM, TOPOLOGY_SELECTORS } from './minicad/sceneContract';

/**
 * Native MiniCAD contracts for the single recipe editor.
 *
 * The catalog is deliberately limited to operations documented by the
 * MiniCAD CLI: CAD recipe v1 actions and 3D scene v1 bodies. No geometry
 * algorithm, no second recipe format and no text action is introduced here.
 */

export type JsonRecord = Record<string, unknown>;
export type Point = [number, number];
export type Selection = {
    handles?: string[];
    layers?: string[];
    types?: string[];
    outer?: boolean;
    holes?: boolean;
    area?: { min?: number; max?: number };
    bounds?: { xmin: number; xmax: number; ymin: number; ymax: number };
    center?: { x: number; y: number; tolerance?: number };
};

export type FieldKind =
    | 'number'
    | 'integer'
    | 'text'
    | 'multiline'
    | 'boolean'
    | 'choice'
    | 'point'
    | 'vector'
    | 'axis'
    | 'vertices'
    | 'picks'
    | 'selection'
    | 'items'
    | 'cells'
    | 'array'
    | 'group'
    | 'tuple'
    | 'corners'
    | 'selector'
    | 'reference'
    | 'parameterMap'
    | 'primitiveParameters'
    | 'layer';

export interface FieldChoice {
    value: string;
    label: string;
}

export interface FieldDef {
    key: string;
    label: string;
    kind: FieldKind;
    required?: boolean;
    nullable?: boolean;
    default?: unknown;
    min?: number;
    exclusiveMin?: number;
    max?: number;
    step?: number;
    choices?: readonly FieldChoice[];
    count?: number;
    help?: string;
    values?: readonly number[];
    fields?: readonly FieldDef[];
    item?: FieldDef;
    empty?: boolean;
    numericText?: boolean;
}

export interface OperationDef {
    op: string;
    label: string;
    description: string;
    mode: 'create' | 'edit' | 'both';
    fields: readonly FieldDef[];
}

const layer: FieldDef = { key: 'layer', label: 'Target layer', kind: 'layer' };
const pick = (count = 2, required = true): FieldDef => ({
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

export type ScenePrimitiveId = 'box' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'prism' | 'pyramid';

export interface ScenePrimitiveDef {
    id: ScenePrimitiveId;
    label: string;
    fields: readonly FieldDef[];
}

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
const primitiveKeys = SCENE_PRIMITIVES.flatMap(({ fields }) => fields.map(({ key }) => key));

export function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

export function isPoint(value: unknown): value is Point {
    return Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
}

export function selectionOf(value: unknown): Selection | undefined {
    if (!record(value) || !Object.keys(value).length) return undefined;
    if ('handles' in value && Object.keys(value).length !== 1) return undefined;
    if (value.outer === true && value.holes === true) return undefined;
    const filters = !unknownFields(value, [
        'handles',
        'layers',
        'types',
        ...CONTOUR_SELECTION_FIELDS.map(({ key }) => key),
    ]);
    if (!filters) return undefined;
    for (const key of ['handles', 'layers', 'types']) {
        if (!(key in value)) continue;
        const names = value[key];
        if (
            !Array.isArray(names) ||
            !names.length ||
            !names.every((name) => typeof name === 'string' && name.length > 0) ||
            new Set(names).size !== names.length
        )
            return undefined;
    }
    if (CONTOUR_SELECTION_FIELDS.some((field) => validateField(value[field.key], field))) return undefined;
    for (const [key, pairs] of [
        ['area', [['min', 'max']]],
        [
            'bounds',
            [
                ['xmin', 'xmax'],
                ['ymin', 'ymax'],
            ],
        ],
    ] as const) {
        const filter = value[key];
        if (
            record(filter) &&
            pairs.some(
                ([min, max]) => isFiniteNumber(filter[min]) && isFiniteNumber(filter[max]) && filter[min] > filter[max],
            )
        )
            return undefined;
    }
    return value as Selection;
}

function unknownFields(value: JsonRecord, allowed: readonly string[]) {
    const extra = Object.keys(value).filter((key) => !allowed.includes(key));
    return extra.length ? t('Unsupported fields: {0}', extra.join(', ')) : undefined;
}

function fieldErrors(value: JsonRecord, fields: readonly FieldDef[], other: string[] = [], depth = 0) {
    const errors = fields.flatMap((field) => validateField(value[field.key], field, depth) ?? []);
    const extra = unknownFields(value, [...other, ...fields.map(({ key }) => key)]);
    if (extra) errors.push(extra);
    return errors;
}

export function validateField(value: unknown, field: FieldDef, depth = 0): string | undefined {
    const label = t(field.label);
    if (value === undefined) {
        return field.required ? `${label}: ${t('required')}` : undefined;
    }
    if (value === null && field.nullable) return undefined;
    switch (field.kind) {
        case 'number':
        case 'integer': {
            const numeric = field.numericText && typeof value === 'string' && value.trim() ? Number(value) : value;
            if (!isFiniteNumber(numeric)) return `${label}: ${t('finite number required')}`;
            if (field.kind === 'integer' && !Number.isInteger(numeric)) return `${label}: ${t('integer required')}`;
            if (field.min !== undefined && numeric < field.min) return `${label}: ${t('below {0}', field.min)}`;
            if (field.max !== undefined && numeric > field.max) return `${label}: ${t('above {0}', field.max)}`;
            if (field.exclusiveMin !== undefined && numeric <= field.exclusiveMin)
                return `${label}: ${t('above {0}', field.exclusiveMin)}`;
            if (field.values && !field.values.includes(numeric)) return `${label}: ${t('invalid choice')}`;
            return undefined;
        }
        case 'reference':
        case 'multiline':
        case 'text':
            return typeof value === 'string' && (value.trim() || field.empty || field.nullable)
                ? undefined
                : `${label}: ${t('text required')}`;
        case 'boolean':
            return typeof value === 'boolean' ? undefined : `${label}: ${t('boolean required')}`;
        case 'choice':
            return field.choices?.some((item) => item.value === value) ? undefined : `${label}: ${t('invalid choice')}`;
        case 'point': {
            const count = field.count ?? 2;
            return Array.isArray(value) && value.length === count && value.every(isFiniteNumber)
                ? undefined
                : `${label}: ${t('{0} finite values required', count)}`;
        }
        case 'vector': {
            const count = field.count ?? 3;
            return Array.isArray(value) && value.length === count && value.every(isFiniteNumber)
                ? undefined
                : `${label}: ${t('{0} finite values required', count)}`;
        }
        case 'axis': {
            if (!Array.isArray(value) || value.length !== 2 || !value.every(isPoint))
                return `${label}: ${t('two points required')}`;
            const length = Math.hypot(value[1][0] - value[0][0], value[1][1] - value[0][1]);
            return Number.isFinite(length) && length > 0 ? undefined : `${label}: ${t('two distinct points required')}`;
        }
        case 'vertices': {
            if (!Array.isArray(value) || value.length < 2) return `${label}: ${t('at least two vertices')}`;
            const valid = value.every(
                (vertex) =>
                    Array.isArray(vertex) &&
                    vertex.length === 3 &&
                    isFiniteNumber(vertex[0]) &&
                    isFiniteNumber(vertex[1]) &&
                    isFiniteNumber(vertex[2]),
            );
            return valid ? undefined : `${label}: ${t('each vertex needs X, Y and bulge')}`;
        }
        case 'picks': {
            const count = field.count ?? 2;
            if (!Array.isArray(value) || value.length !== count) return `${label}: ${t('{0} picks required', count)}`;
            const valid = value.every(
                (pick) =>
                    record(pick) &&
                    typeof pick.handle === 'string' &&
                    /^[0-9A-F]+$/i.test(pick.handle) &&
                    !unknownFields(pick, ['handle', 'point', 'segment']) &&
                    isPoint(pick.point) &&
                    (pick.segment === undefined || (Number.isInteger(pick.segment) && (pick.segment as number) >= 0)),
            );
            return valid
                ? undefined
                : `${label}: ${t('each pick needs a handle, a point and an optional segment index')}`;
        }
        case 'selection':
            return selectionOf(value) ? undefined : `${label}: ${t('Invalid selection filters.')}`;
        case 'corners':
            if (
                Array.isArray(value) &&
                value.length &&
                value.every((corner) => {
                    if (!record(corner)) return false;
                    return 'picks' in corner
                        ? !unknownFields(corner, ['picks']) && !validateField(corner.picks, pick())
                        : !unknownFields(corner, ['handle', 'point']) && !validateField([corner], pick(1));
                })
            )
                return undefined;
            return `${label}: ${t('Each corner needs a rectangle point or two edge picks.')}`;
        case 'items':
            return Array.isArray(value) &&
                value.every(
                    (item) =>
                        typeof item === 'string' ||
                        (record(item) && typeof item.catalog === 'string' && Object.keys(item).length === 1),
                )
                ? undefined
                : `${label}: ${t('Expected text or catalogue items.')}`;
        case 'cells': {
            if (!Array.isArray(value) || !value.length || value.length > 100)
                return `${label}: ${t('Use 1 to 100 rows and 1 to 50 columns.')}`;
            const width = Array.isArray(value[0]) ? value[0].length : 0;
            return width && width <= 50 && value.every((row) => Array.isArray(row) && row.length === width)
                ? undefined
                : `${label}: ${t('Use a rectangular grid with 1 to 50 columns.')}`;
        }
        case 'group':
            return record(value)
                ? fieldErrors(value, field.fields ?? []).join('; ') || undefined
                : `${label}: ${t('Expected an object.')}`;
        case 'tuple': {
            const fields = field.fields ?? [];
            if (Array.isArray(value) && value.length === fields.length)
                return (
                    fields.flatMap((member, index) => validateField(value[index], member) ?? []).join('; ') || undefined
                );
            return `${label}: ${t('{0} values required', fields.length)}`;
        }
        case 'array':
            if (!Array.isArray(value) || (field.required && !field.empty && !value.length))
                return `${label}: ${t('Expected a list of values.')}`;
            return field.item
                ? value.flatMap((item) => validateField(item, field.item!) ?? []).join('; ') || undefined
                : undefined;
        case 'selector': {
            if (depth > 32) return t('Selector nesting limit exceeded');
            if (!record(value) || typeof value.kind !== 'string' || !Object.hasOwn(TOPOLOGY_SELECTORS, value.kind))
                return t('Unknown geometry selector');
            const errors = fieldErrors(value, TOPOLOGY_SELECTORS[value.kind], ['kind'], depth + 1);
            if (
                ['top', 'bottom', 'normal', 'parallel'].includes(value.kind) &&
                Array.isArray(value.value) &&
                value.value.every((component) => component === 0)
            )
                errors.push(t('Selector axis must be nonzero.'));
            return errors.join('\n') || undefined;
        }
        case 'parameterMap':
        case 'primitiveParameters':
            return record(value) ? undefined : `${label}: ${t('Expected an object.')}`;
        case 'layer':
            return typeof value === 'string' && value.length ? undefined : `${label}: ${t('layer name required')}`;
        default:
            return undefined;
    }
}

export function validateCad(recipe: unknown): string[] {
    if (!record(recipe) || recipe.version !== 1 || !Array.isArray(recipe.actions))
        return [t('CAD recipe v1 actions required.')];
    if (!recipe.actions.length) return [t('Add at least one operation.')];
    const errors = [unknownFields(recipe, ['version', 'actions'])].filter((error): error is string => Boolean(error));
    return [...errors, ...recipe.actions.flatMap(validateCadStep)];
}

export function validateCadStep(action: unknown, index: number): string[] {
    const errors: string[] = [];
    if (!record(action) || typeof action.op !== 'string') {
        return [t('Operation {0}: {1}', index + 1, t('missing op'))];
    }
    const operation = CAD_MAP.get(action.op);
    if (!operation) {
        return [t('Operation {0}: {1}', index + 1, t('Unknown operation {0}', action.op))];
    }
    const addError = (error: string) => errors.push(t('Operation {0}: {1}', index + 1, error));
    const fields = operation.fields.map((field) =>
        action.op === 'trim' && action.mode === 'segment'
            ? field.key === 'picks'
                ? { ...field, count: 1 }
                : field.key === 'cutters'
                  ? { ...field, required: true }
                  : field
            : field,
    );
    fieldErrors(action, fields, ['op']).forEach(addError);
    if (action.op === 'trim' && 'cutters' in action && action.mode !== 'segment')
        addError(t('Cutters require segment mode.'));
    if (['fillet', 'chamfer'].includes(action.op) && 'picks' in action === 'corners' in action)
        addError(t('Choose edge picks or a list of corners.'));
    if (
        ['requirements', 'requirements_edit'].includes(action.op) &&
        (('items' in action && 'template' in action) ||
            (action.op === 'requirements' && !('items' in action || 'template' in action)))
    )
        addError(t('Choose requirements items or a template.'));
    if (action.op === 'table' || action.op === 'table_edit') validateTableLayout(action).forEach(addError);
    if (
        action.op === 'lwpolyline' &&
        Array.isArray(action.vertices) &&
        action.vertices.length >= 2 &&
        action.vertices.every(
            (vertex) => Array.isArray(vertex) && isFiniteNumber(vertex[0]) && isFiniteNumber(vertex[1]),
        )
    ) {
        const vertices = action.vertices;
        const same = (a: number[], b: number[]) => a[0] === b[0] && a[1] === b[1];
        if (vertices.slice(1).some((vertex, i) => same(vertices[i], vertex))) {
            errors.push(
                t('Operation {0}: {1}', index + 1, t('Polyline segments must have distinct consecutive vertices.')),
            );
        }
        if (action.closed === true && same(vertices[0], vertices.at(-1)!)) {
            errors.push(t('Operation {0}: {1}', index + 1, t('Closed polylines must not repeat their first vertex.')));
        }
    }
    return errors;
}

function validateTableLayout(action: JsonRecord): string[] {
    if (!Array.isArray(action.cells) || !Array.isArray(action.cells[0])) return [];
    const [rows, columns] = [action.cells.length, action.cells[0].length];
    const errors: string[] = [];
    for (const [key, count] of [
        ['row_heights', rows],
        ['column_widths', columns],
    ] as const) {
        const values = action[key];
        if (Array.isArray(values) && values.length !== count)
            errors.push(t('Table dimension overrides must match the grid size.'));
    }
    if (Array.isArray(action.merges)) {
        const occupied = new Set<number>();
        for (const merge of action.merges) {
            if (!Array.isArray(merge) || merge.length !== 4 || !merge.every(Number.isInteger)) continue;
            const [r, c, height, width] = merge as number[];
            if (
                r < 0 ||
                c < 0 ||
                height < 1 ||
                width < 1 ||
                height * width === 1 ||
                r + height > rows ||
                c + width > columns
            ) {
                errors.push(t('Invalid or overlapping merged cells.'));
                break;
            }
            const span = Array.from(
                { length: height * width },
                (_, index) => (r + Math.floor(index / width)) * columns + c + (index % width),
            );
            if (span.some((cell) => occupied.has(cell))) {
                errors.push(t('Invalid or overlapping merged cells.'));
                break;
            }
            if (
                span
                    .slice(1)
                    .some(
                        (cell) =>
                            action.cells instanceof Array &&
                            action.cells[Math.floor(cell / columns)]?.[cell % columns] !== '',
                    )
            ) {
                errors.push(t('Clear the other cells before merging.'));
                break;
            }
            span.forEach((cell) => occupied.add(cell));
        }
    }
    if (Array.isArray(action.alignments)) {
        const occupied = new Set<string>();
        for (const value of action.alignments) {
            if (!Array.isArray(value) || value.length !== 3 || !value.every(Number.isInteger)) continue;
            const [r, c] = value as number[];
            const key = `${r},${c}`;
            if (r < 0 || c < 0 || r >= rows || c >= columns || occupied.has(key)) {
                errors.push(t('Invalid cell alignment.'));
                break;
            }
            occupied.add(key);
        }
    }
    return errors;
}

function sceneActionErrors(action: JsonRecord): string[] {
    const errors: string[] = [];
    if (
        record(action.select) &&
        ('indices' in action.select === 'selector' in action.select ||
            (action.select.kind === 'vertex' && 'selector' in action.select))
    )
        errors.push(t('Choose indices or a selector. Vertices require indices.'));
    if (action.op === 'hole') {
        if ((action.through === true) === 'depth' in action) errors.push(t('Specify depth only for a blind hole.'));
        if (!('thread' in action || 'diameter' in action)) errors.push(t('Plain holes require a diameter.'));
        const kind = action.kind ?? 'simple';
        const requirements: Record<string, (string | undefined)[]> = {
            chamfer: ['chamfer_width', 'chamfer_angle'],
            counterbore: ['head_diameter', 'head_depth'],
            countersink: ['head_diameter', 'head_angle'],
        };
        if (kind === 'chamfer' && !('chamfer_width' in action))
            errors.push(t('Entry chamfer requires a chamfer width.'));
        if ((kind === 'counterbore' || kind === 'countersink') && !('head_diameter' in action))
            errors.push(t('The selected hole type requires a head diameter.'));
        if (kind === 'counterbore' && !('head_depth' in action)) errors.push(t('Counterbore requires a head depth.'));
        const permitted = typeof kind === 'string' && Object.hasOwn(requirements, kind) ? requirements[kind] : [];
        if (
            Object.values(requirements)
                .flat()
                .some((key) => key && key in action && !permitted.includes(key))
        )
            errors.push(t('Use only the dimensions of the selected hole type.'));
        for (const key of ['drill_angle', 'chamfer_angle', 'head_angle']) {
            const angle = action[key];
            if (isFiniteNumber(angle) && (angle >= 180 || angle < 0 || (angle === 0 && key !== 'drill_angle')))
                errors.push(t('{0} requires an angle below 180 degrees.', key));
        }
        if (action.through === true && 'drill_angle' in action)
            errors.push(t('Through holes do not take a drill angle.'));
    }
    if (action.op === 'chamfer' && 'size2' in action !== 'reference_face' in action)
        errors.push(t('Two-distance chamfer requires size2 and reference_face.'));
    if (action.op === 'pivot' && (action.mode === 'custom') !== 'point' in action)
        errors.push(t('Only a custom pivot takes a point.'));
    if (action.op === 'create') {
        if ('object' in action !== 'face' in action || ('face' in action && 'plane' in action))
            errors.push(t('Choose a standard plane or a face on a body.'));
        const primitive = SCENE_MAP.get(action.primitive as string);
        if (primitive && record(action.parameters)) errors.push(...fieldErrors(action.parameters, primitive.fields));
    }
    return errors;
}

export function validateScene(recipe: unknown): string[] {
    if (!record(recipe) || recipe.version !== 1 || !Array.isArray(recipe.objects))
        return [t('Scene recipe v1 objects required.')];
    if (!recipe.objects.length) return [t('Add at least one body.')];
    const errors = [unknownFields(recipe, ['version', 'objects', 'actions'])].filter((error): error is string =>
        Boolean(error),
    );
    const names = new Set<string>();
    recipe.objects.forEach((object, index) => {
        const addError = (error: string) => errors.push(t('Body {0}: {1}', index + 1, error));
        if (!record(object)) {
            addError(t('invalid object'));
            return;
        }
        const name = typeof object.name === 'string' ? object.name.trim() : '';
        if (!name) addError(t('name required'));
        else if (names.has(name)) addError(t('duplicate name'));
        const kinds = ['primitive', 'source', 'boolean'].filter((key) => key in object);
        if (kinds.length !== 1) {
            addError(t('exactly one of primitive, source or boolean is required'));
            return;
        }
        const common = ['name', 'transform', kinds[0]];
        let extra: string | undefined;
        if ('primitive' in object) {
            const primitive = SCENE_MAP.get(object.primitive as string);
            if (!primitive) addError(t('unknown primitive'));
            else
                for (const field of primitive.fields) {
                    const error = validateField(object[field.key], field);
                    if (error) addError(error);
                }
            extra = unknownFields(object, [...common, ...primitiveKeys]);
        } else if ('source' in object) {
            if (typeof object.source !== 'string' || !/\.(step|stp|stl)$/i.test(object.source)) {
                addError(t('STEP or STL source required'));
            } else if (object.assembly === true && /\.stl$/i.test(object.source)) {
                addError(t('Assembly import requires STEP.'));
            }
            if ('assembly' in object && typeof object.assembly !== 'boolean')
                addError(t('Assembly must be a boolean.'));
            extra = unknownFields(object, [...common, 'assembly']);
        } else {
            if (!SOLID_BOOLEANS.includes(object.boolean as string)) addError(t('invalid boolean operation'));
            for (const key of ['base', 'tool']) {
                const reference = object[key];
                if (typeof reference !== 'string' || !names.has(reference.trim()))
                    addError(t('{0} must reference an earlier body', key));
            }
            extra = unknownFields(object, [...common, 'base', 'tool']);
        }
        if (extra) addError(extra);
        const transformError = validateField(object.transform, SOLID_TRANSFORM);
        if (transformError) addError(transformError);
        if (name) names.add(name);
    });
    if ('actions' in recipe) {
        if (!Array.isArray(recipe.actions)) errors.push(t('Scene actions must be an array.'));
        else
            recipe.actions.forEach((action, index) => {
                const addError = (error: string) => errors.push(t('Action {0}: {1}', index + 1, error));
                if (!record(action) || typeof action.op !== 'string') {
                    addError(t('missing op'));
                    return;
                }
                const operation = SCENE_ACTION_MAP.get(action.op);
                if (!operation) {
                    addError(t('Unknown operation {0}', action.op));
                    return;
                }
                fieldErrors(action, operation.fields, ['op']).forEach(addError);
                sceneActionErrors(action).forEach(addError);
            });
    }
    return errors;
}

export function validateProfile(profile: unknown): string[] {
    if (!record(profile)) return [t('Profile parameters required.')];
    const errors: string[] = [];
    if (profile.operation !== 'extrude' && profile.operation !== 'revolve') {
        errors.push(t('The profile operation must be extrude or revolve.'));
    }
    const handles = Array.isArray(profile.handles)
        ? profile.handles
        : typeof profile.handles === 'string'
          ? profile.handles.split(/[\s,]+/).filter(Boolean)
          : [];
    if (!handles.length) errors.push(t('Select at least one profile.'));
    else if (!handles.every((handle) => typeof handle === 'string' && /^[0-9A-F]+$/i.test(handle))) {
        errors.push(t('Profile handles must be hexadecimal entity handles.'));
    }
    if (!['XY', 'XZ', 'YZ'].includes(String(profile.plane))) {
        errors.push(t('The construction plane must be XY, XZ or YZ.'));
    }
    if (profile.operation === 'extrude') {
        if (!(Number(profile.thickness) > 0)) errors.push(t('Enter a positive extrusion depth.'));
    } else {
        if (profile.axis !== 'X' && profile.axis !== 'Y') errors.push(t('The revolution axis must be X or Y.'));
        const angle = Number(profile.angle);
        if (!(angle > 0 && angle <= 360))
            errors.push(t('Enter a revolution angle greater than 0 and at most 360 degrees.'));
    }
    return errors;
}

export function normalizeCad<T>(recipe: T): T {
    if (!record(recipe) || !Array.isArray(recipe.actions)) return recipe;
    let changed = false;
    const actions = recipe.actions.map((action) => {
        if (!record(action) || action.op !== 'lwpolyline' || !Array.isArray(action.vertices)) return action;
        if (!action.vertices.some((vertex) => isPoint(vertex))) return action;
        changed = true;
        return { ...action, vertices: action.vertices.map((vertex) => (isPoint(vertex) ? [...vertex, 0] : vertex)) };
    });
    return changed ? { ...recipe, actions } : recipe;
}

export function publicCatalog() {
    return {
        operations: CAD_OPERATIONS,
        primitives: SCENE_PRIMITIVES,
        sceneActions: SCENE_ACTIONS,
        transform: SOLID_TRANSFORM,
        contourFields: CONTOUR_SELECTION_FIELDS,
        topologySelectors: TOPOLOGY_SELECTORS,
    };
}
