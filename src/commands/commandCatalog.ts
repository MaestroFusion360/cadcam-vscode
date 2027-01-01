import { operations } from '../workflow/adapters';
import { t } from '../core/localization';
import { type Preset, type Settings, strings } from '../core/model';
import { type Invocation, formats, limits } from './commandContracts';
import { listNativeCommands, nativeCommand, englishNativeDescription } from './nativeCommands';
import { byId, rawApps, engineeringResourceProviders, commandIds } from './commandRegistry';

export type CommandText = (id: string) => { title: string; description: string };
// Text-only search terms derived from the real operation steps. They do not
// change the returned schemas; they let natural requests such as "CAM commands"
// find operations whose localized title does not repeat the category word.
const commandKeywords = new Map(
    operations.flatMap((operation) => {
        const words = new Set<string>();
        for (const step of operation.steps) {
            if (step.app === 'minicad' && (step.command[0] === 'cam' || step.command.includes('to-cam')))
                words.add('cam machining toolpath cnc');
            if (step.app === 'minicad' && step.command[0] === '3d') words.add('3d model step stl');
            if (step.app === 'minicad' && ['cad', 'dimension'].includes(step.command[0]))
                words.add('cad drawing dxf geometry');
            if (step.app === 'egp') words.add('nc gcode');
        }
        const inputExtensions = Object.values(operation.inputs ?? {}).flatMap((field) => field.extensions ?? []);
        if (inputExtensions.some((extension) => ['nc', 'gcode', 'mpf', 'h', 'ptp', 'tap'].includes(extension)))
            words.add('nc gcode');
        return words.size ? [[operation.id, [...words].join(' ')]] : [];
    }),
);

export function localizePreset(preset: Preset): Preset {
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

function validateCatalogFilter({ app, subcommand, query, commandIds, recipeFormat, workflow }: Invocation) {
    const hasSearch = query !== undefined || commandIds !== undefined;
    if (!hasSearch && recipeFormat === undefined && workflow === undefined) return false;

    const invalidQuery = query !== undefined && (typeof query !== 'string' || !query.trim() || query.length > 256);
    const invalidIds =
        commandIds !== undefined && (!strings(commandIds) || !commandIds.length || commandIds.length > 16);
    const invalidFormat =
        recipeFormat !== undefined && (typeof recipeFormat !== 'string' || !Object.hasOwn(formats, recipeFormat));
    const invalidWorkflow =
        workflow !== undefined && (workflow !== 'drawing-cam' || hasSearch || recipeFormat !== undefined);
    if (
        app !== undefined ||
        subcommand !== undefined ||
        (query !== undefined && commandIds !== undefined) ||
        invalidQuery ||
        invalidIds ||
        invalidFormat ||
        invalidWorkflow
    ) {
        throw new Error(
            t('Invalid catalog filter. Use workflow alone, query or commandIds, and optionally recipeFormat.'),
        );
    }
    return true;
}

export function createCommandCatalog(text: CommandText, presets: (settings: Settings) => Promise<Map<string, Preset>>) {
    // The catalog exposes the same fields and defaults that the command palette uses.
    async function list(settings: Settings, request: Invocation) {
        const filtered = validateCatalogFilter(request);
        if (request.app && !filtered) return listNativeCommands(request.app, request.subcommand);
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
                    model: {
                        tool: 'cadcam_inspect_model',
                        inspect: 'minicad.3d.stats',
                        exportViews: 'minicad.3d.apply',
                        guidance:
                            'For STEP/STP/STL inspect options.source with json=true. Export appropriate orthographic DXF views using views (TOP, FRONT, RIGHT, SECTION_X/Y/Z), then inspect the DXF. Reconcile contours with confirmed depths, tolerances, hidden features and setup orientation. A projection alone is not machining intent. Report unresolved features separately.',
                    },
                    technology: {
                        materials: 'cadcam_list_materials',
                        profiles: 'cadcam_get_cutting_profiles',
                        tools: 'cadcam_list_library_tools',
                        plan: 'cadcam_plan_operations',
                        validate: 'cadcam_validate_cam',
                        verify: 'cadcam_verify_program',
                        rules: 'cadcam_machining_rules',
                        selectTool: 'cadcam_select_tool',
                        useTool: 'cadcam_use_library_tool',
                        guidance:
                            'For each confirmed feature, retrieve its machining rules with measured dimensions and confirmed/denied prerequisites, evaluate permitted strategies with cadcam_select_tool (omit strategy to compare), select a real compatible library tool and verified cutting parameters, copy the full tool geometry into a project (new copy with its assigned T), then author CAM Recipe v1. Supply checks in operation order using the original selection facts, strategy, toolKey and fingerprint. Use cadcam_validate_cam before generation. Never guess missing cutting data or override entry defaults without a technical reason.',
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
                            tool: 'cadcam_generate_cam',
                            source: 'part-with-tools.cnc',
                            recipe: '<inline v1 object>',
                            checks: ['<one confirmed selection per operation>'],
                            output: 'part.cnc',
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
                    ...commands.map(({ id, name, description }) => ({
                        id,
                        name,
                        description,
                        keywords: commandKeywords.get(id) ?? '',
                    })),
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
                    'Catalog commands take inputs, outputs, parameters, cwd and outputDirectory. For createDrawing/applyCadRecipe, recipe accepts an inline version 1 CAD recipe instead of inputs.recipe. Native commands take options keyed by argument name (positionals included), positionals in catalog order, or subcommand plus options.',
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

    return list;
}
