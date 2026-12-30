import { t } from '../core/localization';
import { validateNativeRecipe } from '../minicad/nativeRecipe';
import { SOLID_TRANSFORM } from '../minicad/sceneContract';
import { record, strings } from '../core/model';
import { JsonRecord, validateField, validateScene } from '../catalog/opCatalog';

type Vector = [number, number, number];
type Axis = 'X' | 'Y' | 'Z';
type Rotation = [Axis, number];
type Bounds = [[number, number], [number, number], [number, number]];
type Body = { name: string; bounds: Bounds; assembly?: unknown };

const axes = { X: 0, Y: 1, Z: 2 } as const;
const vector = (read: (index: number) => number): Vector => [read(0), read(1), read(2)];

function readBodies(report: unknown): Body[] {
    if (!record(report) || !Array.isArray(report.objects))
        throw new Error(t('MiniCAD did not report the scene bodies.'));
    return report.objects.map((body: unknown) => {
        if (
            !record(body) ||
            typeof body.name !== 'string' ||
            !Array.isArray(body.bounds) ||
            body.bounds.length !== 3 ||
            !body.bounds.every(
                (span: unknown) => Array.isArray(span) && span.length === 2 && span.every(Number.isFinite),
            )
        )
            throw new Error(t('MiniCAD did not report the scene bodies.'));
        return { name: body.name, bounds: body.bounds as Bounds, assembly: body.assembly };
    });
}

function assemblyName(body: Body) {
    const root = record(body.assembly) && Array.isArray(body.assembly.path) ? body.assembly.path[0] : undefined;
    return typeof root === 'string' ? root : '';
}

// Match MiniCAD's right-handed world-axis rotations in scene action order.
function rotate(point: Vector, [axis, angle]: Rotation) {
    const first = (axes[axis] + 1) % 3;
    const second = (first + 1) % 3;
    const radians = (angle % 360) * (Math.PI / 180);
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const result: Vector = [...point];
    result[first] = cos * point[first] - sin * point[second];
    result[second] = sin * point[first] + cos * point[second];
    return result;
}

export async function planGroupTransform(
    inspect: (args: string[]) => Promise<unknown>,
    recipe: JsonRecord,
    selection: unknown,
    transform: unknown,
    pivot?: unknown,
): Promise<JsonRecord[]> {
    if (
        !strings(selection) ||
        selection.length < 2 ||
        new Set(selection).size !== selection.length ||
        selection.some((name) => !name.trim())
    )
        throw new Error(t('Select at least two bodies to transform.'));
    if (!record(transform)) throw new Error(t('Enter a group transformation.'));
    const error = validateField(transform, SOLID_TRANSFORM);
    if (error) throw new Error(error);
    if (pivot !== undefined && (!Array.isArray(pivot) || pivot.length !== 3 || !pivot.every(Number.isFinite)))
        throw new Error(t('Recipe dimensions must be finite.'));

    const translation = (transform.translate as Vector | undefined) ?? [0, 0, 0];
    const rotations = ((transform.rotate as Rotation[] | undefined) ?? []).filter(([, angle]) => angle % 360 !== 0);
    const mirror = transform.mirror as Axis | undefined;
    const factor = (transform.scale as number | undefined) ?? 1;
    if (!translation.some(Boolean) && !rotations.length && !mirror && factor === 1)
        throw new Error(t('Enter a group transformation.'));

    const bodies = readBodies(await validateNativeRecipe(inspect, 'scene', recipe));
    // Authored bodies remain in the editor after a Boolean or delete consumes them.
    const selected = new Set(selection);
    const targets = bodies.filter((body) => selected.has(body.name) || selected.has(assemblyName(body)));
    if (!targets.length) throw new Error(t('Select a body that still exists in the scene.'));
    const center =
        (pivot as Vector | undefined) ??
        vector((axis) => {
            let min = Infinity;
            let max = -Infinity;
            for (const { bounds } of targets) {
                min = Math.min(min, bounds[axis][0]);
                max = Math.max(max, bounds[axis][1]);
            }
            return min / 2 + max / 2;
        });

    // Stats expose the local pivot. Moving it to the world origin in a probe recipe
    // gives its world coordinates from the resulting shift in the body's bounds.
    const probe = targets.map(({ name }) => ({ op: 'position', object: name, point: [0, 0, 0] }));
    const originalActions = (recipe.actions as JsonRecord[] | undefined) ?? [];
    const atOrigin = readBodies(
        await validateNativeRecipe(inspect, 'scene', {
            ...recipe,
            actions: [...originalActions, ...probe],
        }),
    );
    const originBounds = new Map(atOrigin.map((body) => [body.name, body.bounds]));

    return targets.flatMap(({ name: object, bounds }) => {
        const origin = originBounds.get(object);
        if (!origin) throw new Error(t('Body {0} no longer exists in the MiniCAD scene.', object));
        const offset = vector((axis) => {
            const pivot = bounds[axis][0] - origin[axis][0];
            return (pivot - center[axis]) * factor * (mirror && axis === axes[mirror] ? -1 : 1);
        });
        const rotated = rotations.reduce(rotate, offset);
        const point = vector((axis) => center[axis] + rotated[axis] + translation[axis]);
        return [
            ...(factor === 1 ? [] : [{ op: 'scale', object, factor }]),
            ...(mirror ? [{ op: 'mirror', object, axis: mirror }] : []),
            ...rotations.map(([axis, angle]) => ({ op: 'rotate', object, axis, angle: angle % 360 })),
            { op: 'position', object, point },
        ];
    });
}

