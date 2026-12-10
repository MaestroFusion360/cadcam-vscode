import { t } from './localization';
import { record } from './model';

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
};

export type FieldKind =
    | 'number'
    | 'integer'
    | 'text'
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
    default?: unknown;
    min?: number;
    max?: number;
    step?: number;
    choices?: readonly FieldChoice[];
    count?: number;
    help?: string;
}

export interface OperationDef {
    op: string;
    label: string;
    description: string;
    mode: 'create' | 'edit' | 'both';
    fields: readonly FieldDef[];
}

const layer: FieldDef = { key: 'layer', label: 'Target layer', kind: 'layer' };
const pick = (count = 2): FieldDef => ({
    key: 'picks',
    label: 'Edges',
    kind: 'picks',
    required: true,
    count,
    help: 'Handle and a point on the kept edge. A polyline pick also needs its segment index.',
});
const choice = (value: string, label = value): FieldChoice => ({ value, label });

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
            { key: 'radius', label: 'Radius', kind: 'number', required: true, min: 1e-9, step: 0.01, default: 25 },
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
            { key: 'radius', label: 'Radius', kind: 'number', required: true, min: 1e-9, step: 0.01, default: 25 },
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
                min: -359.999,
                max: 359.999,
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
            { key: 'color', label: 'DXF colour (ACI 1–255)', kind: 'integer', min: 1, max: 255, default: 7 },
            { key: 'lineweight', label: 'Lineweight', kind: 'number', min: 0, step: 0.01 },
            { key: 'linetype', label: 'Existing linetype', kind: 'text' },
            { key: 'visible', label: 'Visible', kind: 'boolean', default: true },
            { key: 'locked', label: 'Locked', kind: 'boolean', default: false },
        ],
    },
    {
        op: 'fastener',
        label: 'Standard fastener',
        description: 'Native editable fastener symbol from the built-in catalogue.',
        mode: 'create',
        fields: [
            { key: 'standard', label: 'Standard', kind: 'text', required: true, default: 'ISO4017' },
            { key: 'size', label: 'Size', kind: 'text', required: true, default: 'M6' },
            { key: 'length', label: 'Length', kind: 'number', min: 1e-9, step: 0.01 },
            { key: 'x', label: 'X', kind: 'number', required: true, step: 0.01, default: 0 },
            { key: 'y', label: 'Y', kind: 'number', required: true, step: 0.01, default: 0 },
            {
                key: 'representation',
                label: 'Views',
                kind: 'choice',
                required: true,
                choices: [choice('front'), choice('side'), choice('both')],
                default: 'both',
            },
        ],
    },
    {
        op: 'requirements',
        label: 'Technical requirements',
        description: 'Native technical requirements text block.',
        mode: 'both',
        fields: [
            { key: 'items', label: 'Lines', kind: 'items', required: true },
            { key: 'origin', label: 'Origin', kind: 'point', default: [0, 0] },
            { key: 'width', label: 'Width', kind: 'number', min: 1e-9, step: 0.01, default: 100 },
            { key: 'scale', label: 'Text scale', kind: 'number', min: 1e-9, step: 0.01, default: 1 },
            {
                key: 'language',
                label: 'Language',
                kind: 'choice',
                choices: [choice('en'), choice('ru')],
                default: 'en',
            },
            layer,
        ],
    },
    {
        op: 'table',
        label: 'Table',
        description: 'Native editable LINE/MTEXT table.',
        mode: 'both',
        fields: [
            { key: 'cells', label: 'Cells (rows, separated by |)', kind: 'cells', required: true },
            { key: 'x', label: 'X', kind: 'number', required: true, step: 0.01, default: 0 },
            { key: 'y', label: 'Y', kind: 'number', required: true, step: 0.01, default: 0 },
            { key: 'height', label: 'Text height', kind: 'number', min: 1e-9, step: 0.01, default: 2.5 },
            layer,
        ],
    },
    {
        op: 'requirements_edit',
        label: 'Edit technical requirements',
        description: 'Replace the contents of one requirements block.',
        mode: 'edit',
        fields: [
            { key: 'select', label: 'Requirements block', kind: 'selection', required: true },
            { key: 'items', label: 'Lines', kind: 'items', required: true },
            { key: 'origin', label: 'Origin', kind: 'point' },
            { key: 'width', label: 'Width', kind: 'number', min: 1e-9, step: 0.01 },
            { key: 'scale', label: 'Text scale', kind: 'number', min: 1e-9, step: 0.01 },
            { key: 'language', label: 'Language', kind: 'choice', choices: [choice('en'), choice('ru')] },
        ],
    },
    {
        op: 'table_edit',
        label: 'Edit table',
        description: 'Replace the cells of one table.',
        mode: 'edit',
        fields: [
            { key: 'select', label: 'Table', kind: 'selection', required: true },
            { key: 'cells', label: 'Cells (rows, separated by |)', kind: 'cells', required: true },
        ],
    },
    {
        op: 'move',
        label: 'Move',
        description: 'Move or copy selected geometry.',
        mode: 'edit',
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
        mode: 'edit',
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
        mode: 'edit',
        fields: [
            { key: 'select', label: 'Geometry', kind: 'selection', required: true },
            { key: 'center', label: 'Centre', kind: 'point', required: true, default: [0, 0] },
            { key: 'factor', label: 'Scale factor', kind: 'number', required: true, min: 1e-9, default: 2 },
            { key: 'copy', label: 'Keep the original', kind: 'boolean', default: false },
            layer,
        ],
    },
    {
        op: 'mirror',
        label: 'Mirror',
        description: 'Mirror selected geometry across an axis.',
        mode: 'edit',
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
        mode: 'edit',
        fields: [
            { key: 'select', label: 'Geometry', kind: 'selection', required: true },
            { key: 'distance', label: 'Offset distance', kind: 'number', required: true, min: 1e-9, default: 2 },
            {
                key: 'side',
                label: 'Side',
                kind: 'choice',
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
        mode: 'edit',
        fields: [
            {
                key: 'mode',
                label: 'Mode',
                kind: 'choice',
                choices: [choice('first'), choice('both'), choice('segment')],
                default: 'both',
            },
            pick(),
            { key: 'cutters', label: 'Cutters (segment mode)', kind: 'selection' },
        ],
    },
    {
        op: 'fillet',
        label: 'Fillet',
        description: 'Round the corner between two edges.',
        mode: 'edit',
        fields: [
            pick(),
            { key: 'radius', label: 'Fillet radius', kind: 'number', required: true, min: 1e-9, default: 1 },
        ],
    },
    {
        op: 'chamfer',
        label: 'Chamfer',
        description: 'Bevel the corner between two edges.',
        mode: 'edit',
        fields: [
            pick(),
            { key: 'distance', label: 'Chamfer distance', kind: 'number', required: true, min: 1e-9, default: 1 },
        ],
    },
    {
        op: 'join',
        label: 'Join',
        description: 'Join selected geometry.',
        mode: 'edit',
        fields: [{ key: 'select', label: 'Geometry', kind: 'selection', required: true }, layer],
    },
    {
        op: 'delete',
        label: 'Delete',
        description: 'Delete selected geometry.',
        mode: 'edit',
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
            { key: 'radius', label: 'Radius', kind: 'number', min: 1e-9, default: 20 },
            { key: 'height', label: 'Signed height', kind: 'number', default: 40 },
        ],
    },
    {
        id: 'sphere',
        label: 'Sphere',
        fields: [{ key: 'radius', label: 'Radius', kind: 'number', min: 1e-9, default: 20 }],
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
            { key: 'major_radius', label: 'Major radius', kind: 'number', min: 1e-9, default: 25 },
            { key: 'minor_radius', label: 'Minor radius', kind: 'number', min: 1e-9, default: 5 },
        ],
    },
    {
        id: 'prism',
        label: 'Prism',
        fields: [
            { key: 'sides', label: 'Sides (3–128)', kind: 'integer', min: 3, max: 128, default: 6 },
            { key: 'radius', label: 'Radius', kind: 'number', min: 1e-9, default: 20 },
            { key: 'height', label: 'Signed height', kind: 'number', default: 40 },
        ],
    },
    {
        id: 'pyramid',
        label: 'Pyramid',
        fields: [
            { key: 'sides', label: 'Sides (3–128)', kind: 'integer', min: 3, max: 128, default: 4 },
            { key: 'radius', label: 'Base radius', kind: 'number', min: 1e-9, default: 20 },
            { key: 'top_radius', label: 'Top radius', kind: 'number', min: 0, default: 0 },
            { key: 'height', label: 'Signed height', kind: 'number', default: 40 },
        ],
    },
] as const;

