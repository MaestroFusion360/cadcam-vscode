import * as path from 'node:path';
import { t } from '../core/localization';
import { SCENE_PRIMITIVES } from '../catalog/opCatalog';
import { PathField, record } from '../core/model';
import {
    RecipeCancelled,
    RecipePrompts,
    choices,
    enter,
    integer,
    nonnegative,
    number,
    numbers,
    pick,
    positive,
    required,
    yesNo,
} from './recipePrompts';

export const modelFile: PathField = { label: 'STEP or STL model', extensions: ['step', 'stp', 'stl'] };

export type SceneObject = { name: string; source?: string; [key: string]: unknown };
export interface SceneRecipe {
    version: 1;
    objects: SceneObject[];
    actions?: { op: string; [key: string]: unknown }[];
}

const primitives = Object.fromEntries(SCENE_PRIMITIVES.map(({ id, label }) => [id, label]));

export function isModelFile(value: string) {
    return modelFile.extensions!.includes(path.extname(value).slice(1).toLowerCase());
}

export function importedScene(source: string): SceneRecipe {
    if (!isModelFile(source) || !path.isAbsolute(source)) throw new Error(t('Select a STEP or STL file.'));
    return { version: 1, objects: [{ name: path.parse(source).name, source }] };
}

async function primitiveFields(ui: RecipePrompts, primitive: keyof typeof primitives) {
    if (primitive === 'box') {
        return {
            size: await numbers(ui, 'Box size (X Y signed Z in mm)', 3, ([x, y, z]) => x > 0 && y > 0 && z !== 0),
        };
    }
    if (primitive === 'torus') {
        const [major_radius, minor_radius] = await numbers(
            ui,
            'Torus major and minor radii (mm)',
            2,
            ([major, minor]) => major > minor && minor > 0,
        );
        return { major_radius, minor_radius };
    }
    if (primitive === 'sphere') return { radius: await number(ui, 'Radius (mm)', positive) };
    const sides =
        primitive === 'prism' || primitive === 'pyramid'
            ? await number(ui, 'Number of sides (3–128)', integer(3, 128))
            : undefined;
    const tapered = primitive === 'cone' || primitive === 'pyramid';
    const radius = await number(ui, 'Base radius (mm)', primitive === 'cone' ? nonnegative : positive);
    const top_radius = tapered
        ? await number(ui, 'Top radius (mm)', (top) => top >= 0 && (radius > 0 || top > 0))
        : undefined;
    const height = await number(ui, 'Signed height (mm)', (value) => value !== 0);
    return {
        radius,
        height,
        ...(sides === undefined ? {} : { sides }),
        ...(top_radius === undefined ? {} : { top_radius }),
    };
}

async function placement(ui: RecipePrompts) {
    const transform: Record<string, unknown> = {};
    let available = choices({
        translate: 'Translate',
        rotate: 'Rotate around world axes',
        scale: 'Scale',
        mirror: 'Mirror',
    });
    while (available.length) {
        const op = await pick(ui, 'Body placement', [{ value: '', label: t('Finish placement') }, ...available]);
        if (op === '') break;
        available = available.filter(({ value }) => value !== op);
        if (op === 'translate') transform.translate = await numbers(ui, 'Translation (X Y Z in mm)', 3);
        if (op === 'scale') transform.scale = await number(ui, 'Scale factor', positive);
        if (op === 'mirror') transform.mirror = await pick(ui, 'Mirror axis', choices({ X: 'X', Y: 'Y', Z: 'Z' }));
        if (op === 'rotate') {
            const rotations = [];
            do {
                const axis = await pick(ui, 'Rotation axis', choices({ X: 'X', Y: 'Y', Z: 'Z' }));
                rotations.push([axis, await number(ui, 'Rotation angle (degrees)')]);
            } while (await yesNo(ui, 'Add another rotation?'));
            transform.rotate = rotations;
        }
    }
    return Object.keys(transform).length ? { transform } : {};
}

export async function buildSceneRecipe(ui: RecipePrompts, exactOnly = false, useEditor = false): Promise<SceneRecipe> {
    const edited = useEditor ? await ui.recipeEditor?.({ mode: 'scene' }) : undefined;
    if (edited !== undefined) {
        if (!edited) throw new RecipeCancelled();
        const value = record(edited) && edited.kind === 'scene' && record(edited.recipe) ? edited.recipe : edited;
        if (!record(value) || value.version !== 1 || !Array.isArray(value.objects)) {
            throw new Error(t('The 3D editor returned an invalid scene recipe.'));
        }
        return value as unknown as SceneRecipe;
    }
    const objects: SceneObject[] = [];
    const field = exactOnly ? { label: 'STEP model', extensions: ['step', 'stp'] } : modelFile;
    const supported = (file: string) => field.extensions!.includes(path.extname(file).slice(1).toLowerCase());
    let active = ui.activeFile && supported(ui.activeFile) ? ui.activeFile : undefined;
    do {
        const exact = objects.filter(({ source }) => !source || path.extname(source).toLowerCase() !== '.stl');
        const kind = await pick(
            ui,
            'Add a 3D body',
            choices({
                primitive: 'Create a primitive',
                ...(active ? { active: exactOnly ? 'Import the active STEP' : 'Import the active STEP or STL' } : {}),
                source: exactOnly ? 'Import a STEP file' : 'Import a STEP or STL file',
                ...(exact.length >= 2 ? { boolean: 'Combine two exact bodies' } : {}),
            }),
        );
        const name = await enter(ui, 'Body name', (value) =>
            !value.trim() || objects.some((object) => object.name === value.trim())
                ? t('Enter a unique body name.')
                : undefined,
        );
        let definition: Record<string, unknown>;
        if (kind === 'primitive') {
            const primitive = await pick(ui, '3D primitive', choices(primitives));
            definition = { primitive, ...(await primitiveFields(ui, primitive)) };
        } else if (kind === 'boolean') {
            const boolean = await pick(
                ui,
                'Boolean operation',
                choices({ union: 'Union', cut: 'Cut', intersection: 'Intersection' }),
            );
            const bodies = exact.map(({ name }) => ({ label: name, value: name }));
            const base = await pick(ui, 'Base body', bodies);
            const tool = await pick(
                ui,
                'Tool body',
                bodies.filter(({ value }) => value !== base),
            );
            definition = { boolean, base, tool };
        } else {
            const source = kind === 'active' ? active! : required(await ui.file(field));
            if (!supported(source) || !path.isAbsolute(source)) {
                throw new Error(exactOnly ? t('Select a STEP file.') : t('Select a STEP or STL file.'));
            }
            if (source === active) active = undefined;
            definition = {
                source,
                ...(/\.(step|stp)$/i.test(source) && (await yesNo(ui, 'Preserve STEP assembly?'))
                    ? { assembly: true }
                    : {}),
            };
        }
        objects.push({ name, ...definition, ...(await placement(ui)) });
    } while (await yesNo(ui, 'Add another 3D body?'));
    return { version: 1, objects };
}
