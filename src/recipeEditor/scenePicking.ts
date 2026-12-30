import { randomUUID } from 'node:crypto';
import { record } from '../core/model';
import { t } from '../core/localization';
import { sceneStats, withRecipeFile, writeNativeRecipe } from '../minicad/nativeRecipe';
import type { JsonRecord } from '../catalog/opCatalog';

export type ScenePoint = [number, number, number];
type Inspect = (args: string[]) => Promise<unknown>;

export function scenePoint(value: unknown): value is ScenePoint {
    return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function lowerBound(report: unknown, name: string): ScenePoint {
    const body =
        record(report) && Array.isArray(report.objects)
            ? report.objects.find((body: unknown) => record(body) && body.name === name)
            : undefined;
    const bounds: unknown = record(body) ? body.bounds : undefined;
    if (!Array.isArray(bounds) || bounds.length !== 3) throw new Error(t('MiniCAD did not report the scene bodies.'));
    const corner: unknown = bounds.map((span: unknown) => (Array.isArray(span) ? span[0] : undefined));
    if (!scenePoint(corner)) throw new Error(t('MiniCAD did not report the scene bodies.'));
    return corner;
}

const subtract = (a: ScenePoint, b: ScenePoint): ScenePoint => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: ScenePoint, b: ScenePoint) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** MiniCAD selectors and custom pivots use body coordinates. Measure the actual placement
 * by moving independent copies by their pivots. Only the temporary query recipe is changed. */
export async function scenePickFrame(inspect: Inspect, recipe: JsonRecord, object: string) {
    const actions = Array.isArray(recipe.actions) ? recipe.actions : [];
    if (
        !actions.length &&
        Array.isArray(recipe.objects) &&
        recipe.objects.some(
            (body: unknown) =>
                record(body) && body.name === object && body.primitive === 'box' && !body.source && !body.transform,
        )
    )
        return (world: ScenePoint) => world;

    const names = Array.from({ length: 4 }, () => '__cadcam_pick_' + randomUUID());
    const stride = 16;
    const points: ScenePoint[] = [
        [0, 0, 0],
        [stride, 0, 0],
        [0, stride, 0],
        [0, 0, stride],
    ];
    const probe = names.flatMap((name, index) => [
        { op: 'copy', object, name },
        { op: 'pivot', object: name, mode: 'custom', point: points[index] },
        { op: 'position', object: name, point: [0, 0, 0] },
    ]);
    const report = await withRecipeFile(async (file) => {
        await writeNativeRecipe(file, { ...recipe, actions: [...actions, ...probe] });
        return sceneStats(inspect, file);
    });
    const lower = lowerBound(report, object);
    const origin = subtract(lower, lowerBound(report, names[0]));
    const axes = names.slice(1).map((name): ScenePoint => {
        const [x, y, z] = subtract(subtract(lower, lowerBound(report, name)), origin);
        return [x / stride, y / stride, z / stride];
    });
    const norm = axes.map((axis) => dot(axis, axis));
    if (
        norm.some((size) => !Number.isFinite(size) || size === 0) ||
        axes.some((axis, i) =>
            axes
                .slice(i + 1)
                .some((other, j) => Math.abs(dot(axis, other)) > 1e-6 * Math.sqrt(norm[i] * norm[i + j + 1])),
        )
    )
        throw new Error(t('Could not resolve the body coordinate system.'));
    return (world: ScenePoint): ScenePoint => {
        const delta = subtract(world, origin);
        return [dot(delta, axes[0]) / norm[0], dot(delta, axes[1]) / norm[1], dot(delta, axes[2]) / norm[2]];
    };
}

export async function resolveSceneFeatureSelection(
    inspect: Inspect,
    recipe: JsonRecord,
    feature: JsonRecord,
    selection: unknown,
) {
    if (
        (feature.op !== 'fillet' && feature.op !== 'chamfer') ||
        typeof feature.object !== 'string' ||
        !feature.object.trim() ||
        !record(selection) ||
        (selection.kind !== 'edge' && selection.kind !== 'face') ||
        !Array.isArray(selection.points) ||
        !selection.points.length ||
        !selection.points.every(scenePoint)
    )
        throw new Error(t('Select faces or edges on the canvas.'));

    const { kind, points } = selection;
    const toLocal = await scenePickFrame(inspect, recipe, feature.object);
    return pickedSelector(kind, points, toLocal);
}