export const SCENE_MAP: ReadonlyMap<string, ScenePrimitiveDef> = new Map(
    SCENE_PRIMITIVES.map((primitive) => [primitive.id, primitive]),
);

export function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

export function isPoint(value: unknown): value is Point {
    return Array.isArray(value) && value.length === 2 && value.every(isFiniteNumber);
}

export function selectionOf(value: unknown): Selection | undefined {
    if (!record(value)) return undefined;
    const result: Selection = {};
    if (Array.isArray(value.handles)) {
        const handles = value.handles.filter(
            (item): item is string => typeof item === 'string' && /^[\dA-F]+$/i.test(item),
        );
        if (handles.length === value.handles.length) result.handles = handles.map((item) => item.toUpperCase());
    }
    if (Array.isArray(value.layers)) {
        const layers = value.layers.filter(
            (item): item is string => typeof item === 'string' && item.trim().length > 0,
        );
        if (layers.length === value.layers.length) result.layers = layers.map((item) => item.trim());
    }
    if (Array.isArray(value.types)) {
        const types = value.types.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
        if (types.length === value.types.length) result.types = types.map((item) => item.trim());
    }
    if (value.outer === true) result.outer = true;
    if (value.holes === true) result.holes = true;
    return result;
}

export function selectionEmpty(selection: Selection | undefined) {
    return (
        !selection ||
        (!selection.handles?.length &&
            !selection.layers?.length &&
            !selection.types?.length &&
            selection.outer !== true &&
            selection.holes !== true)
    );
}

