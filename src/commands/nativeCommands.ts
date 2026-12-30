import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { t } from '../core/localization';
import { App } from '../core/model';

export type NativeValue = string | number | boolean | (string | number)[];

interface NativeArgument {
    name: string;
    type: 'path' | 'path-or-name' | 'string' | 'integer' | 'number' | 'boolean';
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
    readFileSync(path.join(__dirname, '../../native-commands.json'), 'utf8'),
);

function describe(app: App, name: string, definition: CommandDefinition) {
    return {
        id: `${app}.${name}`,
        app,
        subcommand: name.split('.'),
        description: t(definition.description),
        arguments: definition.arguments.map((key) => {
            const argument = catalogs[app].arguments[key];
            return argument.description ? { ...argument, description: t(argument.description) } : argument;
        }),
        exclusive: definition.exclusive,
    };
}

// Keep English search terms usable when the displayed catalog is localized.
export function englishNativeDescription(id: string) {
    const [app, ...parts] = id.split('.');
    if (app === 'minicad' || app === 'egp') return catalogs[app].commands[parts.join('.')]?.description;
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
    const visible = ([name]: [string, CommandDefinition]) => !(app === 'minicad' && name.startsWith('cam.library.'));
    if (!prefix) {
        return {
            app,
            version: catalog.version,
            commands: Object.entries(catalog.commands)
                .filter(visible)
                .map(([name, definition]) => ({
                    id: `${app}.${name}`,
                    description: t(definition.description),
                })),
        };
    }
    const commands = Object.entries(catalog.commands)
        .filter(visible)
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
        return [];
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
    function provide(name: string, value: NativeValue, negative = false) {
        if (provided.has(name)) throw new Error(t('Argument supplied more than once: {0}', name));
        provided.set(name, { value, negative });
    }
    const raw: string[] = [];
    for (const [name, value] of Object.entries(options)) {
        if (Array.isArray(value) && value.length === 0) continue;
        const word = name.replace(/^--?/, '').replaceAll('_', '-');
        const argument = command.arguments.find(
            (item) => item.name === word || item.flags?.some((flag) => flag.replace(/^--?/, '') === word),
        );
        if (!argument) {
            raw.push(...rawTokens(name.startsWith('-') ? name : `--${word}`, value));
            continue;
        }
        provide(argument.name, value, word.startsWith('no-') && argument.flags?.includes(`--${word}`));
    }
    const positionalArguments = command.arguments.filter((item) => !item.flags);
    const extra: string[] = [];
    for (const [index, value] of positionals.entries()) {
        const argument = positionalArguments[index];
        if (argument) {
            provide(argument.name, value);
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

// Identify a native leaf command, including the library's parent-level database option.
export function nativeCommandForArgv(app: App, args: readonly string[]) {
    for (const name of Object.keys(catalogs[app].commands)) {
        const command = describe(app, name, catalogs[app].commands[name]);
        let index = 0;
        if (
            command.subcommand.every((part, stage) => {
                if (args[index++] !== part) {
                    return false;
                }
                for (const argument of command.arguments.filter((item) => item.beforeSubcommand === stage + 1)) {
                    while (
                        argument.flags?.some((flag) => args[index] === flag || args[index]?.startsWith(flag + '='))
                    ) {
                        index += args[index].includes('=') ? 1 : 2;
                    }
                }
                return true;
            })
        ) {
            return { command, end: index };
        }
    }
}

// Do not guess whether an unknown argument is a path in a scoped invocation.
// Unrestricted CLI and interactive raw commands still pass it through unchanged.
export function nativePaths(app: App, args: readonly string[]): string[] {
    if (args.length === 1 && ['--help', '-h', '--version'].includes(args[0])) {
        return [];
    }
    if (
        ['--help', '-h'].includes(args.at(-1) ?? '') &&
        Object.keys(catalogs[app].commands).some((name) => name.startsWith(args.slice(0, -1).join('.') + '.'))
    ) {
        return [];
    }
    const match = nativeCommandForArgv(app, args);
    if (!match) {
        throw new Error(t('Cannot check paths for an unknown native command: {0}', args.join(' ')));
    }
    const { command, end } = match;
    const paths: string[] = [];
    // Parent-level options are currently used only by the MiniCAD tool library.
    for (let index = 0; index < end; index++) {
        const arg = args[index];
        if (arg === '--database') {
            paths.push(args[++index]);
        } else if (arg.startsWith('--database=')) {
            paths.push(arg.slice('--database='.length));
        }
    }
    const positionals: string[] = [];
    const flagLike = (value: string) => value.startsWith('-') && !/^-\d/.test(value);
    const invalid = (arg: string): never => {
        throw new Error(t('Cannot check paths for native argument: {0}', arg));
    };
    for (let index = end; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--') {
            positionals.push(...args.slice(index + 1));
            break;
        }
        if (!flagLike(arg)) {
            positionals.push(arg);
            continue;
        }
        const name = arg.split('=', 1)[0];
        let value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : undefined;
        let argument = command.arguments.find((item) => item.flags?.includes(name) && !item.beforeSubcommand);
        if (!argument && arg.startsWith('-o') && !arg.startsWith('--')) {
            argument = command.arguments.find((item) => item.flags?.includes('-o'));
            value = arg.slice(2).replace(/^=/, '');
        }
        if (!argument) {
            return invalid(arg);
        }
        if (argument.type === 'boolean') {
            continue;
        }
        const values = value === undefined ? [] : [value];
        const count = typeof argument.arity === 'number' ? argument.arity : 1;
        const multiple = argument.arity === '+' || argument.arity === '*';
        while ((multiple || values.length < count) && index + 1 < args.length && !flagLike(args[index + 1])) {
            values.push(args[++index]);
        }
        if (values.length < count && argument.arity !== '*') {
            return invalid(arg);
        }
        if (argument.type === 'path') {
            paths.push(...values);
        } else if (argument.type === 'path-or-name') {
            paths.push(...values.filter((value) => !argument.suggestions?.includes(value)));
        }
    }
    const fields = command.arguments.filter((item) => !item.flags);
    for (const [index, value] of positionals.entries()) {
        if (!fields[index]) {
            invalid(value);
        }
        if (fields[index].type === 'path') {
            paths.push(value);
        }
    }
    return paths;
}
