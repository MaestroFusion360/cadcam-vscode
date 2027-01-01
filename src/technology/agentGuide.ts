// Single source of truth for the machining algorithm exposed to agents through
// both VS Code Language Model Tools and the local MCP server.
export const agentGuide = {
    version: 1,
    title: 'Universal CAD/CAM machining algorithm',
    scope:
        'Use this algorithm for every machining request from STEP/STP/STL, DXF/DWG/CNC or a text specification. ' +
        'VS Code Language Model Tools and the local MCP server expose the same tools and this same guide. ' +
        'Do not use a different confirmation policy because the client changed.',
    order: [
        'inspect the source and build the XY feature map',
        'select machining rules, approved cutting data and tools',
        'compose ONE complete CAM recipe for the setup',
        'validate, generate and verify in the same run',
        'postprocess with the automatically selected postprocessor',
        'report the result, defaults used and any unresolved facts',
    ],
    defaults: {
        stock: {
            rule:
                'If the user does not specify stock, use the axis-aligned bounding box of the finished part ' +
                'in model coordinates with no machining allowance.',
            format: '[xmin, xmax, ymin, ymax, zmin, zmax]',
            askUser: false,
        },
        workholding: {
            rule:
                'Assume the part is clamped from below or outside. Do not ask about a vise, clamps, fixtures ' +
                'or their dimensions.',
            askUser: false,
        },
        tools: {
            rule:
                'If the user does not specify tools, choose them yourself. Run cadcam_machining_rules and ' +
                'cadcam_select_tool using measured geometry, the material and approved profiles. Prefer the first ' +
                'fully screened candidate that fits the available space. Do not ask which tool, diameter or quantity to use.',
            askUser: false,
        },
        cuttingData: {
            rule:
                'Use approved tool-library geometry and cutting profiles. If the user did not state machine limits, ' +
                'omit maxRpm and maxFeedMmMin; the selector uses approved profile values without machine-limit ' +
                'clamping. Do not ask for maximum spindle speed or feed.',
            askUser: false,
        },
        postprocessor: {
            rule:
                'Select automatically. Default is fanuc. iTNC or iTNC 530 means itnc530. Sinumerik 840D or 840D sl ' +
                'means sin840d. AMADA laser means amada_laser. Do not ask for a controller version when the request ' +
                'names a family. Do not use Saved Setup unless the user explicitly asks for the saved setup.',
            fallback: 'fanuc',
            mappings: [
                { match: ['fanuc'], postprocessor: 'fanuc', extension: '.nc' },
                { match: ['itnc', 'itnc 530', 'itnc530', 'heidenhain'], postprocessor: 'itnc530', extension: '.h' },
                {
                    match: ['sinumerik', 'sinumerik 840d', 'sinumerik 840d sl', 'siemens 840d', '840d'],
                    postprocessor: 'sin840d',
                    extension: '.mpf',
                },
                { match: ['amada', 'amada laser'], postprocessor: 'amada_laser', extension: '.nc' },
            ],
        },
        confirmation: {
            rule:
                'Do not ask the user to confirm the plan, stock, tools, cutting data, postprocessor or each operation. ' +
                'Assemble one complete recipe and run validation, generation, verification and postprocessing in the ' +
                'same turn. Ask at most one consolidated question only when neither the request nor the files determine ' +
                'the material or a geometry fact. Never ask about stock, tools, vise, maximum rpm, feed or postprocessor.',
            askUser: false,
        },
    },
    featureMap: {
        purpose:
            'Turn an imported solid into machining features on the XY (TOP) view. A bounding box or a single ' +
            'projection is not a feature map.',
        inspect:
            'Call cadcam_inspect_model. For STEP/STP read heightMap.regions, contours, features, ledges and unresolved. ' +
            'Each region has its own Z, outer contour and inner contours. Use heightPoints for exact TOP surface samples. ' +
            'Request TOP in a new outputDirectory for CAM. Join contour IDs to topMatches and the returned contour_details. ' +
            'Inspect extra side or section views for unresolved geometry. STL has no B-Rep heightMap.',
        xyView:
            'All CAM select.handles must reference the TOP DXF. Handles from sections and side views belong to other ' +
            'files and must not be mixed into the recipe.',
        recognize: {
            hole:
                'Check the wall, floor or exit and material side. A circle in TOP may also be a boss. Record center ' +
                '[x, y], diameter, zTop, zFloor, depth, through/blind and any conical bottom.',
            pocket:
                'A closed inner contour in TOP whose floor is below the top face is a pocket. Record its complete ' +
                'closed handle group, bbox, area, island handle groups, zFloor, depth and any open side.',
            slot:
                'A closed elongated inner contour with two parallel sides and rounded ends is a slot. Record it like ' +
                'a pocket and also its center, length, width and depth.',
            step:
                'A boundary where the Z level changes is a step (ledge). Record the complete boundary handle group ' +
                'from TOP, the shoulder/floor Z and depth = zTop - zFloor; note whether the material being removed is ' +
                'inside or outside the boundary.',
            face: 'A planar top face above the finished part top is a face to remove. Record its handles, zTop and allowance.',
        },
        depthRule:
            'Use model Z from heightMap first. zStart to zEnd rises for a boss and descends for a TOP recess. ' +
            'A conical bottom has a separate apex. Check model orientation and setup zero. Never infer depth ' +
            'from a single XY projection. When a Z level remains unresolved, export an additional section or inspect ' +
            'the model topology; do not ask the user to draw a section.',
        requiredFields: [
            'id',
            'type (face | hole | pocket | slot | step)',
            'view: TOP and source: path to the TOP DXF',
            'handles from that TOP DXF',
            'zTop, zFloor, depth',
            'center, diameter for holes; bbox/length/width for pockets and slots',
            'through for holes; islands/open sides when present',
        ],
        example: {
            view: 'TOP',
            source: 'views-01/TOP.dxf',
            features: [
                { id: 'F1', type: 'face', handles: ['<TOP handles>'], zTop: 'stock top', zFloor: 'part top' },
                {
                    id: 'P1',
                    type: 'pocket',
                    handles: ['<TOP closed contour handles>'],
                    zTop: 'part top',
                    zFloor: 'measured floor Z',
                    depth: 'zTop - zFloor',
                    islands: [],
                },
                {
                    id: 'H1',
                    type: 'hole',
                    handles: ['<TOP circle handles>'],
                    center: ['<x>', '<y>'],
                    diameter: '<measured diameter>',
                    zTop: 'part top',
                    zFloor: 'measured floor Z',
                    depth: 'zTop - zFloor',
                    through: false,
                },
                {
                    id: 'S1',
                    type: 'step',
                    handles: ['<TOP boundary handles>'],
                    zTop: 'part top',
                    zFloor: 'measured shoulder Z',
                    depth: 'zTop - zFloor',
                },
            ],
        },
    },
    steps: [
        {
            step: 1,
            title: 'Read the source and map features',
            rule:
                'For STEP/STP/STL call cadcam_inspect_model and derive the XY feature map above. For DXF/DWG/CNC ' +
                'inspect contour_details directly and classify its real contours. Do not ask the user to prepare ' +
                'sections or projection drawings.',
        },
        {
            step: 2,
            title: 'Select rules, cutting data and tools',
            rule:
                'For each mapped feature class call cadcam_machining_rules, then cadcam_select_tool with measured ' +
                'dimensions, the material from the request or drawing and approved toolMaterial/profile data. Omit ' +
                'maxRpm and maxFeedMmMin unless the user stated machine limits. Do not invent missing profiles; ' +
                'needs_input means inspect the geometry or catalog, not ask the user for machine limits. Copy each ' +
                'selected tool with cadcam_use_library_tool and keep its returned project T.',
        },
        {
            step: 3,
            title: 'Compose one recipe',
            rule:
                'Build ONE CAM Recipe v1 for the setup: stock from the default rule, model WCS, all operations from ' +
                'TOP-view handles, assigned T numbers, verified speeds/feeds/depths, defaults for safe/retract/entry ' +
                'and the mapped postprocessor. Do not create or present a project containing only geometry and tools ' +
                'as a machining result, and do not write intermediate CNC files that are not needed.',
        },
        {
            step: 4,
            title: 'Validate, generate and verify automatically',
            rule:
                'Call cadcam_validate_cam and cadcam_generate_cam with the same recipe and one check per operation in ' +
                'order. Then call cadcam_verify_program in a fresh directory. A completed postprocess is not a ' +
                'verified program: if verification reports a collision or an incomplete/failed verdict, fix the ' +
                'recipe and repeat. Do not report a colliding or unverified program as ready.',
        },
        {
            step: 5,
            title: 'Postprocess and report',
            rule:
                'Postprocess the final project with the mapped postprocessor and matching extension: fanuc .nc, ' +
                'itnc530 .h, sin840d .mpf, amada_laser .nc. Report the produced files, defaults used, feature-map ' +
                'decisions, tool numbers and verification verdict. Ask nothing that this algorithm already decides.',
        },
    ],
    examples: [
        {
            title: 'STEP + iTNC without stated stock, tools or postprocessor',
            request: 'Подготовь обработку PRIMER.stp из алюминия ISO N для iTNC.',
            assumptions: [
                'stock = axis-aligned bounding box of PRIMER.stp, no allowance',
                'tools = candidates chosen by cadcam_select_tool',
                'postprocessor = itnc530, output .h',
            ],
            calls: [
                { tool: 'cadcam_agent_guide', args: {} },
                {
                    tool: 'cadcam_inspect_model',
                    args: {
                        source: 'PRIMER.stp',
                        views: ['TOP'],
                        outputDirectory: 'PRIMER_views',
                    },
                },
                { tool: 'cadcam_machining_rules', args: { machine: 'milling' } },
                {
                    tool: 'cadcam_select_tool',
                    args: {
                        machine: 'milling',
                        feature: 'pocket',
                        strategy: '<allowed strategy>',
                        material: 'ISO N',
                        toolMaterial: '<approved>',
                        diameterMm: '<measured>',
                        depthMm: '<measured>',
                        widthMm: '<measured>',
                    },
                },
                {
                    tool: 'cadcam_use_library_tool',
                    args: {
                        kind: 'milling',
                        key: '<candidate key>',
                        fingerprint: '<fingerprint>',
                        source: 'PRIMER_views/TOP.dxf',
                        output: 'PRIMER_tools.cnc',
                        number: 1,
                    },
                },
                {
                    tool: 'cadcam_validate_cam',
                    args: {
                        source: 'PRIMER_tools.cnc',
                        recipe: '<one complete v1 recipe>',
                        checks: ['<one check per operation>'],
                    },
                },
                {
                    tool: 'cadcam_generate_cam',
                    args: {
                        source: 'PRIMER_tools.cnc',
                        recipe: '<same recipe>',
                        checks: ['<same checks>'],
                        output: 'PRIMER_machining.cnc',
                    },
                },
                {
                    tool: 'cadcam_verify_program',
                    args: { source: 'PRIMER_machining.cnc', outputDirectory: 'verification' },
                },
                {
                    tool: 'cadcam_postprocess',
                    args: {
                        source: 'PRIMER_machining.cnc',
                        postprocessor: 'itnc530',
                        output: 'PRIMER_itnc.h',
                        programName: 'PRIMER',
                    },
                },
            ],
        },
        {
            title: 'DXF without a named controller',
            request: 'Сделай программу по этой детали.',
            assumptions: ['stock = part bounding box, no allowance', 'postprocessor = fanuc, output .nc'],
            calls: [
                { tool: 'cadcam_agent_guide', args: {} },
                {
                    tool: 'cadcam_run_command',
                    args: { command: 'minicad.inspect', options: { source: 'part.dxf', geometry: true, json: true } },
                },
                {
                    tool: 'cadcam_machining_rules',
                    args: { machine: 'milling', feature: '<feature from TOP contours>' },
                },
                {
                    tool: 'cadcam_select_tool',
                    args: {
                        machine: 'milling',
                        feature: '<feature>',
                        material: '<stated material>',
                        toolMaterial: '<approved>',
                    },
                },
                {
                    tool: 'cadcam_generate_cam',
                    args: {
                        source: 'part.dxf',
                        recipe: '<one complete v1 recipe>',
                        checks: ['<one check per operation>'],
                        output: 'part.cnc',
                    },
                },
                { tool: 'cadcam_verify_program', args: { source: 'part.cnc', outputDirectory: 'verification' } },
                { tool: 'cadcam_postprocess', args: { source: 'part.cnc', postprocessor: 'fanuc', output: 'part.nc' } },
            ],
        },
        {
            title: 'STEP + Sinumerik 840D',
            request: 'Обработай деталь для Sinumerik 840D.',
            assumptions: ['stock = part bounding box, no allowance', 'postprocessor = sin840d, output .mpf'],
            calls: [
                { tool: 'cadcam_agent_guide', args: {} },
                {
                    tool: 'cadcam_inspect_model',
                    args: {
                        source: 'part.step',
                        views: ['TOP'],
                        outputDirectory: 'part_views',
                    },
                },
                {
                    tool: 'cadcam_generate_cam',
                    args: {
                        source: 'part_tools.cnc',
                        recipe: '<one complete v1 recipe>',
                        checks: ['<one check per operation>'],
                        output: 'part_machining.cnc',
                    },
                },
                {
                    tool: 'cadcam_verify_program',
                    args: { source: 'part_machining.cnc', outputDirectory: 'verification' },
                },
                {
                    tool: 'cadcam_postprocess',
                    args: { source: 'part_machining.cnc', postprocessor: 'sin840d', output: 'part.mpf' },
                },
            ],
        },
    ],
    validation: {
        rule:
            'A machining result is complete only when the project contains real operations and toolpaths, ' +
            'cadcam_validate_cam succeeds, cadcam_generate_cam produced the project, and cadcam_verify_program reports ' +
            'simulation.completion = complete and simulation.verdict = passed. If a controller has no direct ' +
            'verification, say that FANUC verification was used as a proxy and never hide an unresolved collision.',
    },
};

