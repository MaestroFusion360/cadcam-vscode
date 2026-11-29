import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { t } from './localization';
import { App } from './model';

export type NativeValue = string | number | boolean | (string | number)[];

interface NativeArgument {
    name: string;
    type: 'path' | 'string' | 'integer' | 'number' | 'boolean';
    flags?: string[];
    required?: boolean;
    arity?: number | '?' | '+' | '*';
    choices?: (string | number)[];
    default?: NativeValue;
    description?: string;
    suggestions?: string[];
    beforeSubcommand?: number;
}

interface CommandDefinition {
    description: string;
    arguments: string[];
    exclusive?: { arguments: string[]; required?: boolean }[];
}

interface ApplicationCatalog {
    version: string;
    arguments: Record<string, NativeArgument>;
    commands: Record<string, CommandDefinition>;
}

const catalogs: Record<App, ApplicationCatalog> = JSON.parse(
    readFileSync(path.join(__dirname, '../native-commands.json'), 'utf8'),
);

function describe(app: App, name: string, definition: CommandDefinition) {
    return {
        id: `${app}.${name}`,
        app,
        subcommand: name.split('.'),
        description: definition.description,
        arguments: definition.arguments.map((argument) => catalogs[app].arguments[argument]),
        exclusive: definition.exclusive,
    };
}

export function nativeCommand(id: string) {
    const [app, ...parts] = id.split('.');
    if (app === 'minicad' || app === 'egp') {
        const name = parts.join('.');
        if (Object.hasOwn(catalogs[app].commands, name)) {
            return describe(app, name, catalogs[app].commands[name]);
        }
    }
}

export function listNativeCommands(app: App, subcommand: string[] = []) {
    const catalog = catalogs[app];
    const prefix = subcommand.join('.');
    if (!prefix) {
        return {
            app,
            version: catalog.version,
            commands: Object.entries(catalog.commands).map(([name, definition]) => ({
                id: `${app}.${name}`,
                description: definition.description,
            })),
        };
    }
    const commands = Object.entries(catalog.commands)
        .filter(([name]) => name === prefix || name.startsWith(prefix + '.'))
        .map(([name, definition]) => describe(app, name, definition));
    if (!commands.length) {
        throw new Error(t('Unknown native command: {0}', `${app}.${prefix}`));
    }
    return { app, version: catalog.version, commands };
}

// Tokens for a flag that the bundled catalog does not describe. The native
// application validates its own arguments, so a new native flag keeps working
// without a catalog update.
function rawTokens(flag: string, value: NativeValue) {
    const values = Array.isArray(value) ? value : [value];
    if (!values.length) {
        return [flag];
    }
    if (values.length === 1) {
        const [only] = values;
        if (typeof only === 'boolean') {
            return only ? [flag] : [];
        }
        return [`${flag}=${String(only)}`];
    }
    return [flag, ...values.map(String)];
}

export function nativeArgv(
    command: NonNullable<ReturnType<typeof nativeCommand>>,
    options: Record<string, NativeValue> = {},
    positionals: string[] = [],
) {
    const provided = new Map<string, { value: NativeValue; negative?: boolean }>();
    const raw: string[] = [];
    for (const [name, value] of Object.entries(options)) {
        const word = name.replace(/^--?/, '').replaceAll('_', '-');
        const argument = command.arguments.find(
            (item) => item.name === word || item.flags?.some((flag) => flag.replace(/^--?/, '') === word),
        );
        if (!argument) {
            raw.push(...rawTokens(name.startsWith('-') ? name : `--${word}`, value));
            continue;
        }
        provided.set(argument.name, {
            value,
            negative: word.startsWith('no-') && argument.flags?.includes(`--${word}`),
        });
    }
    const positionalArguments = command.arguments.filter((item) => !item.flags);
    const extra: string[] = [];
    for (const [index, value] of positionals.entries()) {
        const argument = positionalArguments[index];
        if (argument) {
            provided.set(argument.name, { value });
        } else {
            extra.push(value);
        }
    }

    const flags = command.subcommand.map((): string[] => []);
    const sources: string[] = [];
    for (const argument of command.arguments) {
        const input = provided.get(argument.name);
        if (!input) {
            continue;
        }
        const { value, negative } = input;
        const flag = argument.flags?.[0];
        const stage = flags[(argument.beforeSubcommand ?? command.subcommand.length) - 1];
        if (argument.type === 'boolean') {
            const off = argument.flags?.find((option) => option.startsWith('--no-'));
            const enabled = value !== false && value !== 'false' && value !== 0;
            if (negative) {
                if (enabled && off) {
                    stage.push(off);
                }
            } else if (enabled && flag) {
                stage.push(flag);
            } else if (off) {
                stage.push(off);
            }
            continue;
        }
        const values = (Array.isArray(value) ? value : [value]).map(String);
        if (!flag) {
            sources.push(...values);
        } else if (values.length <= 1) {
            stage.push(`${flag}=${values[0] ?? ''}`);
        } else {
            stage.push(flag, ...values);
        }
    }
    flags[flags.length - 1].push(...raw);
    sources.push(...extra);
    return [
        ...command.subcommand.flatMap((part, index) => [part, ...flags[index]]),
        ...(sources.length ? ['--', ...sources] : []),
    ];
}
