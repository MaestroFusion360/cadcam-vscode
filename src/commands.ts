import { operations } from './adapters';
import { t } from './localization';
import { App, Preset, RunOptions, RunResult, Settings, record, strings } from './model';
import { loadPresets } from './presets';
import { Prompts, execute, preparePreset, rawJob } from './workflow';

export interface Invocation extends RunOptions {
    preset?: string;
    args?: string[];
}

export interface CommandPrompts extends Prompts {
    preset(presets: Preset[]): Promise<Preset | undefined>;
    args(app: App): Promise<string[] | undefined>;
    presetError(error: unknown): void;
}

type Jobs = Parameters<typeof execute>[0];
type Run = (name: string, jobs: Jobs, directory?: string) => Promise<RunResult>;
type CommandText = (id: string) => { title: string; description: string };

const byId = new Map(operations.map((operation) => [operation.id, operation]));
const rawApps = new Map<string, App>([
    ['runMiniCadCommand', 'minicad'],
    ['runEgpCommand', 'egp'],
]);
export const commandIds = [...byId.keys(), ...rawApps.keys(), 'runPreset'];

export const cancelled = (): RunResult => ({ status: 'cancelled', steps: [], files: [] });

export function parseInvocation(value: unknown): Invocation {
    if (!record(value)) {
        throw new Error(t('Supply a command request as a JSON object.'));
    }
    for (const key of ['inputs', 'outputs', 'parameters']) {
        const fields = value[key];
        if (
            fields !== undefined &&
            (!record(fields) || Object.values(fields).some((item) => typeof item !== 'string'))
        ) {
            throw new Error(t('Supply {0} as an object with string values.', key));
        }
    }
    for (const key of ['preset', 'cwd', 'outputDirectory', 'workspaceFolder']) {
        if (value[key] !== undefined && typeof value[key] !== 'string') {
            throw new Error(t('Supply {0} as a string.', key));
        }
    }
    if (value.args !== undefined && !strings(value.args)) {
        throw new Error(t('Supply args as a JSON array of strings.'));
    }
    return value;
}

function localizePreset(preset: Preset): Preset {
    function fields<T extends { label: string }>(items?: Record<string, T>) {
        return (
            items &&
            Object.fromEntries(Object.entries(items).map(([key, field]) => [key, { ...field, label: t(field.label) }]))
        );
    }
    return {
        ...preset,
        name: t(preset.name),
        description: preset.description && t(preset.description),
        inputs: fields(preset.inputs),
        outputs: fields(preset.outputs),
        parameters: fields(preset.parameters),
    };
}

export function createCommands(builtinPath: string, text: CommandText) {
    async function presets(settings: Settings, onError?: (error: unknown) => void) {
        const builtIn = (await loadPresets(builtinPath)).map(localizePreset);
        const byId = new Map(builtIn.map((preset) => [preset.id, preset]));
        try {
            for (const preset of await loadPresets(settings.presetsPath, true)) {
                byId.set(preset.id, preset);
            }
        } catch (error) {
            if (!onError) {
                throw error;
            }
            onError(error);
        }
        return byId;
    }

    // The catalog exposes the same fields and defaults that the command palette uses.
    async function list(settings: Settings) {
        const describe = ({ id, name, description, inputs, outputs, parameters }: Preset) => ({
            id,
            name,
            description,
            inputs,
            outputs,
            parameters,
        });
        const commands = commandIds.map((id) => {
            const { title: name, description } = text(id);
            const operation = byId.get(id);
            return operation
                ? describe(localizePreset({ ...operation, name, description }))
                : { id, name, description, app: rawApps.get(id) };
        });
        return { commands, presets: [...(await presets(settings)).values()].map(describe) };
    }

    async function invoke(
        command: string,
        request: Invocation,
        settings: Settings,
        run: Run,
        prompts?: CommandPrompts,
    ) {
        const id = command.replace(/^cadcam\./, '');
        const app = rawApps.get(id);
        if (app) {
            let args = request.args;
            if (args === undefined && prompts) {
                args = await prompts.args(app);
                if (args === undefined) {
                    return cancelled();
                }
            }
            if (args === undefined) {
                throw new Error(t('Supply args as a JSON array of strings.'));
            }
            return run(text(id).title, [rawJob(app, args, settings, request.cwd)]);
        }

        const operation = byId.get(id);
        let preset: Preset | undefined;
        if (operation) {
            preset = localizePreset({ ...operation, name: text(id).title });
        } else if (id === 'runPreset') {
            if (request.preset === undefined && !prompts) {
                throw new Error(t('Supply the preset ID in the preset field.'));
            }
            const available = await presets(settings, request.preset === undefined ? prompts?.presetError : undefined);
            if (request.preset !== undefined) {
                preset = available.get(request.preset);
                if (!preset) {
                    throw new Error(t('Preset not found: {0}', request.preset));
                }
            } else {
                preset = await prompts?.preset([...available.values()]);
            }
        } else {
            throw new Error(t('Unknown CAD/CAM command: {0}', command));
        }
        const plan = preset && (await preparePreset(preset, settings, request, prompts));
        return preset && plan ? run(preset.name, plan.jobs, plan.directory) : cancelled();
    }

    return { list, invoke };
}