function pickedSelector(kind: string, points: ScenePoint[], toLocal: (point: ScenePoint) => ScenePoint) {
    // A feature accepts the same selector contract as a select action. Resolve
    // all picked points inside the feature instead of replaying the entire
    // recipe in a separate stats request merely to obtain indices.
    const unique = [...new Map(points.map((point) => [JSON.stringify(point), point])).values()];
    type Selector = { kind: 'nearest'; value: ScenePoint } | { kind: 'union'; left: Selector; right: Selector };
    const leaves: Selector[] = unique.map((point) => ({ kind: 'nearest', value: toLocal(point) }));
    function union(start: number, end: number): Selector {
        if (end - start === 1) return leaves[start];
        const middle = start + Math.floor((end - start) / 2);
        return { kind: 'union', left: union(start, middle), right: union(middle, end) };
    }
    return { kind, selector: union(0, leaves.length) };
}

type Pick = { object: string; kind: 'face' | 'edge'; point: ScenePoint };

function validPick(value: unknown): value is Pick {
    return (
        record(value) &&
        typeof value.object === 'string' &&
        Boolean(value.object.trim()) &&
        (value.kind === 'face' || value.kind === 'edge') &&
        scenePoint(value.point)
    );
}

// Index-only fields require a native lookup. Batch all lookups in a temporary
// recipe so neither the selectors nor their step numbers enter user history.
async function resolveIndices(
    inspect: Inspect,
    recipe: JsonRecord,
    picks: Pick[],
    frames: Map<string, Awaited<ReturnType<typeof scenePickFrame>>>,
) {
    const actions = Array.isArray(recipe.actions) ? recipe.actions : [];
    const queries: JsonRecord[] = [];
    for (const { object, kind, point } of picks) {
        const local = frames.get(object) ?? (await scenePickFrame(inspect, recipe, object));
        frames.set(object, local);
        queries.push({ op: 'select', object, select: pickedSelector(kind, [point], local) });
    }
    const report = await withRecipeFile(async (file) => {
        await writeNativeRecipe(file, { ...recipe, actions: [...actions, ...queries] });
        return sceneStats(inspect, file);
    });
    const results: unknown[] = record(report) && Array.isArray(report.actions) ? report.actions : [];
    return picks.map(({ object, kind }, i) => {
        const result = results[actions.length + i];
        if (
            !record(result) ||
            result.op !== 'select' ||
            result.object !== object ||
            result.kind !== kind ||
            !Array.isArray(result.indices) ||
            result.indices.length !== 1 ||
            !Number.isSafeInteger(result.indices[0]) ||
            result.indices[0] < 1
        )
            throw new Error(t('Click inside one face or along one edge.'));
        return { object, kind, index: Number(result.indices[0]) };
    });
}

export async function resolvePickedAction(
    inspect: Inspect,
    recipe: JsonRecord,
    action: JsonRecord,
    selection: unknown,
): Promise<JsonRecord> {
    const invalid = () => new Error(t('Select faces or edges on the canvas.'));
    if (
        !record(selection) ||
        !Array.isArray(selection.points) ||
        !selection.points.length ||
        !selection.points.every(scenePoint)
    )
        throw invalid();
    const { object, op } = action;
    const { kind, points, reference, second } = selection;
    const first = { object, kind, point: points[0] };
    if (!validPick(first)) throw invalid();
    const frames = new Map<string, Awaited<ReturnType<typeof scenePickFrame>>>();
    if (op === 'measure') {
        if (points.length !== 1 || (second !== undefined && !validPick(second))) throw invalid();
        const [a, b] = await resolveIndices(inspect, recipe, second ? [first, second] : [first], frames);
        return { op, first: a, ...(b && { second: b }) };
    }
    if (op === 'create' || op === 'hole') {
        if (kind !== 'face' || points.length !== 1) throw invalid();
        const [face] = await resolveIndices(inspect, recipe, [first], frames);
        return { ...action, face: face.index };
    }
    if (op === 'chamfer' && action.size2 !== undefined) {
        if (kind !== 'edge' || !scenePoint(reference)) throw invalid();
        const [face] = await resolveIndices(inspect, recipe, [{ ...first, kind: 'face', point: reference }], frames);
        return {
            ...action,
            reference_face: face.index,
            select: pickedSelector(kind, points, frames.get(first.object)!),
        };
    }
    return { ...action, select: await resolveSceneFeatureSelection(inspect, recipe, action, selection) };
}