export function validateField(value: unknown, field: FieldDef): string | undefined {
    const label = t(field.label);
    if (value === undefined || value === null || value === '') {
        return field.required ? `${label}: ${t('required')}` : undefined;
    }
    switch (field.kind) {
        case 'number':
        case 'integer':
            if (!isFiniteNumber(value)) return `${label}: ${t('finite number required')}`;
            if (field.kind === 'integer' && !Number.isInteger(value)) return `${label}: ${t('integer required')}`;
            if (field.min !== undefined && value < field.min) return `${label}: ${t('below {0}', field.min)}`;
            if (field.max !== undefined && value > field.max) return `${label}: ${t('above {0}', field.max)}`;
            return undefined;
        case 'text':
            return typeof value === 'string' && value.trim() ? undefined : `${label}: ${t('text required')}`;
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
        case 'axis':
            return Array.isArray(value) && value.length === 2 && value.every(isPoint)
                ? undefined
                : `${label}: ${t('two points required')}`;
        case 'vertices': {
            if (!Array.isArray(value) || value.length < 2) return `${label}: ${t('at least two vertices')}`;
            const valid = value.every(
                (vertex) =>
                    Array.isArray(vertex) &&
                    vertex.length >= 2 &&
                    vertex.length <= 3 &&
                    isFiniteNumber(vertex[0]) &&
                    isFiniteNumber(vertex[1]) &&
                    (vertex.length < 3 || isFiniteNumber(vertex[2])),
            );
            return valid ? undefined : `${label}: ${t('each vertex needs X, Y and an optional bulge')}`;
        }
        case 'picks': {
            const count = field.count ?? 2;
            if (!Array.isArray(value) || value.length !== count) return `${label}: ${t('{0} picks required', count)}`;
            const valid = value.every(
                (pick) =>
                    record(pick) &&
                    typeof pick.handle === 'string' &&
                    /^[0-9A-F]+$/i.test(pick.handle) &&
                    isPoint(pick.point) &&
                    (pick.segment === undefined || (Number.isInteger(pick.segment) && (pick.segment as number) >= 0)),
            );
            return valid
                ? undefined
                : `${label}: ${t('each pick needs a handle, a point and an optional segment index')}`;
        }
        case 'selection':
            if (
                record(value) &&
                value.handles !== undefined &&
                (!Array.isArray(value.handles) ||
                    !value.handles.every((handle) => typeof handle === 'string' && /^[0-9A-F]+$/i.test(handle)))
            ) {
                return `${label}: ${t('Selection handles must be hexadecimal entity handles.')}`;
            }
            return selectionEmpty(selectionOf(value)) ? `${label}: ${t('choose handles, layers or types')}` : undefined;
        case 'items': {
            if (!Array.isArray(value) || !value.length) return `${label}: ${t('at least one text line required')}`;
            return value.every((item) => typeof item === 'string' && item.trim())
                ? undefined
                : `${label}: ${t('text lines must not be empty')}`;
        }
        case 'cells': {
            if (!Array.isArray(value) || !value.length) return `${label}: ${t('at least one row required')}`;
            const width = Array.isArray(value[0]) ? value[0].length : 0;
            return width &&
                value.every(
                    (row) =>
                        Array.isArray(row) && row.length === width && row.every((cell) => typeof cell === 'string'),
                )
                ? undefined
                : `${label}: ${t('every row must have the same cells')}`;
        }
        case 'layer':
            return typeof value === 'string' && value.trim() ? undefined : `${label}: ${t('layer name required')}`;
        default:
            return undefined;
    }
}

