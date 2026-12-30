import { readFile } from 'node:fs/promises';
import { t } from '../core/localization';
import { Argument, Parameter, PathField, Preset, Step, record, strings } from '../core/model';

function invalid(location: string): never {
    throw new Error(t('Invalid preset field {0}. See the CAD/CAM preset format in README.md.', location));
}

function optionalString(value: unknown): boolean {
    return value === undefined || typeof value === 'string';
}

function fields<T>(value: unknown, location: string, valid: (field: Record<string, unknown>) => boolean) {
    if (value === undefined) {
        return undefined;
    }
    if (!record(value)) {
        return invalid(location);
    }
    for (const [name, field] of Object.entries(value)) {
        if (
            !/^[a-zA-Z][\w-]*$/.test(name) ||
            !record(field) ||
            typeof field.label !== 'string' ||
            !field.label ||
            (field.optional !== undefined && typeof field.optional !== 'boolean') ||
            !valid(field)
        ) {
            invalid(`${location}.${name}`);
        }
    }
    return value as Record<string, T>;
}

function isArgument(value: unknown): value is Argument {
    return (
        typeof value === 'string' ||
        (record(value) && typeof value.when === 'string' && strings(value.values) && optionalString(value.equals))
    );
}

function parseStep(value: unknown, location: string): Step {
    if (
        !record(value) ||
        (value.app !== 'minicad' && value.app !== 'egp') ||
        !strings(value.command) ||
        value.command.some((word) => !/^[\w-]+$/.test(word) || word.startsWith('-')) ||
        !value.command.length ||
        (value.args !== undefined && (!Array.isArray(value.args) || !value.args.every(isArgument))) ||
        (value.inputs !== undefined && !strings(value.inputs)) ||
        !optionalString(value.cwd) ||
        !optionalString(value.report)
    ) {
        return invalid(location);
    }
    const bundle = value.bundle;
    if (
        bundle !== undefined &&
        (value.app !== 'minicad' ||
            value.command.join(' ') !== 'cam postprocess' ||
            !record(bundle) ||
            typeof bundle.source !== 'string' ||
            typeof bundle.program !== 'string' ||
            typeof bundle.manifest !== 'string')
    ) {
        return invalid(`${location}.bundle`);
    }
    return value as unknown as Step;
}

const pathField = (field: Record<string, unknown>) =>
    optionalString(field.path) &&
    (field.kind === undefined || field.kind === 'file' || field.kind === 'directory') &&
    (field.extensions === undefined || strings(field.extensions));

export function parsePresets(value: unknown, allowEmptySteps = false): Preset[] {
    if (!record(value) || value.version !== 1 || !Array.isArray(value.presets)) {
        return invalid('version or presets');
    }
    const ids = new Set<string>();
    return value.presets.map((item: unknown, index: number) => {
        const location = `presets[${index}]`;
        if (
            !record(item) ||
            typeof item.id !== 'string' ||
            !/^[a-z0-9][a-z0-9-]*$/.test(item.id) ||
            ids.has(item.id) ||
            typeof item.name !== 'string' ||
            !item.name ||
            !optionalString(item.description) ||
            !optionalString(item.cwd) ||
            !Array.isArray(item.steps) ||
            (!allowEmptySteps && !item.steps.length)
        ) {
            return invalid(location);
        }
        ids.add(item.id);
        const inputs = fields<PathField>(item.inputs, `${location}.inputs`, pathField);
        const outputs = fields<PathField>(item.outputs, `${location}.outputs`, pathField);
        const parameters = fields<Parameter>(
            item.parameters,
            `${location}.parameters`,
            (field) =>
                optionalString(field.default) &&
                (field.choices === undefined || strings(field.choices)) &&
                (field.prompt === undefined || typeof field.prompt === 'boolean'),
        );
        const names = [...Object.keys(inputs ?? {}), ...Object.keys(outputs ?? {}), ...Object.keys(parameters ?? {})];
        if (new Set([...names, 'workspaceFolder', 'outputDirectory', 'runDirectory']).size !== names.length + 3) {
            return invalid(`${location} (duplicate or reserved field name)`);
        }
        return {
            id: item.id,
            name: item.name,
            description: item.description as string | undefined,
            cwd: item.cwd as string | undefined,
            inputs,
            outputs,
            parameters,
            steps: item.steps.map((step: unknown, n: number) => parseStep(step, `${location}.steps[${n}]`)),
        };
    });
}

export async function loadPresets(filename: string, optional = false): Promise<Preset[]> {
    let source: string;
    try {
        source = await readFile(filename, 'utf8');
    } catch (error) {
        if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') {
            return [];
        }
        throw error;
    }
    try {
        return parsePresets(JSON.parse(source.replace(/^\uFEFF/, '')));
    } catch (error) {
        throw new Error(`${filename}: ${(error as Error).message}`, {
            cause: error,
        });
    }
}

export function expand(template: string, variables: Readonly<Record<string, string>>): string {
    return template.replace(/\$\{([\w-]+)\}/g, (_, key: string) => {
        if (!Object.hasOwn(variables, key)) {
            throw new Error(t('Unknown preset variable {0}.', key));
        }
        return variables[key];
    });
}
