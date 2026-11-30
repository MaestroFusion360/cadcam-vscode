import { App, Argument, Parameter, PathField, Preset, Step } from './model';

const drawing: PathField = {
    label: 'Drawing or project',
    extensions: ['dxf', 'dwg', 'cnc'],
};
const recipe: PathField = { label: 'CAD or CAM recipe', extensions: ['json'] };
const scene: PathField = {
    label: 'MiniCAD 3D scene recipe (JSON)',
    extensions: ['json'],
};
const program: PathField = {
    label: 'NC program',
    extensions: ['nc', 'cnc', 'ptp', 'mpf', 'spf', 'tap', 'h', 'txt'],
};
const directory: PathField = { label: 'Input folder', kind: 'directory' };
const simulationBundle: PathField = {
    label: 'Simulation JSON manifest path (optional)',
    extensions: ['json'],
    optional: true,
};
const object: Parameter = {
    label: '3D object name (optional for a single-body scene)',
    optional: true,
};
const language: Parameter = {
    label: 'Machine language',
    choices: ['Auto', 'fanuc_mill', 'fanuc_turn'],
    default: 'Auto',
};
const mode: Parameter = {
    label: 'NC export mode',
    choices: ['expanded', 'full'],
    default: 'expanded',
};

function option(name: string, flag: string): Argument {
    return { when: name, values: [flag, `\${${name}}`] };
}
const objectOption = option('object', '--object');
const languageOptions: Argument[] = ['fanuc_mill', 'fanuc_turn'].map((value) => ({
    when: 'language',
    equals: value,
    values: ['--lang', value],
}));

function file(label: string, filename: string, ...extensions: string[]): PathField {
    return { label, path: filename, extensions };
}
const project = file('Output drawing or project', 'drawing.dxf', 'dxf', 'cnc');
const solid = file('Output 3D model', 'model.step', 'step', 'stp', 'stl');
const report = file('JSON report', 'report.json', 'json');
const folder: PathField = {
    label: 'Result folder',
    path: 'results',
    kind: 'directory',
};

function operation(
    app: App,
    id: string,
    command: string[],
    args: Argument[],
    inputs?: Preset['inputs'],
    output?: PathField,
    parameters?: Preset['parameters'],
    stdoutReport = false,
): Preset {
    const step: Step = {
        app,
        command,
        args,
        inputs: Object.keys(inputs ?? {})
            .filter((key) => !inputs?.[key].optional)
            .map((key) => '${' + key + '}'),
    };
    if (stdoutReport) {
        step.report = '${result}';
    } else if (output) {
        args.push('-o', '${result}');
    }
    return {
        id,
        name: id,
        inputs,
        outputs: output && { result: output },
        parameters,
        steps: [step],
    };
}

const mini = (
    id: string,
    command: string[],
    args: Argument[],
    inputs: Preset['inputs'],
    output: PathField,
    parameters?: Preset['parameters'],
    stdoutReport = false,
) => operation('minicad', id, command, [...args, '--json'], inputs, output, parameters, stdoutReport);
const egp = (
    id: string,
    command: string,
    args: Argument[],
    inputs: Preset['inputs'],
    output?: PathField,
    parameters?: Preset['parameters'],
) => operation('egp', id, [command], [...args, ...languageOptions], inputs, output, parameters);

