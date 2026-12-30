import * as path from 'node:path';
import { t } from '../core/localization';
import { PathField } from '../core/model';
import { nativeCommand, NativeValue } from './nativeCommands';

type Command = NonNullable<ReturnType<typeof nativeCommand>>;
type Argument = Command['arguments'][number];

export interface NativePromptHost {
    input(field: PathField): Promise<string | undefined>;
    output(field: PathField, suggested: string): Promise<string | undefined>;
    value(argument: Argument, label: string): Promise<NativeValue | undefined>;
}

const labels: Record<string, string> = {
    source: 'Source drawing or CNC project',
    file: 'Input file',
    scene: '3D scene recipe',
    output: 'Output file',
    report: 'Report file',
    recipe: 'Recipe file',
    query: 'Selection query file',
    target: 'Target CNC project',
    database: 'Tool library database',
    kind: 'Tool kind',
    operations: 'Operation IDs in execution order',
    number: 'Tool number',
    key: 'Library record key',
};

export function nativeArgumentLabel(argument: Argument) {
    return t(labels[argument.name] ?? argument.name);
}

function fileField(command: Command, argument: Argument): PathField {
    const name = argument.name;
    const field: PathField = { label: nativeArgumentLabel(argument) };
    if (['directory', 'output-dir'].includes(name)) field.kind = 'directory';
    else if (['recipe', 'scene', 'query', 'bundle', 'kinematics-map'].includes(name)) field.extensions = ['json'];
    else if (name === 'report') field.extensions = ['json'];
    else if (name === 'target') field.extensions = ['cnc'];
    else if (name === 'source' && command.id.startsWith('minicad.cam.')) field.extensions = ['cnc', 'dxf'];
    else if (name === 'file' && command.id.startsWith('minicad.cam.library.')) field.extensions = ['json'];
    if (name === 'output') {
        if (command.id === 'minicad.cam.export-excel') field.extensions = ['xlsx'];
        else if (command.id.startsWith('minicad.cam.')) field.extensions = ['cnc'];
    }
    return field;
}

function isOutput(command: Command, argument: Argument) {
    return (
        ['output', 'output-dir', 'report', 'html'].includes(argument.name) ||
        (command.id === 'minicad.cam.library.export' && argument.name === 'file')
    );
}

export async function promptNativeCommand(command: Command, host: NativePromptHost, outputDirectory: string) {
    const options: Record<string, NativeValue> = {};
    if (command.arguments.some(({ name }) => name === 'json')) options.json = true;
    const fields = command.arguments.filter(({ name }) => !['help', 'json'].includes(name));
    // Input files come first, output destinations last, matching the guided operations.
    const required = fields
        .filter(({ required }) => required)
        .sort((a, b) => Number(isOutput(command, a)) - Number(isOutput(command, b)));
    async function ask(argument: Argument) {
        let value: NativeValue | undefined;
        if (argument.type === 'path') {
            const field = fileField(command, argument);
            const extension = field.extensions?.[0] ?? (argument.name === 'report' ? 'json' : 'json');
            value = isOutput(command, argument)
                ? await host.output(field, path.join(outputDirectory, `${argument.name}.${extension}`))
                : await host.input(field);
        } else {
            value = await host.value(argument, nativeArgumentLabel(argument));
        }
        if (value === undefined) return false;
        options[argument.name] = value;
        return true;
    }
    for (const argument of required) if (!(await ask(argument))) return;
    return { options };
}