function validateTransform(value: unknown): string | undefined {
    if (value === undefined) return undefined;
    if (!record(value)) return t('Transform must be an object.');
    if (
        value.translate !== undefined &&
        (!Array.isArray(value.translate) || value.translate.length !== 3 || !value.translate.every(isFiniteNumber))
    ) {
        return t('Translation requires three finite values.');
    }
    if (value.rotate !== undefined) {
        if (!Array.isArray(value.rotate)) return t('Rotation must be a list of axis and angle pairs.');
        for (const entry of value.rotate) {
            if (
                !Array.isArray(entry) ||
                entry.length !== 2 ||
                !['X', 'Y', 'Z'].includes(String(entry[0]).toUpperCase()) ||
                !isFiniteNumber(entry[1])
            ) {
                return t('Rotation requires an axis and an angle.');
            }
        }
    }
    if (value.scale !== undefined && (!isFiniteNumber(value.scale) || value.scale <= 0)) {
        return t('Scale must be a positive number.');
    }
    if (value.mirror !== undefined && !['X', 'Y', 'Z'].includes(String(value.mirror).toUpperCase())) {
        return t('Mirror axis must be X, Y or Z.');
    }
    return undefined;
}

export function validateCad(recipe: unknown, mode: 'create' | 'edit'): string[] {
    if (!record(recipe) || recipe.version !== 1 || !Array.isArray(recipe.actions))
        return [t('CAD recipe v1 actions required.')];
    if (!recipe.actions.length) return [t('Add at least one operation.')];
    const errors: string[] = [];
    recipe.actions.forEach((action, index) => {
        if (!record(action) || typeof action.op !== 'string') {
            errors.push(t('Operation {0}: {1}', index + 1, t('missing op')));
            return;
        }
        const operation = CAD_MAP.get(action.op);
        if (!operation || (operation.mode !== mode && operation.mode !== 'both')) {
            errors.push(t('Operation {0}: {1}', index + 1, t('not available in this mode')));
            return;
        }
        for (const field of operation.fields) {
            const spec =
                action.op === 'trim' && action.mode === 'segment'
                    ? field.key === 'picks'
                        ? { ...field, count: 1 }
                        : field.key === 'cutters'
                          ? { ...field, required: true }
                          : field
                    : field;
            const error = validateField(action[field.key], spec);
            if (error) errors.push(t('Operation {0}: {1}', index + 1, error));
        }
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
                errors.push(
                    t('Operation {0}: {1}', index + 1, t('Closed polylines must not repeat their first vertex.')),
                );
            }
        }
    });
    return errors;
}