export function guideMarkdown() {
    const g = agentGuide;
    const lines: string[] = ['# ' + g.title, '', g.scope, '', '## Required order', ''];
    for (const [i, item] of g.order.entries()) lines.push(i + 1 + '. ' + item);
    lines.push('', '## Default assumptions', '');
    const defaults = g.defaults as Record<string, { rule: string }>;
    for (const [key, value] of Object.entries(defaults)) lines.push('- **' + key + '**: ' + value.rule);
    lines.push(
        '',
        '## XY feature map',
        '',
        g.featureMap.inspect,
        '',
        g.featureMap.xyView,
        '',
        g.featureMap.depthRule,
        '',
    );
    for (const [key, value] of Object.entries(g.featureMap.recognize)) lines.push('- **' + key + '**: ' + value);
    lines.push('', '## Steps', '');
    for (const step of g.steps) lines.push(step.step + '. **' + step.title + '** — ' + step.rule);
    lines.push('', '## Validation', '', g.validation.rule, '', '## Examples', '');
    for (const example of g.examples) {
        lines.push('### ' + example.title, '', example.request, '');
        for (const assumption of example.assumptions) lines.push('- ' + assumption);
        lines.push('');
        for (const call of example.calls) lines.push('- `' + call.tool + '` ' + JSON.stringify(call.args));
        lines.push('');
    }
    return lines.join('\n');
}
