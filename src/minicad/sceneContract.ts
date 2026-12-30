import type { FieldDef, OperationDef } from '../catalog/opCatalog';

const field = (key: string, label: string, kind: FieldDef['kind'], extras?: Partial<FieldDef>): FieldDef => ({
    key,
    label,
    kind,
    ...extras,
});
const choices = (key: string, label: string, values: readonly string[], required = false) =>
    field(key, label, 'choice', { required, choices: values.map((value) => ({ value, label: value })) });
const number = (key: string, label: string, required = false) => field(key, label, 'number', { required });
const positive = (key: string, label: string, required = false) =>
    field(key, label, 'number', { required, exclusiveMin: 0 });
const index = (key: string, label: string, required = false, min = 1) =>
    field(key, label, 'integer', { required, min });
const vector = (key: string, label: string, count = 3, required = false) =>
    field(key, label, 'vector', { count, required });
const object = field('object', 'Body', 'reference', { required: true });
const name = field('name', 'Name', 'text');
const axis = choices('axis', 'Axis', ['X', 'Y', 'Z'], true);
const plane = choices('plane', 'Construction plane', ['XY', 'XZ', 'YZ']);
const angle = number('angle', 'Angle (degrees)');
const offset = number('offset', 'Offset (mm)', true);
const point = vector('point', 'Position (X, Y, Z)');
const face = index('face', 'Face index');
const indices = field('indices', 'Indices', 'array', { required: true, item: index('index', 'Index', true) });
const tolerance = positive('tolerance', 'Tolerance');
const compositeFields = [
    field('left', 'Left selector', 'selector', { required: true }),
    field('right', 'Right selector', 'selector', { required: true }),
];
const selectorFields = (value?: FieldDef) => (value ? [value, tolerance] : [tolerance]);
export const TOPOLOGY_SELECTORS: Readonly<Record<string, readonly FieldDef[]>> = {
    radius: selectorFields(positive('value', 'Radius (mm)', true)),
    length: selectorFields(positive('value', 'Length (mm)', true)),
    area: selectorFields(positive('value', 'Area (mm²)', true)),
    top: selectorFields(vector('value', 'Axis')),
    bottom: selectorFields(vector('value', 'Axis')),
    parallel: selectorFields(vector('value', 'Axis', 3, true)),
    nearest: selectorFields(vector('value', 'Position (X, Y, Z)', 3, true)),
    normal: selectorFields(vector('value', 'Normal', 3, true)),
    adjacent: selectorFields({ ...indices, key: 'value', label: 'Face indices' }),
    common_edges: selectorFields({ ...indices, key: 'value', label: 'Face indices' }),
    cylinder: selectorFields(),
    box: selectorFields(
        field('value', 'Bounding box', 'tuple', {
            required: true,
            fields: [vector('first', 'First corner', 3, true), vector('second', 'Opposite corner', 3, true)],
        }),
    ),
    union: compositeFields,
    intersection: compositeFields,
    difference: compositeFields,
};
const elementKinds = ['vertex', 'edge', 'face'];
const selection = (vertex = false) =>
    field('select', 'Topology selection', 'group', {
        required: true,
        fields: [
            choices('kind', 'Element kind', vertex ? elementKinds : elementKinds.slice(1), true),
            { ...indices, required: false },
            field('selector', 'Geometry selector', 'selector'),
        ],
    });
const element = (key: string, label: string, required: boolean) =>
    field(key, label, 'group', {
        required,
        fields: [object, choices('kind', 'Element kind', elementKinds, true), index('index', 'Index', true)],
    });
const action = (op: string, label: string, fields: FieldDef[] = [], needsObject = true): OperationDef => ({
    op,
    label,
    description: label,
    mode: 'both',
    fields: needsObject ? [object, ...fields] : fields,
});

export const SOLID_AXES = ['X', 'Y', 'Z'];
export const SOLID_BOOLEANS = ['union', 'cut', 'intersection'];
export const SOLID_TRANSFORM: FieldDef = field('transform', 'Transform', 'group', {
    nullable: true,
    fields: [
        vector('translate', 'Translation (X, Y, Z)'),
        field('rotate', 'Ordered rotations', 'array', {
            item: field('rotation', 'Rotation', 'tuple', { fields: [axis, { ...angle, required: true }] }),
        }),
        positive('scale', 'Scale factor'),
        choices('mirror', 'Mirror axis', SOLID_AXES),
    ],
});