/** Validate the authoring format without treating editor-only steps as CLI operations. */
export function validateEditorScene(recipe: JsonRecord): string[] {
    if (!Array.isArray(recipe.actions)) return validateScene(recipe);
    const errors = validateScene({
        ...recipe,
        actions: recipe.actions.filter((action: unknown) => !isGroupTransform(action)),
    });
    let expanded = false;
    for (const [index, action] of recipe.actions.entries()) {
        if (isGroupTransform(action)) {
            expanded = true;
            const { selection, transform, pivot } = action;
            if (
                !strings(selection) ||
                selection.length < 2 ||
                new Set(selection).size !== selection.length ||
                selection.some((name) => !name.trim())
            )
                errors.push(t('Action {0}: {1}', index + 1, t('Select at least two bodies to transform.')));
            if (!record(transform)) errors.push(t('Enter a group transformation.'));
            else {
                const error = validateField(transform, SOLID_TRANSFORM);
                if (error) errors.push(error);
            }
            if (pivot !== undefined && (!Array.isArray(pivot) || pivot.length !== 3 || !pivot.every(Number.isFinite)))
                errors.push(t('Recipe dimensions must be finite.'));
        } else if (expanded && record(action) && action.op === 'resolve') {
            // Expansion changes the native history indexing; do not silently retarget from_step.
            errors.push(t('Resolve history after a group transformation is ambiguous.'));
        }
    }
    return errors;
}

/** Resolve the editor's group steps into ordinary MiniCAD actions at their original positions. */
export async function resolveGroupTransforms(
    inspect: (args: string[]) => Promise<unknown>,
    recipe: JsonRecord,
    check: (document: JsonRecord) => void,
): Promise<JsonRecord> {
    const actions = recipe.actions;
    if (!Array.isArray(actions) || !actions.some(isGroupTransform)) return recipe;
    const errors = validateEditorScene(recipe);
    if (errors.length) throw new Error(errors.join('\n'));
    check({ ...recipe, actions: actions.filter((action: unknown) => !isGroupTransform(action)) });
    const resolved: JsonRecord[] = [];
    const result = { ...recipe, actions: resolved };
    const nativeIndices = new Map<number, number>();
    for (const [index, action] of (actions as JsonRecord[]).entries()) {
        nativeIndices.set(index, resolved.length);
        if (isGroupTransform(action)) {
            resolved.push(
                ...(await planGroupTransform(inspect, result, action.selection, action.transform, action.pivot)),
            );
        } else if (typeof action.source_action === 'number') {
            const source = nativeIndices.get(action.source_action);
            if (
                source === undefined ||
                action.source_action >= index ||
                isGroupTransform(actions[action.source_action])
            )
                throw new Error(t('Choose an earlier operation on the same body.'));
            resolved.push({ ...action, source_action: source });
        } else {
            resolved.push(action);
        }
    }
    return result;
}

function isGroupTransform(action: unknown): action is JsonRecord & { op: 'group_transform' } {
    return record(action) && action.op === 'group_transform';
}
