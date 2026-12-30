import { t } from '../core/localization';
import { record } from '../core/model';
import { CAD_MAP, CAM_OPERATION_KINDS, SCENE_ACTION_MAP, SCENE_MAP, validateCad } from '../catalog/opCatalog';
import { SOLID_BOOLEANS } from '../minicad/sceneContract';
import { validateEditorScene } from '../recipeEditor/sceneTransform';
import { evaluateExpression, ParameterValue } from './expression';
import { expandCadArrays } from './cadArrays';

export type Localized = { en: string; ru: string };
export type Category = 'cad' | 'scene' | 'cam';
export type Parameter = {
    type: 'number' | 'integer' | 'boolean' | 'choice';
    unit: string;
    min?: number;
    max?: number;
    default: ParameterValue;
    choices?: string[];
    description: Localized;
};
export interface Template {
    id: string;
    title: Localized;
    description: Localized;
    tags: string[];
    category: Category;
    units: 'mm';
    parameters: Record<string, Parameter>;
    constraints: { expr: string; message: Localized }[];
    recipe: Record<string, unknown>;
    requires: string[];
    source?: { template: string; layers: string[] };
    notes: Localized;
}

const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype']);
export function safeKey(key: string) {
    return !forbiddenKeys.has(key);
}
export function knownOperation(category: Category, name: string) {
    if (category === 'cad') return CAD_MAP.has(name);
    if (category === 'cam') return CAM_OPERATION_KINDS.some((kind) => kind === name);
    return SCENE_MAP.has(name) || SCENE_ACTION_MAP.has(name) || SOLID_BOOLEANS.includes(name);
}

function parameterValue(name: string, spec: Parameter, value: unknown): ParameterValue {
    const invalid = () => new Error(t('Invalid template parameter: {0}', name));
    if (spec.type === 'boolean') {
        if (typeof value !== 'boolean') throw invalid();
        return value;
    }
    if (spec.type === 'choice') {
        if (typeof value !== 'string' || !spec.choices?.includes(value)) throw invalid();
        return value;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) throw invalid();
    if (spec.type === 'integer' && !Number.isSafeInteger(value)) throw invalid();
    if ((spec.min !== undefined && value < spec.min) || (spec.max !== undefined && value > spec.max)) throw invalid();
    return value;
}

const rounded = (value: number) => {
    if (!Number.isFinite(value)) throw new Error(t('Recipe dimensions must be finite.'));
    const result = Number(value.toFixed(9));
    return Object.is(result, -0) ? 0 : result;
};

function validateRecipe(template: Template, recipe: Record<string, unknown>): string[] {
    const errors: string[] = [];
    const required = new Set<string>();
    const add = (value: unknown) => {
        if (typeof value !== 'string' || !knownOperation(template.category, value)) {
            errors.push(t('Invalid template operation: {0}', String(value)));
        } else required.add(value);
    };
    if (template.category === 'cad') {
        errors.push(...validateCad(recipe));
        if (Array.isArray(recipe.actions)) {
            for (const action of recipe.actions) add(record(action) ? action.op : undefined);
        }
    } else if (template.category === 'scene') {
        errors.push(...validateEditorScene(recipe));
        if (Array.isArray(recipe.objects)) {
            for (const body of recipe.objects) {
                // Packaged templates are self-contained; imported paths are not template inputs.
                add(record(body) ? (body.primitive ?? body.boolean) : undefined);
            }
        }
        if (Array.isArray(recipe.actions)) {
            for (const action of recipe.actions) {
                add(record(action) ? action.op : undefined);
                if (record(action) && action.op === 'create') add(action.primitive);
            }
        }
    } else {
        // CAM has no complete local validator. Validate the envelope, known kinds and tool references;
        // native validation still needs the source drawing and MiniCAD.
        if (
            recipe.version !== 1 ||
            !record(recipe.setup) ||
            !record(recipe.tools) ||
            !Array.isArray(recipe.operations) ||
            !recipe.operations.length
        ) {
            errors.push(t('Invalid CAM template recipe.'));
        } else {
            for (const operation of recipe.operations) {
                if (!record(operation) || !record(operation.parameters) || typeof operation.name !== 'string') {
                    errors.push(t('Invalid CAM template recipe.'));
                    continue;
                }
                add(operation.kind);
                if (typeof operation.tool !== 'string' || !Object.hasOwn(recipe.tools, operation.tool))
                    errors.push(t('Invalid CAM template recipe.'));
                if (
                    !record(operation.select) ||
                    !Array.isArray(operation.select.layers) ||
                    !operation.select.layers.length ||
                    !operation.select.layers.every(
                        (layer: unknown) => typeof layer === 'string' && template.source?.layers.includes(layer),
                    )
                )
                    errors.push(t('Invalid CAM template recipe.'));
            }
        }
    }
    if (required.size !== template.requires.length || template.requires.some((operation) => !required.has(operation)))
        errors.push(t('Template requirements do not match its recipe.'));
    return errors;
}