export function sceneActions(primitiveIds: readonly string[]): readonly OperationDef[] {
    return [
        action('edit_feature', 'Edit feature', [
            index('index', 'Feature index', true, 0),
            field('parameters', 'Feature parameters', 'parameterMap', { required: true }),
        ]),
        action('delete_feature', 'Delete feature', [index('index', 'Feature index', true, 0)]),
        action('hole', 'Hole', [
            { ...face, required: true },
            choices('kind', 'Hole type', ['simple', 'chamfer', 'counterbore', 'countersink']),
            vector('offsets', 'Offsets in face coordinates (mm)', 2),
            positive('diameter', 'Diameter (mm)'),
            field('through', 'Through hole', 'boolean'),
            positive('depth', 'Depth (mm)'),
            field('thread', 'Thread', 'group', {
                fields: [positive('diameter', 'Nominal diameter (mm)', true), positive('pitch', 'Pitch (mm)', true)],
            }),
            number('drill_angle', 'Drill angle (degrees)'),
            positive('chamfer_width', 'Chamfer width (mm)'),
            number('chamfer_angle', 'Chamfer angle (degrees)'),
            positive('head_diameter', 'Head diameter (mm)'),
            positive('head_depth', 'Head depth (mm)'),
            number('head_angle', 'Head angle (degrees)'),
        ]),
        action(
            'create',
            'Create body on plane or face',
            [
                choices('primitive', 'Primitive', primitiveIds, true),
                name,
                field('parameters', 'Primitive dimensions', 'primitiveParameters'),
                face,
                plane,
                vector('offsets', 'Offsets (X, Y, Z)'),
                { ...object, required: false },
            ],
            false,
        ),
        action('split', 'Split body', [axis, offset]),
        action('diagnose', 'Diagnose body'),
        action('resolve', 'Resolve topology history', [
            index('from_step', 'History step index', true, 0),
            choices('kind', 'Element kind', ['edge', 'face'], true),
            indices,
        ]),
        action('undo', 'Undo scene action', [], false),
        action('redo', 'Redo scene action', [], false),
        action('pivot', 'Set pivot', [
            choices('mode', 'Pivot mode', ['center', 'min', 'origin', 'custom'], true),
            point,
        ]),
        action('position', 'Position body', [{ ...point, required: true }]),
        action('rotate', 'Rotate body', [axis, { ...angle, required: true }]),
        action('mirror', 'Mirror body', [axis]),
        action('scale', 'Scale body', [positive('factor', 'Scale factor', true)]),
        action('copy', 'Copy body', [{ ...name, required: true }]),
        action('delete', 'Delete body'),
        action('visible', 'Set body visibility', [
            field('value', 'Visible', 'boolean', { required: true, default: true }),
        ]),
        action('material', 'Set material', [
            field('material', 'Material designation', 'text', { nullable: true, required: true }),
        ]),
        action('fillet', 'Fillet edges', [positive('size', 'Radius (mm)', true), selection()]),
        action('chamfer', 'Chamfer edges', [
            positive('size', 'Distance (mm)', true),
            selection(),
            positive('size2', 'Second distance (mm)'),
            index('reference_face', 'Reference face index'),
        ]),
        action('boolean', 'Boolean operation', [
            choices('operation', 'Boolean operation', SOLID_BOOLEANS, true),
            { ...object, key: 'tool', label: 'Tool body' },
        ]),
        action('circular_array', 'Circular array', [
            index('source_action', 'Array source', false, 0),
            index('count', 'Count', true),
            { ...axis, required: false },
            angle,
            vector('center', 'Centre (X, Y, Z)'),
            field('rotate_copies', 'Rotate copies', 'boolean'),
        ]),
        action('rectangular_array', 'Rectangular array', [
            index('source_action', 'Array source', false, 0),
            field('counts', 'Counts (X, Y)', 'tuple', {
                required: true,
                fields: [index('nx', 'X', true), index('ny', 'Y', true)],
            }),
            vector('steps', 'Steps (mm)', 2, true),
            plane,
            angle,
        ]),
        action('section', 'Display section', [axis, offset, field('positive', 'Positive side', 'boolean')]),
        action('clear_section', 'Clear display section'),
        action('select', 'Select topology', [selection(true)]),
        action(
            'measure',
            'Measure',
            [element('first', 'First element', true), element('second', 'Second element', false)],
            false,
        ),
    ];
}