export const operations = [
    // CAD geometry, recipes, dimensions, and drawing previews.
    mini(
        'inspectDrawing',
        ['inspect'],
        ['${source}'],
        { source: drawing },
        { ...report, path: 'drawing-report.json' },
        undefined,
        true,
    ),
    mini('createDrawing', ['cad', 'apply'], ['--new', '--recipe', '${recipe}'], { recipe }, project),
    mini(
        'applyCadRecipe',
        ['cad', 'apply'],
        ['${source}', '--recipe', '${recipe}'],
        { source: drawing, recipe },
        { ...project, path: 'applied.dxf' },
    ),
    mini(
        'generateDimensions',
        ['dimension'],
        ['${source}', '--dimension-mode', '${dimensionMode}'],
        { source: drawing },
        { ...project, path: 'dimensioned.dxf' },
        {
            dimensionMode: {
                label: 'Dimension mode',
                choices: ['coordinates', 'table', 'both'],
                default: 'both',
            },
        },
    ),
    mini(
        'renderDrawing',
        ['render'],
        ['${source}', option('sheet', '--sheet')],
        { source: drawing },
        file('SVG drawing', 'drawing.svg', 'svg'),
        {
            sheet: { label: 'Sheet name (optional, default: model)', optional: true },
        },
    ),
    // MiniCAD scene commands use the same JSON recipe for inspecting, exporting, and CAM transfer.
    mini('create3DModel', ['3d', 'apply'], ['${scene}', '--all'], { scene }, solid),
    mini(
        'inspect3DModel',
        ['3d', 'stats'],
        ['${scene}', objectOption],
        { scene },
        { ...report, path: 'scene-report.json' },
        { object },
        true,
    ),
    mini(
        'export3DModel',
        ['3d', 'apply'],
        ['${scene}', objectOption, { when: 'object', equals: '', values: ['--all'] }],
        { scene },
        { ...solid, path: 'export.step' },
        {
            object: {
                ...object,
                label: '3D object name (leave empty to export the entire scene)',
            },
        },
    ),
    mini(
        'transfer3DToCam',
        ['3d', 'to-cam'],
        ['${scene}', objectOption, option('drawing', '--drawing')],
        {
            scene,
            drawing: {
                ...drawing,
                optional: true,
                label: 'Existing drawing path (optional)',
            },
        },
        { ...project, path: 'reference.cnc' },
        { object },
    ),
    // CAM generation starts from a recipe. Recalculation and postprocessing use saved operations.
    mini(
        'generateCamOperations',
        ['cam', 'generate'],
        ['${source}', '--recipe', '${recipe}'],
        { source: drawing, recipe },
        { ...project, path: 'cam.cnc' },
    ),
    mini(
        'regenerateToolpath',
        ['cam', 'regenerate'],
        ['${source}'],
        { source: drawing },
        { ...project, path: 'regenerated.cnc' },
    ),
    mini(
        'calculateStockRemoval',
        ['cam', 'stock-removal'],
        ['${source}'],
        { source: drawing },
        { ...report, path: 'stock-removal.json' },
        undefined,
        true,
    ),
    mini(
        'postprocess',
        ['cam', 'postprocess'],
        [
            '${source}',
            ...['fanuc', 'itnc530', 'sin840d', 'amada_laser'].map((value) => ({
                when: 'postprocessor',
                equals: value,
                values: ['--postprocessor', value],
            })),
        ],
        { source: drawing },
        file('NC program', '${programName}', ...program.extensions!, 'iso', 'gcode'),
        {
            postprocessor: {
                label: 'Postprocessor',
                choices: ['Saved Setup', 'fanuc', 'itnc530', 'sin840d', 'amada_laser'],
                default: 'Saved Setup',
            },
            programName: { label: 'Suggested NC filename', default: 'program.nc', prompt: false },
        },
    ),
    // EGP analyzes, exports, and simulates the generated NC files.
    egp(
        'analyzeGCode',
        'analyze',
        ['${source}'],
        { source: program },
        { ...report, path: 'analysis.json' },
        {
            language,
        },
    ),
    egp(
        'exportNc',
        'export',
        ['${source}', '--format', 'nc', '--mode', '${mode}', option('targetProfile', '--target-dialect')],
        { source: program },
        file('NC export', 'export.nc', 'nc', 'mpf', 'h'),
        {
            language,
            mode,
            targetProfile: {
                label: 'Target post profile',
                choices: ['sinumerik_840d'],
                optional: true,
                prompt: false,
            },
        },
    ),
    egp(
        'exportDxf',
        'export',
        ['${source}', '--format', 'dxf'],
        { source: program },
        file('DXF export', 'toolpath.dxf', 'dxf'),
        { language },
    ),
    egp(
        'batchAnalysis',
        'batch',
        ['${source}'],
        { source: directory },
        { ...folder, path: 'analysis-results' },
        {
            language,
        },
    ),
    egp(
        'batchExport',
        'batch-export',
        ['${source}', '--format', '${format}'],
        { source: directory },
        { ...folder, path: 'export-results' },
        {
            language,
            format: { label: 'Export format', choices: ['nc', 'dxf'], default: 'nc' },
        },
    ),
    egp(
        'simulateNc',
        'simulate',
        ['${source}', option('bundle', '--bundle')],
        { source: program, bundle: simulationBundle },
        undefined,
        { language },
    ),
];

interface OperationVariant {
    parameter: string;
    equals: string;
    outputs: Record<string, Partial<PathField>>;
    parameters: Record<string, Partial<Parameter>>;
}

const variants: Record<string, OperationVariant[]> = {
    exportNc: [
        {
            parameter: 'targetProfile',
            equals: 'sinumerik_840d',
            outputs: { result: { path: 'converted.mpf', extensions: ['mpf'] } },
            parameters: { language: { default: 'fanuc_mill' } },
        },
    ],
};

export function applyOperationVariant(preset: Preset, parameters: Record<string, string> = {}): Preset {
    const variant = variants[preset.id]?.find(({ parameter, equals }) => parameters[parameter] === equals);
    if (!variant) {
        return preset;
    }
    return {
        ...preset,
        outputs: Object.fromEntries(
            Object.entries(preset.outputs ?? {}).map(([key, field]) => [key, { ...field, ...variant.outputs[key] }]),
        ),
        parameters: Object.fromEntries(
            Object.entries(preset.parameters ?? {}).map(([key, field]) => [
                key,
                { ...field, ...variant.parameters[key] },
            ]),
        ),
    };
}
