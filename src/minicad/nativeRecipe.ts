import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { t } from '../core/localization';
import type { SceneQuery } from './sceneWorker';
import { record, strings } from '../core/model';
import type { JsonRecord } from '../catalog/opCatalog';

export type SceneInspect = ((args: string[]) => Promise<unknown>) & {
    query?: (query: SceneQuery) => Promise<unknown>;
};

export async function sceneStats(inspect: SceneInspect, scene: string) {
    return (await inspect.query?.({ method: 'stats', scene })) ?? inspect(nativeValidationArgs('scene', scene));
}

async function workerPreview(inspect: SceneInspect, file: string, object?: string) {
    const value = await inspect.query?.({
        method: 'preview',
        object,
        ...(/\.(step|stp|stl)$/i.test(file) ? { source: file } : { scene: file }),
    });
    if (value === undefined) return;
    if (
        !record(value) ||
        !record(value.report) ||
        !Array.isArray(value.report.objects) ||
        !strings(value.meshes) ||
        !strings(value.meshNames) ||
        value.meshNames.length !== value.meshes.length
    )
        throw new Error(t('Invalid MiniCAD worker response.'));
    return { report: value.report, meshes: value.meshes, meshNames: value.meshNames };
}

export async function withRecipeFile<T>(use: (file: string) => Promise<T>, root = os.tmpdir()) {
    const directory = await mkdtemp(path.join(root, 'cadcam-recipe-'));
    try {
        return await use(path.join(directory, 'recipe.json'));
    } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
}

export async function writeNativeRecipe(file: string, value: unknown) {
    const json = JSON.stringify(
        value,
        (_, item: unknown) => {
            if (typeof item === 'number' && !Number.isFinite(item))
                throw new Error(t('Recipe dimensions must be finite.'));
            return item;
        },
        2,
    );
    await writeFile(file, json + '\n', { encoding: 'utf8', flag: 'wx' });
}

export function nativeValidationArgs(kind: 'cad' | 'cam' | 'scene', file: string, source?: string) {
    if (kind === 'scene') return ['3d', 'stats', '--json', '--', file];
    return [kind, 'validate', '--recipe', file, '--json', ...(source ? ['--', source] : [])];
}

/** Rebase import paths when the recipe moves, keeping the in-editor document intact. */
export function rebaseScene(recipe: JsonRecord, base: string, destination?: string): JsonRecord {
    if (!Array.isArray(recipe.objects) || (destination && !path.relative(base, destination))) return recipe;
    return {
        ...recipe,
        objects: recipe.objects.map((object: unknown) => {
            if (
                !record(object) ||
                typeof object.source !== 'string' ||
                !object.source.trim() ||
                path.isAbsolute(object.source)
            )
                return object;
            const absolute = path.resolve(base, object.source);
            return { ...object, source: destination ? path.relative(destination, absolute) : absolute };
        }),
    };
}

/** Legacy editor scenes issued no actions and used a body-level boolean visibility flag. */
export function migrateScene(recipe: JsonRecord): JsonRecord {
    if (
        recipe.version !== 1 ||
        !Array.isArray(recipe.objects) ||
        ('actions' in recipe && (!Array.isArray(recipe.actions) || recipe.actions.length))
    )
        return recipe;
    const entries = recipe.objects as unknown[];
    const names = entries.map((object) =>
        record(object) && typeof object.name === 'string' ? object.name.trim() : '',
    );
    if (
        names.some((name) => !name) ||
        new Set(names).size !== names.length ||
        !entries.some((object) => record(object) && typeof object.visible === 'boolean')
    )
        return recipe;
    const actions: JsonRecord[] = [];
    const objects = entries.map((object, index) => {
        if (!record(object) || typeof object.visible !== 'boolean') return object;
        const { visible, ...body } = object;
        if (!visible) actions.push({ op: 'visible', object: names[index], value: false });
        return body;
    });
    return { ...recipe, objects, ...(actions.length ? { actions } : {}) };
}

export async function validateNativeRecipe(
    inspect: SceneInspect,
    kind: 'cad' | 'scene',
    recipe: JsonRecord,
    source?: string,
) {
    return withRecipeFile(async (file) => {
        await writeNativeRecipe(file, recipe);
        if (kind === 'scene') return sceneStats(inspect, file);
        return inspect(nativeValidationArgs(kind, file, source));
    });
}

interface SceneMeshOptions {
    separate?: boolean;
    object?: string;
}

async function sceneMeshes(
    inspect: SceneInspect,
    source: string,
    directory: string,
    report: unknown,
    { separate, object }: SceneMeshOptions = {},
) {
    if (!record(report) || !Array.isArray(report.objects))
        throw new Error(t('MiniCAD did not report the scene bodies.'));
    const direct = /\.(step|stp|stl)$/i.test(source);
    const bodies = report.objects.filter(
        (body: unknown): body is JsonRecord =>
            record(body) && typeof body.name === 'string' && (object ? body.name === object : body.visible !== false),
    );
    const meshes: string[] = [];
    const meshNames: (string | null)[] = [];
    const exportMesh = async (target: string[], name: string | null) => {
        const output = path.join(directory, 'mesh-' + meshes.length + '.stl');
        await inspect([
            '3d',
            'apply',
            ...target,
            '-o',
            output,
            '--json',
            ...(direct ? ['--source', source] : ['--', source]),
        ]);
        meshes.push((await readFile(output)).toString('base64'));
        meshNames.push(name);
    };
    if (bodies.length > 1 && !separate && !direct && bodies.every((body) => !body.section)) {
        await exportMesh(['--all', '--visible-only'], null);
    } else {
        for (const body of bodies) {
            const name = String(body.name);
            await exportMesh(
                [
                    ...(direct ? (object ? ['--object', name] : []) : ['--object', name]),
                    ...(body.section ? ['--section'] : []),
                ],
                name,
            );
        }
    }
    return { meshes, meshNames, report };
}

export async function nativeScenePreview(inspect: SceneInspect, recipe: JsonRecord, options?: SceneMeshOptions) {
    return withRecipeFile(async (file) => {
        await writeNativeRecipe(file, recipe);
        if (options?.separate) {
            const result = await workerPreview(inspect, file, options.object);
            if (result) return result;
        }
        const report = await sceneStats(inspect, file);
        return sceneMeshes(inspect, file, path.dirname(file), report, options);
    });
}

export async function nativeModelPreview(inspect: SceneInspect, source: string, report: unknown, object?: string) {
    const result = await workerPreview(inspect, source, object);
    if (result) return result;
    return withRecipeFile((file) =>
        sceneMeshes(inspect, source, path.dirname(file), report, { separate: true, object }),
    );
}
