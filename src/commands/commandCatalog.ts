import { operations } from '../workflow/adapters';
import { t } from '../core/localization';
import { type Preset, type Settings, strings } from '../core/model';
import { type Invocation, formats, limits } from './commandContracts';
import { listNativeCommands, nativeCommand, englishNativeDescription } from './nativeCommands';
import { byId, rawApps, engineeringResourceProviders, commandIds } from './commandRegistry';
import { agentGuide } from '../technology/agentGuide';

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
                            'Call cadcam_agent_guide first, then cadcam_inspect_model. Read the STEP/STP heightMap for XY contours, Z levels and measured features. Request TOP in a new outputDirectory for CAM handles. Use side views or sections for unresolved geometry. STL has no B-Rep map. Do not ask the user to draw sections.',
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
                            'Apply cadcam_agent_guide defaults without asking: stock is the finished-part bounding box with no allowance when unstated; tools are chosen by the agent; omit maxRpm and maxFeedMmMin unless the user stated machine limits; postprocessor is fanuc by default, itnc530 for iTNC and sin840d for Sinumerik 840D. Retrieve machining rules for each measured feature, evaluate permitted strategies with cadcam_select_tool, copy full native tool geometry with cadcam_use_library_tool and keep the returned project T, then author ONE CAM Recipe v1. Supply checks in operation order using the original selection facts, strategy, toolKey and fingerprint. Validate, generate, verify and postprocess in the same run without asking the user to confirm each step. Never guess missing cutting data or override entry defaults without a technical reason.',
                    },
                    guide: {
                        tool: 'cadcam_agent_guide',
                        mcpResources: ['cadcam://guide', 'cadcam://instructions', 'cadcam://examples'],
                        defaults: {
                            stock: 'finished-part bounding box with no allowance when unstated',
                            workholding: 'assume clamped from below/outside; do not ask',
                            tools: 'agent-selected from verified candidates',
                            cuttingData: 'omit maxRpm/maxFeedMmMin unless stated; use approved profiles',
                            postprocessor:
                                'fanuc by default; iTNC -> itnc530 (.h); Sinumerik 840D -> sin840d (.mpf); AMADA laser -> amada_laser (.nc)',
                            confirmation:
                                'do not ask; compose one recipe and run validate/generate/verify/postprocess in one turn',
                        },
                        featureMap: {
                            purpose: agentGuide.featureMap.purpose,
                            inspect: agentGuide.featureMap.inspect,
                            xyView: agentGuide.featureMap.xyView,
                            depthRule: agentGuide.featureMap.depthRule,
                            types: Object.keys(agentGuide.featureMap.recognize),
                        },
                        validation: agentGuide.validation.rule,
                        examples: 'Call cadcam_agent_guide or read cadcam://examples for complete tool-call examples.',
                    },
                    guidance: [
                        t(
                            'Call cadcam_agent_guide for the universal algorithm, defaults and examples. It is the same guide for VS Code Language Model Tools and MCP.',
                        ),
                        t(
                            'For an existing drawing, inspect its actual geometry before selecting machining operations. Use the inspection report, not a similarly named template or guessed layers.',
                        ),
                        t(
                            'Read steps[0].report.contour_details: handles, closed, layer, bbox, area and nesting where available. Select complete contour handle groups; exclude skipped or invalid profiles. If details are missing or truncated, do not guess.',
                        ),
                        t(
                            'A matching CAM template is optional. If it does not match the inspected geometry and layers, author a custom version 1 CAM recipe using select.handles. The request to prepare machining authorizes planning a custom recipe and executing it with the documented defaults; do not ask the user to confirm stock, tools, cutting data, postprocessor or each step.',
                        ),
                        t(
                            'Replace example paths with actual workspace paths. Stop on errors or cancellation. Do not use shell commands or native help when the catalog supplies the fields.',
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
                        setup: 'For milling use the requested machine, name, wcs, lcs, mapped postprocessor and stock [xmin,xmax,ymin,ymax,zmin,zmax]. When stock is not specified, use the finished-part bounding box with no allowance.',
                        tool: 'A named tool has tool (number), diameter (mm), speed (rpm), feed and plunge (mm/min).',
                        commonParameters:
                            'top, bottom, safe (Z in mm), speed, feed, plunge, coolant; stepdown for contour and pocket.',
                        contour: 'side: inside/outside/center/left/right; direction: keep/cw/ccw; lead_enabled.',
                        pocket: 'side: inside/left/right; stepover, stock_xy, direction, pocket_order, keep_tool_down.',
                        drilling:
                            'cycle: G81/G82/G83/G84/G1/G0; retract (R plane), dwell_ms for G82/G83, peck_depth for G83, thread_pitch for G84.',
                        limits: 'These are fields used by the extension milling recipe builder, not a complete native CAM schema. Do not ask the user to confirm parameters: use the documented defaults, validate and verify in the same run; native calculation and machine verification are separate.',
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
