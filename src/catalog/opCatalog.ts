export * from './operationDefinitions';
import {
    pick,
    CONTOUR_SELECTION_FIELDS,
    CAD_OPERATIONS,
    CAD_MAP,
    SCENE_PRIMITIVES,
    SCENE_MAP,
    SCENE_ACTIONS,
    SCENE_ACTION_MAP,
} from './operationDefinitions';
import type { FieldDef } from './opCatalogTypes';
export type {
    FieldKind,
    FieldChoice,
    FieldDef,
    OperationDef,
    ScenePrimitiveId,
    ScenePrimitiveDef,
} from './opCatalogTypes';
import { t } from '../core/localization';
import { record } from '../core/model';
import { SOLID_BOOLEANS, SOLID_TRANSFORM, TOPOLOGY_SELECTORS } from '../minicad/sceneContract';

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
    if (action.op === 'dimension') {
        const radial = action.kind === 'radius' || action.kind === 'diameter';
        if (
            radial
                ? !action.select || 'points' in action
                : 'select' in action ||
                  'source_index' in action ||
                  !Array.isArray(action.points) ||
                  action.points.length !== (action.kind === 'angular' ? 3 : 2)
        )
            addError(
                t(
                    'Radial dimensions require one selected circle or arc; linear/angular dimensions require measured points.',
                ),
            );
        if (action.fit && action.tolerance) addError(t('Choose a fit grade or explicit tolerance.'));
        const tol = action.tolerance;
        if (record(tol) && typeof tol.upper === 'number') {
            if (
                tol.format === 'symmetric'
                    ? tol.upper < 0 || (tol.lower !== undefined && tol.lower !== -tol.upper)
                    : typeof tol.lower !== 'number' || tol.lower > tol.upper
            )
                addError(t('Enter valid limits with the upper deviation greater than or equal to the lower deviation'));
        }
    }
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
