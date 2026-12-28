import { applyOperationVariant, operations } from './adapters';
import { t } from './localization';
import {
    directModelPreset,
    GeneratedRecipe,
    prepareMiniCad,
    profileArguments,
    validationArguments,
    withRecipeFile,
    writeRecipe,
} from './minicad/interactive';
import { RecipeCancelled, RecipePrompts } from './minicad/recipePrompts';
import { writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { assertWithinRoots, repeatCliOutputs } from './destinations';
import { App, Preset, RunOptions, RunResult, Settings, record, strings, reportFromStdout } from './model';
import { NativeValue, listNativeCommands, nativeArgv, nativeCommand, englishNativeDescription } from './nativeCommands';
import { loadPresets } from './presets';
import { loadUserPresets } from './recipeStore';
import { resolveWorkingDirectory } from './settings';
import { Job, Prompts, execute, preparePreset, rawJob } from './workflow';
import { CAM_OPERATION_KINDS, publicCatalog } from './opCatalog';
import { readAgentReport } from './agentResult';

export interface Invocation extends RunOptions {
    preset?: string;
    openPreview?: boolean;
    previewSteps?: boolean;
    args?: string[];
    app?: App;
    subcommand?: string[];
    positionals?: string[];
    options?: Record<string, NativeValue>;
    generatedRecipe?: GeneratedRecipe;
    generatedDrawing?: string;
    query?: string;
    commandIds?: string[];
    recipeFormat?: keyof typeof formats;
    workflow?: 'drawing-cam';
}

export interface CommandPrompts extends Prompts {
    miniCad?: RecipePrompts;
    preset(presets: Preset[]): Promise<Preset | undefined>;
    args(app: App): Promise<string[] | undefined>;
    native?(
        command: NonNullable<ReturnType<typeof nativeCommand>>,
    ): Promise<Pick<Invocation, 'options' | 'positionals'> | undefined>;
    presetError(error: unknown): void;
    savePreset?(id: string): Promise<boolean>;
}

type Run = (
    name: string,
    jobs: Job[],
    directory?: string,
    resolved?: Invocation,
    preset?: boolean,
    signal?: AbortSignal,
) => Promise<RunResult>;
type CommandText = (id: string) => { title: string; description: string };

const byId = new Map(operations.map((operation) => [operation.id, operation]));
const rawApps = new Map<string, App>([
    ['runMiniCadCommand', 'minicad'],
    ['runEgpCommand', 'egp'],
]);
export const engineeringResourceProviders = {
    'minicad-milling': { app: 'minicad', args: ['cam', 'library', 'list', '--kind', 'milling', '--json'] },
    'minicad-turning': { app: 'minicad', args: ['cam', 'library', 'list', '--kind', 'turning', '--json'] },
    'egp-milling': { app: 'egp', args: ['catalog', '--resource', 'milling', '--action', 'list'] },
    'egp-turning': { app: 'egp', args: ['catalog', '--resource', 'turning', '--action', 'list'] },
    'egp-kinematics': { app: 'egp', args: ['catalog', '--resource', 'kinematics', '--action', 'list'] },
    'egp-templates': { app: 'egp', args: ['catalog', '--resource', 'templates', '--action', 'list'] },
    'egp-generators': { app: 'egp', args: ['catalog', '--resource', 'generators', '--action', 'list'] },
} satisfies Record<string, { app: App; args: string[] }>;

export const nativeCommandIds = (['minicad', 'egp'] as const).flatMap((app) =>
    listNativeCommands(app).commands.map(({ id }) => id),
);

export const commandIds = [...byId.keys(), ...rawApps.keys(), 'runPreset'];

export function commandApplication(id: string): App | undefined {
    return byId.get(id)?.steps[0]?.app ?? rawApps.get(id) ?? nativeCommand(id)?.app;
}

// Folder commands (batch analysis/export) never take the active file as an input.
export function commandScope(id: string): 'folder' | undefined {
    return byId.get(id)?.inputs?.source?.kind === 'directory' ? 'folder' : undefined;
}

// Only restrict contextual commands. Commands that start a new document can
// still run with an unrelated editor open.
export function miniCadCommandFormats(id: string): string[] | undefined {
    if (commandApplication(id) !== 'minicad') return;
    if (id === 'inspect3DModel' || id === 'export3DModel') return ['json', 'step', 'stp', 'stl'];
    if (['postprocess', 'regenerateToolpath', 'calculateStockRemoval'].includes(id)) return ['dxf', 'cnc'];
    return byId.get(id)?.inputs?.source?.extensions;
}

async function postprocessFilename(
    settings: Settings,
    request: Invocation,
    variables: Readonly<Record<string, string>>,
    inspect?: (args: string[]) => Promise<unknown>,
    signal?: AbortSignal,
) {
    if (variables.programName) {
        return variables.programName;
    }
    let postprocessor: unknown = variables.postprocessor;
    if (postprocessor === 'Saved Setup') {
        const job = rawJob(
            'minicad',
            ['cam', 'list', '--json', '--summary', '--', variables.source],
            settings,
            request.cwd,
        );
        let report: unknown;
        if (inspect) {
            report = await inspect(job.args);
        } else {
            const timeout = AbortSignal.timeout(60000);
            const result = await execute([job], settings, {
                signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
                log: () => undefined,
            });
            if (result.status === 'cancelled') {
                if (signal?.aborted) throw new RecipeCancelled();
                throw new Error(result.error ?? t('Operation cancelled.'));
            }
            if (result.status !== 'ok') throw new Error(result.error);
            report = result.steps[0]?.report;
        }
        if (!record(report) || (report.setup !== null && !record(report.setup))) {
            throw new Error(t('MiniCAD did not report the saved postprocessor.'));
        }
        postprocessor = report.setup?.postprocessor;
    }
    const extension = postprocessor === 'sin840d' ? 'mpf' : postprocessor === 'itnc530' ? 'h' : 'nc';
    return `program.${extension}`;
}

// Recipe formats accepted by the catalog commands. They live in the catalog so an
// agent can author inputs without reading the MiniCAD or EGP sources.
const recipeContracts = publicCatalog();
const formats = {
    cadRecipe: {
        description: 'Version 1 CAD recipe for createDrawing and applyCadRecipe.',
        root: '{"version": 1, "actions": [...]}',
        selection: {
            handles: ['Use DXF entity handles as the sole filter'],
            layers: ['Layer names'],
            types: ['DXF types'],
            contourFilters: recipeContracts.contourFields,
        },
        actions: Object.fromEntries(recipeContracts.operations.map(({ op, fields }) => [op, fields])),
        rules: 'Lengths are in millimetres and angles are in degrees. Trim segment mode requires one pick and cutters. The other trim modes require two picks. Fillet and chamfer take picks or corners. Requirements take items or template. Native CAD validation evaluates operations in order.',
        example: {
            version: 1,
            actions: [
                { op: 'layer', name: 'OUTLINE', color: 7 },
                { op: 'rectangle', start: [0, 0], end: [70, 50], layer: 'OUTLINE' },
            ],
        },
    },
    camRecipe: {
        description: 'Version 1 CAM recipe for generateCamOperations and for editing a saved project.',
        root: '{"version": 1, "setup": {...}, "tools": {...}, "operations": [...]}',
        operationKinds: [...CAM_OPERATION_KINDS],
        example: {
            version: 1,
            setup: { name: 'O1001', wcs: 'G54', lcs: 'wcs', stock: [-5, 75, -5, 55, -8, 0] },
            tools: { endMill: { tool: 1, diameter: 4, speed: 6000, feed: 400, plunge: 100 } },
            operations: [
                {
                    kind: 'contour',
                    name: 'Outside',
                    tool: 'endMill',
                    select: { layers: ['OUTLINE'] },
                    parameters: { bottom: -2, side: 'outside', lead_enabled: false },
                },
            ],
        },
    },
    sceneRecipe: {
        description:
            'Version 1 3D scene recipe for create3DModel, inspect3DModel, export3DModel and transfer3DToCam. A scene is built from primitives or STEP/STL sources. To build a solid from closed DXF profiles use minicad.3d.extrude (thickness), minicad.3d.revolve (axis and angle) or the dxf-to-step preset.',
        root: '{"version": 1, "objects": [...], "actions": [...]}',
        primitives: Object.fromEntries(recipeContracts.primitives.map(({ id, fields }) => [id, fields])),
        object: 'Each object has a unique name and one of primitive, source or boolean. Source is a STEP/STP/STL path relative to the recipe and can use assembly for STEP. A boolean specifies base and tool names of earlier objects.',
        transform: recipeContracts.transform,
        units: 'Millimetres and degrees. Primitives use the support plane. Transform rotations run in array order.',
        actions: Object.fromEntries(recipeContracts.sceneActions.map(({ op, fields }) => [op, fields])),
        topologySelectors: recipeContracts.topologySelectors,
        rules: 'Topology IDs start at one. Feature and history indices start at zero. Inspect topology with minicad 3d topology. Choose indices or a selector. Plain holes require diameter. Threaded holes use thread.diameter and thread.pitch. Blind holes require depth. Evaluate the ordered actions with minicad 3d stats.',
        exactness:
            'Primitive and STEP sources are exact B-Rep and export as exact STEP. STL sources and STL output are triangle meshes.',
        example: { version: 1, objects: [{ name: 'block', primitive: 'box', size: [70, 50, 10] }] },
    },
};

// Hard limits of the CAD/CAM surface. Stated explicitly so an agent stops
// searching the MiniCAD or EGP sources for an operation that does not exist.
const limits = [
    'A 3D scene recipe does not accept DXF. Closed DXF/CNC profiles are converted with minicad.3d.extrude (--thickness) or minicad.3d.revolve (--axis, --angle), or with the dxf-to-step preset; the same operation is the 3d extrude and 3d revolve command in the MiniCAD CLI.',
    'inspectDrawing returns a summary report (bounds, entity type counts, contour counts), not per-entity coordinates.',
    'The json-to-step preset takes a 3D scene recipe, not a DXF drawing.',
    'export3DModel exports one body when parameters.object is set and the whole scene when parameters.object is empty.',
    'Existing output files can be replaced. The extension enables native overwrite when supported. A STEP output needs a .step or .stp path.',
];

export const cancelled = (): RunResult => ({ status: 'cancelled', steps: [], files: [] });

export function parseInvocation(value: unknown): Invocation {
    if (!record(value)) {
        throw new Error(t('Supply a command request as a JSON object.'));
    }
    for (const key of ['openPreview', 'previewSteps']) {
        if (value[key] !== undefined && typeof value[key] !== 'boolean') {
            throw new Error(t('Supply {0} as a boolean.', key));
        }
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
    if (value.app !== undefined && value.app !== 'minicad' && value.app !== 'egp') {
        throw new Error(t('Select MiniCAD or EGP as the native application.'));
    }
    if (
        value.subcommand !== undefined &&
        (!strings(value.subcommand) || value.subcommand.some((part) => !/^[\w][\w-]*$/.test(part)))
    ) {
        throw new Error(t('Supply the native subcommand as an array of command names.'));
    }
    if (value.positionals !== undefined && !strings(value.positionals)) {
        throw new Error(t('Supply positionals as an array of strings.'));
    }
    if (
        value.options !== undefined &&
        (!record(value.options) ||
            Object.entries(value.options).some(
                ([name, option]) =>
                    !/^(?:--?)?[a-zA-Z][\w-]*$/.test(name) ||
                    !(Array.isArray(option)
                        ? option.every((item) => typeof item === 'string' || Number.isFinite(item))
                        : typeof option === 'string' || typeof option === 'boolean' || Number.isFinite(option)),
            ))
    ) {
        throw new Error(t('Supply named native arguments with string, number, boolean, or array values.'));
    }
    return value;
}

function nativeArguments(app: App, request: Invocation) {
    if (request.args !== undefined) {
        if (request.subcommand || request.positionals || request.options) {
            throw new Error(t('Choose either args or subcommand, positionals, and options.'));
        }
        return request.args;
    }
    if (!request.subcommand?.length) {
        return undefined;
    }
    const id = `${app}.${request.subcommand.join('.')}`;
    const command = nativeCommand(id);
    if (!command) {
        throw new Error(t('Unknown native command: {0}', id));
    }
    return nativeArgv(command, request.options, request.positionals);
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
    const builtInPresets = new WeakSet<Preset>();
    async function presets(settings: Settings, onError?: (error: unknown) => void) {
        const builtIn = (await loadPresets(builtinPath)).map(localizePreset);
        for (const preset of builtIn) builtInPresets.add(preset);
        const byId = new Map(builtIn.map((preset) => [preset.id, preset]));
        try {
            for (const preset of await loadUserPresets(settings)) {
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
    async function list(settings: Settings, request: Invocation) {
        const filtered =
            request.query !== undefined ||
            request.commandIds !== undefined ||
            request.recipeFormat !== undefined ||
            request.workflow !== undefined;
        if (request.app && !filtered) {
            return listNativeCommands(request.app, request.subcommand);
        }
        if (filtered) {
            if (
                request.app !== undefined ||
                request.subcommand !== undefined ||
                (request.query !== undefined &&
                    (typeof request.query !== 'string' || !request.query.trim() || request.query.length > 256)) ||
                (request.commandIds !== undefined &&
                    (!strings(request.commandIds) || !request.commandIds.length || request.commandIds.length > 16)) ||
                (request.recipeFormat !== undefined &&
                    (typeof request.recipeFormat !== 'string' || !Object.hasOwn(formats, request.recipeFormat))) ||
                (request.workflow !== undefined && request.workflow !== 'drawing-cam') ||
                (request.workflow !== undefined &&
                    (request.query !== undefined ||
                        request.commandIds !== undefined ||
                        request.recipeFormat !== undefined)) ||
                (request.query !== undefined && request.commandIds !== undefined)
            ) {
                throw new Error(
                    t('Invalid catalog filter. Use workflow alone, query or commandIds, and optionally recipeFormat.'),
                );
            }
        }
        const describe = ({ id, name, description, inputs, outputs, parameters, steps }: Preset) => ({
            id,
            name,
            description,
            inputs,
            outputs,
            parameters,
            steps: steps.map((step) => ({ app: step.app, command: step.command })),
        });
        const readReport = () => ({
            id: 'readReport',
            name: t('Read saved report'),
            description: t(
                'Read a saved agent report by reportId and JSON Pointer; parameters: reportId, path, offset, limit, layer, type, handle, properties.',
            ),
        });
        const commands = [
            ...commandIds.map((id) => {
                const { title: name, description } = text(id);
                const operation = byId.get(id);
                return operation
                    ? describe(localizePreset({ ...operation, name, description }))
                    : { id, name, description, app: rawApps.get(id) };
            }),
            readReport(),
        ];
        if (filtered) {
            const exact = (id: string) => {
                if (id === 'engineeringResources')
                    return {
                        id,
                        parameters: { provider: { choices: Object.keys(engineeringResourceProviders) } },
                        description: 'Read an engineering resource catalog from its native provider.',
                    };
                if (id === 'readReport') return readReport();
                const command = commands.find((item) => item.id === id) ?? nativeCommand(id);
                if (!command) throw new Error(t('Unknown CAD/CAM command: {0}', id));
                return command;
            };
            if (request.workflow === 'drawing-cam') {
                return {
                    workflow: request.workflow,
                    reportPaging: {
                        command: 'readReport',
                        parameters: {
                            reportId: '<reportId>',
                            path: '/contour_details',
                            offset: '0',
                            limit: '100',
                            layer: '<optional layer>',
                            type: '<optional type>',
                            handle: '<optional handle>',
                            properties: '<optional comma-separated property names>',
                        },
                    },
                    guidance: [
                        t(
                            'For an existing drawing, inspect its actual geometry before selecting machining operations. Use the inspection report, not a similarly named template or guessed layers.',
                        ),
                        t(
                            'Read steps[0].report.contour_details: handles, closed, layer, bbox, area and nesting where available. Select complete contour handle groups; exclude skipped or invalid profiles. If details are missing or truncated, do not guess.',
                        ),
                        t(
                            'A matching CAM template is optional. If it does not match the inspected geometry and layers, author a custom version 1 CAM recipe using select.handles. The request to prepare machining authorizes planning a custom recipe, not unconfirmed machining parameters or file writes.',
                        ),
                        t(
                            'Confirm stock, work offset, tools, depths, cutting conditions and intended output paths before saving the recipe with workspace editing tools. Replace example paths with actual workspace paths and use the requested postprocessor. Stop on errors or cancellation. Do not use shell commands or native help when the catalog supplies the fields.',
                        ),
                    ],
                    // Example paths are placeholders; the agent must substitute actual workspace paths.
                    requests: [
                        { command: 'minicad.inspect', options: { source: 'part.dxf', geometry: true, json: true } },
                        {
                            command: 'generateCamOperations',
                            inputs: { source: 'part.dxf', recipe: 'part-cam-recipe.json' },
                            outputs: { result: 'part.cnc' },
                        },
                        {
                            command: 'postprocess',
                            inputs: { source: 'part.cnc' },
                            parameters: { postprocessor: 'fanuc' },
                            outputs: { result: 'part.nc' },
                        },
                    ],
                    // Verification includes postprocessing and creates a matching manifest and report.
                    verification: {
                        guidance: t(
                            'When requested to verify FANUC machining, use this preset instead of the standalone postprocess step. Check simulation.completion and simulation.verdict; a GUI submission is not a completed verification.',
                        ),
                        request: {
                            command: 'runPreset',
                            preset: 'minicad-to-simulation',
                            inputs: { project: 'part.cnc' },
                            outputDirectory: 'verification',
                        },
                    },
                    commands: ['minicad.inspect', 'generateCamOperations', 'postprocess'].map(exact),
                    formats: { camRecipe: formats.camRecipe },
                    camAuthoring: {
                        selection: { handles: ['DXF_ENTITY_HANDLE'] },
                        setup: 'Use confirmed machine, name, wcs, lcs, postprocessor and stock [xmin,xmax,ymin,ymax,zmin,zmax] for milling.',
                        tool: 'A named tool has tool (number), diameter (mm), speed (rpm), feed and plunge (mm/min).',
                        commonParameters:
                            'top, bottom, safe (Z in mm), speed, feed, plunge, coolant; stepdown for contour and pocket.',
                        contour: 'side: inside/outside/center/left/right; direction: keep/cw/ccw; lead_enabled.',
                        pocket: 'side: inside/left/right; stepover, stock_xy, direction, pocket_order, keep_tool_down.',
                        drilling:
                            'cycle: G81/G82/G83/G84/G1/G0; retract (R plane), dwell_ms for G82/G83, peck_depth for G83, thread_pitch for G84.',
                        limits: 'These are fields used by the extension milling recipe builder, not a complete native CAM schema. Confirm parameters with the user; native calculation and machine verification are separate.',
                    },
                };
            }
            const selectedFormats = request.recipeFormat
                ? { formats: { [request.recipeFormat]: formats[request.recipeFormat] } }
                : {};
            if (request.commandIds) {
                return { commands: [...new Set(request.commandIds)].map(exact), ...selectedFormats };
            }
            if (request.query !== undefined) {
                const words = request.query.trim().toLowerCase().split(/\s+/);
                const index = [
                    ...commands.map(({ id, name, description }) => ({ id, name, description })),
                    ...(['minicad', 'egp'] as const).flatMap((app) => listNativeCommands(app).commands),
                ];
                return {
                    commands: index.filter((item) => {
                        const haystack = [...Object.values(item), englishNativeDescription(item.id)]
                            .join(' ')
                            .toLowerCase();
                        return words.every((word) => haystack.includes(word));
                    }),
                    ...selectedFormats,
                };
            }
            return selectedFormats;
        }
        return {
            usage: [
                t(
                    'Call cadcam_run_command with an id from commands, a preset id from presets, or a native id from nativeCommands. Call cadcam_list_commands with app and subcommand to expand one native command.',
                ),
                t(
                    'Catalog commands take inputs, outputs, parameters, cwd and outputDirectory. Native commands take options keyed by argument name (positionals included), positionals in catalog order, or subcommand plus options.',
                ),
                t(
                    'Relative request paths resolve against cwd (relative to workspaceFolder), or the configured workingDirectory when cwd is omitted. Existing outputs can be replaced.',
                ),
                t(
                    'For native commands, options.help true prints native CLI help. Unrestricted calls can pass flags missing from the catalog as raw keys; workspace-restricted calls require known catalog arguments so paths can be checked.',
                ),
                t(
                    'Recipe formats for CAD, CAM and 3D scene inputs are in formats. Do not read MiniCAD or EGP sources or documentation: everything needed to author an input is in this catalog.',
                ),
                t(
                    'runMiniCadCommand and runEgpCommand are part of CAD/CAM: pass the native argument array there when a catalog command does not cover an operation. Reading MiniCAD or EGP sources or project files is not required.',
                ),
                t(
                    'The result is JSON with status, steps, files, runDirectory and error. On success, a report parsed from stdout replaces its duplicate stdout. Diagnostic stdout and stderr are limited to 64 KiB each. Oversized structured reports are saved in full and returned with a reportId and collection paths. Use readReport with parameters.reportId and parameters.path to page or filter records.',
                ),
            ],
            examples: [
                {
                    description: t('Postprocess a project using its saved Setup.'),
                    request: {
                        command: 'minicad.cam.postprocess',
                        options: { source: 'part.cnc', output: 'part.nc' },
                    },
                },
                {
                    description: t('Convert a FANUC milling program to a Sinumerik MPF program.'),
                    request: {
                        command: 'exportNc',
                        inputs: { source: 'part.nc' },
                        parameters: { targetProfile: 'sinumerik_840d' },
                        outputs: { result: 'part.mpf' },
                    },
                },
                {
                    description: t(
                        'Create a STEP model from a 3D scene recipe. Write the formats.sceneRecipe example to plate-scene.json, then run this request.',
                    ),
                    request: {
                        command: 'create3DModel',
                        inputs: { scene: 'plate-scene.json' },
                        outputs: { result: 'plate.step' },
                    },
                },
                {
                    description: t('Extrude closed drawing profiles into a STEP model.'),
                    request: {
                        command: 'minicad.3d.extrude',
                        options: { source: 'plate.dxf', thickness: 10, output: 'plate.step' },
                    },
                },
            ],
            formats,
            limits,
            commands,
            engineeringResources: {
                command: 'engineeringResources',
                parameters: { provider: Object.keys(engineeringResourceProviders) },
            },
            nativeCommands: [listNativeCommands('minicad'), listNativeCommands('egp')],
            presets: [...(await presets(settings)).values()].map(describe),
        };
    }

    async function invoke(
        command: string,
        request: Invocation,
        settings: Settings,
        run: Run,
        prompts?: CommandPrompts,
        repeating = false,
        signal?: AbortSignal,
    ) {
        if (settings.allowedRoots) {
            const cwd = resolveWorkingDirectory(settings, request.cwd);
            await assertWithinRoots(settings.allowedRoots, [
                cwd,
                ...(request.outputDirectory ? [path.resolve(cwd, request.outputDirectory)] : []),
                ...Object.values(request.inputs ?? {})
                    .filter(Boolean)
                    .map((value) => path.resolve(cwd, value)),
                ...Object.values(request.outputs ?? {})
                    .filter(Boolean)
                    .map((value) => path.resolve(cwd, value)),
            ]);
        }
        async function nativeJob(app: App, args: string[]) {
            const job = rawJob(app, args, settings, request.cwd);
            if (!repeating || !prompts) {
                return job;
            }
            const next = await repeatCliOutputs(app, args, job.launcher.cwd ?? job.cwd, (output, suggested) =>
                prompts.output(
                    { label: t('Choose a new path for {0}', path.basename(output.path)), kind: output.kind },
                    suggested,
                ),
            );
            return next && (next === args ? job : { ...job, args: next, overwrite: false });
        }
        const id = command.replace(/^cadcam\./, '');
        if (id === 'engineeringResources') {
            const provider = request.parameters?.provider;
            if (!provider || !Object.hasOwn(engineeringResourceProviders, provider))
                throw Error('Select an engineering resource provider.');
            const resource = engineeringResourceProviders[provider as keyof typeof engineeringResourceProviders];
            const result = await run(t('Engineering Resources'), [
                rawJob(resource.app, resource.args, settings, request.cwd),
            ]);
            const step = result.steps.at(-1);
            if (result.status === 'ok' && step && step.report === undefined) {
                try {
                    step.report = JSON.parse(step.stdout);
                    step[reportFromStdout] = true;
                } catch {
                    return {
                        ...result,
                        status: 'error' as const,
                        error: 'Native resource catalog did not return JSON.',
                    };
                }
            }
            return result;
        }
        if (id === 'readReport') {
            return { status: 'ok' as const, steps: [], files: [], report: readAgentReport(request.parameters) };
        }
        const native = nativeCommand(id);
        if (native) {
            if (request.args || request.subcommand) {
                throw new Error(t('Use the named arguments for {0}.', id));
            }
            if (prompts?.native && request.options === undefined && request.positionals === undefined) {
                const supplied = await prompts.native(native);
                if (!supplied) return cancelled();
                request = { ...request, ...supplied };
            }
            const args = nativeArgv(native, request.options, request.positionals);
            const job = await nativeJob(native.app, args);
            return job
                ? run(id, [job], undefined, {
                      options: request.options,
                      positionals: request.positionals,
                      cwd: job.cwd,
                  })
                : cancelled();
        }
        const app = rawApps.get(id);
        if (app) {
            let args = nativeArguments(app, request);
            if (args === undefined && prompts) {
                args = await prompts.args(app);
                if (args === undefined) {
                    return cancelled();
                }
            }
            if (args === undefined) {
                throw new Error(t('Supply a native subcommand or an array of CLI arguments.'));
            }
            const job = await nativeJob(app, args);
            return job ? run(text(id).title, [job], undefined, { args: job.args, cwd: job.cwd }) : cancelled();
        }

        const operation = byId.get(id);
        let preset: Preset | undefined;
        if (operation) {
            preset = localizePreset({ ...operation, name: text(id).title });
            if (preset.parameters?.targetProfile) {
                const parameters = { ...request.parameters };
                const option = id === 'exportNc' ? 'mode' : 'format';
                const field = preset.parameters[option];
                const selection = parameters[option] ?? (prompts ? await prompts.parameter(field) : field.default);
                if (selection === undefined) {
                    return cancelled();
                }
                parameters[option] = selection;
                if (selection === (id === 'exportNc' ? 'expanded' : 'nc')) {
                    const profile =
                        parameters.targetProfile ??
                        (prompts ? await prompts.parameter(preset.parameters.targetProfile) : 'Auto');
                    if (profile === undefined) {
                        return cancelled();
                    }
                    parameters.targetProfile = profile;
                } else if (parameters.targetProfile && parameters.targetProfile !== 'Auto') {
                    throw new Error(t('Target post profiles require expanded NC export.'));
                } else {
                    parameters.targetProfile ??= 'Auto';
                }
                preset = applyOperationVariant(preset, parameters);
                if (preset.parameters?.language.prompt === false && parameters.language === 'Auto') {
                    parameters.language = 'fanuc_mill';
                }
                request = { ...request, parameters };
            }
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
            // An interactive editor may contain a newer definition than the catalog snapshot.
            if (preset && (await prompts?.savePreset?.(preset.id))) {
                const selectedId = preset.id;
                preset = (await presets(settings)).get(selectedId);
                if (!preset) {
                    throw new Error(t('Preset not found: {0}', selectedId));
                }
            }
        } else {
            throw new Error(t('Unknown CAD/CAM command: {0}', command));
        }
        if (!preset) return cancelled();
        const key = id === 'runPreset' && builtInPresets.has(preset) ? preset.id : id;
        if (operation) preset = directModelPreset(preset, request);
        try {
            const miniCad = prompts?.miniCad;
            const inspect = miniCad?.inspect;
            const scenePanel = miniCad?.scenePanel;
            if (
                id === 'inspect3DModel' &&
                prompts &&
                miniCad &&
                inspect &&
                scenePanel &&
                !request.outputs &&
                request.outputDirectory === undefined
            ) {
                let source = request.inputs?.source ?? request.inputs?.scene;
                if (!source) {
                    const kind = await miniCad.pick(t('3D model input'), [
                        { value: 'model', label: t('STEP or STL model') },
                        { value: 'scene', label: t('3D scene recipe') },
                    ]);
                    if (!kind) return cancelled();
                    source = await prompts.input(
                        kind === 'model'
                            ? { label: t('STEP or STL model'), extensions: ['step', 'stp', 'stl'] }
                            : { label: t('3D scene recipe'), extensions: ['json'] },
                    );
                }
                if (!source) return cancelled();
                const resolved = path.resolve(resolveWorkingDirectory(settings, request.cwd), source);
                const object = typeof request.parameters?.object === 'string' ? request.parameters.object : '';
                const report = await inspect([
                    '3d',
                    'stats',
                    ...(/\.(step|stp|stl)$/i.test(resolved) ? ['--source', resolved] : [resolved]),
                    ...(object ? ['--object', object] : []),
                    '--json',
                ]);
                await scenePanel(resolved, report, object || undefined);
                return { status: 'ok' as const, steps: [], files: [] };
            }
            if (
                id === 'inspectDrawing' &&
                prompts &&
                miniCad?.recipeEditor &&
                !request.outputs &&
                request.outputDirectory === undefined
            ) {
                const field = preset.inputs!.source;
                const source = request.inputs?.source ?? (await prompts.input(field));
                if (!source) return cancelled();
                const resolved = path.resolve(resolveWorkingDirectory(settings, request.cwd), source);
                await miniCad.recipeEditor({ mode: 'inspect', source: resolved });
                return { status: 'ok' as const, steps: [], files: [] };
            }
            if (
                prompts &&
                miniCad?.recipeEditor &&
                (id === 'createDrawing' || id === 'applyCadRecipe') &&
                request.inputs?.recipe === undefined &&
                request.generatedRecipe === undefined
            ) {
                const mode = id === 'createDrawing' ? 'create' : 'edit';
                const applyPreset = byId.get('applyCadRecipe')!;
                const drawingPreset = { ...preset, inputs: applyPreset.inputs, steps: applyPreset.steps };
                const submitDrawing = (dxf: string, editorSignal?: AbortSignal) =>
                    withRecipeFile(async (recipe) => {
                        const drawing = path.join(path.dirname(recipe), 'drawing.dxf');
                        const plan = await preparePreset(
                            drawingPreset,
                            settings,
                            { ...request, inputs: { ...request.inputs, source: drawing, recipe } },
                            prompts,
                        );
                        if (!plan || editorSignal?.aborted) return cancelled();
                        await writeFile(drawing, dxf, { flag: 'wx' });
                        // MiniCAD uses a nonempty recipe to save the edited DXF as a native drawing or project.
                        await writeRecipe(
                            {
                                kind: 'cad',
                                field: 'recipe',
                                value: { version: 1, actions: [{ op: 'layer', name: '0' }] },
                            },
                            recipe,
                        );
                        return run(
                            drawingPreset.name,
                            plan.jobs,
                            plan.directory,
                            {
                                ...plan.resolved,
                                inputs: request.inputs,
                                generatedDrawing: dxf,
                            },
                            true,
                            editorSignal,
                        );
                    });
                if (repeating && typeof request.generatedDrawing === 'string') {
                    return submitDrawing(request.generatedDrawing);
                }
                let source: string | undefined;
                if (mode === 'edit') {
                    const input = request.inputs?.source ?? (await prompts.input(preset.inputs!.source));
                    if (!input) return cancelled();
                    source = path.resolve(resolveWorkingDirectory(settings, request.cwd), input);
                }
                return (await miniCad.recipeEditor({ mode, source, apply: submitDrawing })) ?? cancelled();
            }
            const prepared =
                prompts?.miniCad &&
                (await prepareMiniCad(
                    preset,
                    request,
                    settings,
                    prompts,
                    prompts.miniCad,
                    key,
                    repeating ? request.generatedRecipe : undefined,
                ));
            const selected = prepared ? prepared.preset : preset;
            const invocation = prepared ? prepared.request : request;
            const draft = prepared ? prepared.draft : undefined;
            const submit = async (file?: string) => {
                const plan = await preparePreset(
                    selected,
                    settings,
                    file && draft
                        ? { ...invocation, inputs: { ...invocation.inputs, [draft.field]: file } }
                        : invocation,
                    prompts,
                    id === 'postprocess'
                        ? (variables) =>
                              postprocessFilename(settings, invocation, variables, prompts?.miniCad?.inspect, signal)
                        : undefined,
                );
                if (!plan) return cancelled();
                profileArguments(id, plan.jobs, plan.resolved.parameters ?? {});
                const resolved: Invocation = { ...plan.resolved, preset: id === 'runPreset' ? selected.id : undefined };
                if (file && draft) {
                    await writeRecipe(draft, file);
                    delete resolved.inputs?.[draft.field];
                    resolved.generatedRecipe = draft;
                    const source = resolved.inputs?.source || resolved.inputs?.drawing;
                    const args = validationArguments(draft, file, source);
                    if (args) {
                        const first = plan.jobs[0];
                        plan.jobs.unshift({
                            app: 'minicad',
                            args,
                            cwd: first.cwd,
                            launcher: first.launcher,
                            inputs: [file, ...(source ? [source] : [])],
                        });
                    }
                }
                const result = await run(selected.name, plan.jobs, plan.directory, resolved, true);
                const scenePanel = prompts?.miniCad?.scenePanel;
                if (id === 'inspect3DModel' && result.status === 'ok' && scenePanel) {
                    const report = result.steps[result.steps.length - 1]?.report;
                    const source = file ?? plan.jobs.at(-1)?.inputs?.[0];
                    const object =
                        typeof invocation.parameters?.object === 'string' ? invocation.parameters.object : undefined;
                    if (report !== undefined && source) await scenePanel(source, report, object);
                }
                return result;
            };
            return draft ? await withRecipeFile(submit) : await submit();
        } catch (error) {
            if (error instanceof RecipeCancelled) return cancelled();
            throw error;
        }
    }

    return { list, invoke };
}