export function expand(template: Template, input: unknown = {}, locale: keyof Localized = 'en') {
    if (!record(input)) throw new Error(t('Template parameter values must be an object.'));
    const values: Record<string, ParameterValue> = Object.create(null);
    for (const name of Object.keys(input)) {
        if (!Object.hasOwn(template.parameters, name)) throw new Error(t('Unknown template parameter: {0}', name));
    }
    const parameters = Object.entries(template.parameters).map(([name, spec]) => {
        const supplied = Object.hasOwn(input, name);
        const raw = parameterValue(name, spec, supplied ? input[name] : spec.default);
        const value = typeof raw === 'number' ? parameterValue(name, spec, rounded(raw)) : raw;
        values[name] = value;
        return { name, value, source: supplied ? 'supplied' : 'default', unit: spec.unit };
    });
    for (const constraint of template.constraints) {
        if (!evaluateExpression(constraint.expr, values, true)) {
            throw new Error(t('Template constraint failed: {0}', constraint.message[locale]));
        }
    }
    let nodes = 0;
    function substitute(value: unknown, depth: number, roundNumber = rounded): unknown {
        if (++nodes > 10000 || depth > 40) throw new Error(t('Template exceeds complexity limit.'));
        if (typeof value === 'string') {
            if (!value.includes('${')) return value;
            const match = /^\$\{([^{}]+)\}$/.exec(value);
            if (!match || match[1].length > 256)
                throw new Error(t('Invalid template expression: {0}', value.slice(0, 256)));
            const expression = match[1].trim();
            if (Object.hasOwn(values, expression)) {
                const result = values[expression];
                return typeof result === 'number' ? roundNumber(result) : result;
            }
            return roundNumber(evaluateExpression(expression, values) as number);
        }
        if (typeof value === 'number') return roundNumber(value);
        if (Array.isArray(value)) return value.map((item: unknown) => substitute(item, depth + 1));
        if (record(value)) {
            return Object.fromEntries(
                Object.entries(value).map(([key, item]) => {
                    if (!safeKey(key) || key.includes('${')) throw new Error(t('Invalid template key: {0}', key));
                    // Rounding pitch before multiplying by the row or column accumulates error.
                    const isPitch =
                        template.category === 'cad' &&
                        value.op === 'array' &&
                        value.kind === 'rectangular' &&
                        (key === 'dx' || key === 'dy');
                    return [key, substitute(item, depth + 1, isPitch ? (number) => number : rounded)];
                }),
            );
        }
        if (value === null || typeof value === 'boolean') return value;
        throw new Error(t('Invalid template value.'));
    }
    const recipe = substitute(template.recipe, 0);
    if (!record(recipe)) throw new Error(t('Invalid template value.'));
    if (template.category === 'cad' && Array.isArray(recipe.actions))
        recipe.actions = expandCadArrays(recipe.actions, rounded);
    return {
        recipe,
        parameters,
        errors: validateRecipe(template, recipe),
        validation: template.category === 'cam' ? 'local-structure-only' : 'local-contract-only',
        nativeValidated: false,
    };
}
