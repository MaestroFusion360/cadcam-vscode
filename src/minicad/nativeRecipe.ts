import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { t } from '../localization';
import { record } from '../model';
import type { JsonRecord } from '../opCatalog';

type Inspect = (args: string[]) => Promise<unknown>;

export async function withRecipeFile<T>(use: (file: string) => Promise<T>) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'cadcam-recipe-'));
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
    inspect: Inspect,
    kind: 'cad' | 'scene',
    recipe: JsonRecord,
    source?: string,
) {
    return withRecipeFile(async (file) => {
        await writeNativeRecipe(file, recipe);
        return inspect(nativeValidationArgs(kind, file, source));
    });
}

export async function nativeScenePreview(inspect: Inspect, recipe: JsonRecord) {
    return withRecipeFile(async (file) => {
        await writeNativeRecipe(file, recipe);
        const report = await inspect(nativeValidationArgs('scene', file));
        if (!record(report) || !Array.isArray(report.objects))
            throw new Error(t('MiniCAD did not report the scene bodies.'));
        const visible = report.objects.filter(
            (body: unknown): body is JsonRecord => record(body) && body.visible === true,
        );
        const exportMesh = async (target: string[], name: string) => {
            const output = path.join(path.dirname(file), name + '.stl');
            await inspect(['3d', 'apply', ...target, '-o', output, '--json', '--', file]);
            return (await readFile(output)).toString('base64');
        };
        const meshes: string[] = [];
        if (visible.length && visible.every((body) => !body.section)) {
            meshes.push(await exportMesh(['--all', '--visible-only'], 'scene'));
        } else {
            for (const [index, body] of visible.entries()) {
                meshes.push(
                    await exportMesh(
                        ['--object', String(body.name), ...(body.section ? ['--section'] : [])],
                        String(index),
                    ),
                );
            }
        }
        return { meshes, report };
    });
}
