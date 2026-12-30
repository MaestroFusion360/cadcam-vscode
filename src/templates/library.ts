import { readFile, readdir, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { t } from '../core/localization';
import { record } from '../core/model';
import { expand, knownOperation, safeKey, Template } from './expand';

const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
const parameterPattern = /^[a-z][a-z0-9_]{0,63}$/;
const nonempty = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim());
const localized = (value: unknown) => record(value) && nonempty(value.en) && nonempty(value.ru);
const stringList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(nonempty) && new Set(value).size === value.length;
const only = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).every((key) => keys.includes(key));
const category = (value: unknown) => value === 'cad' || value === 'scene' || value === 'cam';

export function readTemplate(value: unknown, id: string): Template {
    const invalid = () => new Error(t('Invalid template schema: {0}', id));
    if (
        !record(value) ||
        value.id !== id ||
        !idPattern.test(id) ||
        !localized(value.title) ||
        !localized(value.description) ||
        !localized(value.notes) ||
        !stringList(value.tags) ||
        !stringList(value.requires) ||
        !value.requires.length ||
        value.units !== 'mm' ||
        !category(value.category) ||
        !record(value.parameters) ||
        !Array.isArray(value.constraints) ||
        !record(value.recipe) ||
        value.recipe.version !== 1 ||
        !only(value, [
            'id',
            'title',
            'description',
            'tags',
            'category',
            'units',
            'parameters',
            'constraints',
            'recipe',
            'requires',
            'source',
            'notes',
        ])
    )
        throw invalid();
    const template = value as unknown as Template;
    if (
        Object.keys(template.parameters).length > 128 ||
        template.constraints.length > 128 ||
        !template.requires.every((name) => knownOperation(template.category, name))
    )
        throw invalid();
    for (const [name, spec] of Object.entries(value.parameters)) {
        if (
            !parameterPattern.test(name) ||
            !safeKey(name) ||
            !record(spec) ||
            typeof spec.type !== 'string' ||
            !['number', 'integer', 'boolean', 'choice'].includes(spec.type) ||
            typeof spec.unit !== 'string' ||
            !localized(spec.description) ||
            !Object.hasOwn(spec, 'default') ||
            !only(spec, ['type', 'unit', 'min', 'max', 'default', 'choices', 'description'])
        )
            throw invalid();
        if (spec.type === 'number' || spec.type === 'integer') {
            if (
                typeof spec.min !== 'number' ||
                typeof spec.max !== 'number' ||
                !Number.isFinite(spec.min) ||
                !Number.isFinite(spec.max) ||
                spec.min > spec.max ||
                (spec.type === 'integer' && (!Number.isSafeInteger(spec.min) || !Number.isSafeInteger(spec.max))) ||
                'choices' in spec
            )
                throw invalid();
        } else if (
            'min' in spec ||
            'max' in spec ||
            (spec.type === 'choice' ? !stringList(spec.choices) || !spec.choices.length : 'choices' in spec)
        )
            throw invalid();
    }
    for (const constraint of template.constraints) {
        if (
            !record(constraint) ||
            !nonempty(constraint.expr) ||
            !localized(constraint.message) ||
            !only(constraint, ['expr', 'message'])
        )
            throw invalid();
    }
    if (template.category === 'cam') {
        if (
            !record(value.source) ||
            typeof value.source.template !== 'string' ||
            !idPattern.test(value.source.template) ||
            !stringList(value.source.layers) ||
            !value.source.layers.length ||
            !only(value.source, ['template', 'layers'])
        )
            throw invalid();
    } else if (value.source !== undefined) throw invalid();
    const result = expand(template);
    if (result.errors.length) throw new Error(`${invalid().message}\n${result.errors.join('\n')}`);
    return template;
}

export async function loadLibrary(root: string) {
    const library = new Map<string, Template>();
    const entries = await readdir(root, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        if (!entry.isDirectory()) continue;
        const file = path.join(root, entry.name, 'template.json');
        if ((await stat(file)).size > 512 * 1024) throw new Error(t('Template exceeds complexity limit.'));
        const template = readTemplate(JSON.parse(await readFile(file, 'utf8')), entry.name);
        library.set(template.id, template);
    }
    for (const template of library.values()) {
        if (!template.source) continue;
        const source = library.get(template.source.template);
        const actions = source && expand(source).recipe.actions;
        if (
            !source ||
            source.category !== 'cad' ||
            !Array.isArray(actions) ||
            !template.source.layers.every((layer) =>
                actions.some((action: unknown) => record(action) && action.op === 'layer' && action.name === layer),
            )
        )
            throw new Error(t('Invalid CAM template source: {0}', template.id));
    }
    return library;
}

export function getTemplate(library: ReadonlyMap<string, Template>, id: unknown) {
    const template = typeof id === 'string' ? library.get(id) : undefined;
    if (!template) throw new Error(t('Unknown template: {0}', String(id)));
    return template;
}

export function listTemplates(library: ReadonlyMap<string, Template>, input: unknown) {
    if (
        !record(input) ||
        !only(input, ['query', 'tags', 'category']) ||
        (input.query !== undefined && (typeof input.query !== 'string' || input.query.length > 256)) ||
        (input.tags !== undefined && !stringList(input.tags)) ||
        (input.category !== undefined && !category(input.category))
    )
        throw new Error(t('Invalid template search.'));
    const query = typeof input.query === 'string' ? input.query.toLowerCase().trim().split(/\s+/) : [];
    const tags = Array.isArray(input.tags) ? input.tags.map((tag: string) => tag.toLowerCase()) : [];
    return [...library.values()]
        .filter((template) => {
            const haystack = [
                template.id,
                template.title.en,
                template.title.ru,
                template.description.en,
                template.description.ru,
                ...template.tags,
            ]
                .join(' ')
                .toLowerCase();
            return (
                (!input.category || template.category === input.category) &&
                query.every((word) => haystack.includes(word)) &&
                tags.every((tag) => template.tags.some((value) => value.toLowerCase() === tag))
            );
        })
        .map(({ id, title, description, category, tags: templateTags, units }) => ({
            id,
            title,
            description,
            category,
            tags: templateTags,
            units,
        }));
}