export function validateScene(recipe: unknown): string[] {
    if (!record(recipe) || recipe.version !== 1 || !Array.isArray(recipe.objects))
        return [t('Scene recipe v1 objects required.')];
    if (!recipe.objects.length) return [t('Add at least one body.')];
    const errors: string[] = [];
    const names = new Set<string>();
    recipe.objects.forEach((object, index) => {
        if (!record(object)) {
            errors.push(t('Body {0}: {1}', index + 1, t('invalid object')));
            return;
        }
        const name = typeof object.name === 'string' ? object.name.trim() : '';
        if (!name) errors.push(t('Body {0}: {1}', index + 1, t('name required')));
        else if (names.has(name)) errors.push(t('Body {0}: {1}', index + 1, t('duplicate name')));
        else names.add(name);
        const kinds = ['primitive', 'source', 'boolean'].filter((key) => object[key] !== undefined);
        if (kinds.length !== 1) {
            errors.push(t('Body {0}: {1}', index + 1, t('exactly one of primitive, source or boolean is required')));
        }
        if (object.primitive !== undefined) {
            if (typeof object.primitive !== 'string') {
                errors.push(t('Body {0}: {1}', index + 1, t('unknown primitive')));
            } else {
                const primitive = SCENE_MAP.get(object.primitive);
                if (!primitive) errors.push(t('Body {0}: {1}', index + 1, t('unknown primitive')));
                else
                    for (const field of primitive.fields) {
                        const error = validateField(object[field.key], field);
                        if (error) errors.push(t('Body {0}: {1}', index + 1, error));
                    }
            }
        }
        if (
            object.source !== undefined &&
            (typeof object.source !== 'string' || !/\.(step|stp|stl)$/i.test(object.source))
        ) {
            errors.push(t('Body {0}: {1}', index + 1, t('STEP or STL source required')));
        }
        if (
            object.boolean !== undefined &&
            (typeof object.boolean !== 'string' || !['union', 'cut', 'intersection'].includes(object.boolean))
        ) {
            errors.push(t('Body {0}: {1}', index + 1, t('invalid boolean operation')));
        }
        if (typeof object.boolean === 'string' && ['union', 'cut', 'intersection'].includes(object.boolean)) {
            for (const key of ['base', 'tool']) {
                const reference = object[key];
                if (typeof reference !== 'string' || !names.has(reference) || reference === name) {
                    errors.push(t('Body {0}: {1} must reference an earlier body', index + 1, key));
                }
            }
        }
        const transformError = validateTransform(object.transform);
        if (transformError) errors.push(t('Body {0}: {1}', index + 1, transformError));
    });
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

export function normalizeCad(recipe: unknown): { version: 1; actions: JsonRecord[] } {
    const actions = (record(recipe) && Array.isArray(recipe.actions) ? recipe.actions : []).map((action) => {
        if (!record(action) || typeof action.op !== 'string') return action;
        const operation = CAD_MAP.get(action.op);
        if (!operation) return action;
        const result: JsonRecord = { op: action.op };
        for (const field of operation.fields) {
            const value = action[field.key];
            if (value === undefined || value === null || value === '') continue;
            result[field.key] = value;
        }
        return result;
    });
    return { version: 1, actions: actions as JsonRecord[] };
}

export function publicCatalog() {
    return {
        operations: CAD_OPERATIONS.map((operation) => ({
            ...operation,
            fields: operation.fields.map((field) => ({ ...field })),
        })),
        primitives: SCENE_PRIMITIVES.map((primitive) => ({
            ...primitive,
            fields: primitive.fields.map((field) => ({ ...field })),
        })),
    };
}
