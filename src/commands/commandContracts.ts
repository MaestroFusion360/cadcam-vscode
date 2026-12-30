import { t } from '../core/localization';
import { App, RunOptions, record, strings } from '../core/model';
import { NativeValue, nativeCommand, nativeArgv } from './nativeCommands';
import type { GeneratedRecipe } from '../minicad/interactive';
import { CAM_OPERATION_KINDS, normalizeCad, publicCatalog, validateCad } from '../catalog/opCatalog';
import type { CadRecipe } from '../minicad/cadRecipe';

export interface Invocation extends RunOptions {
    preset?: string;
    openPreview?: boolean;
    previewSteps?: boolean;
    args?: string[];
    app?: App;
    subcommand?: string[];
    positionals?: string[];
    options?: Record<string, NativeValue>;
    recipe?: CadRecipe;
    generatedRecipe?: GeneratedRecipe;
    generatedDrawing?: string;
    query?: string;
    commandIds?: string[];
    recipeFormat?: keyof typeof formats;
    workflow?: 'drawing-cam';
}

// Recipe formats accepted by the catalog commands. They live in the catalog so an
// agent can author inputs without reading the MiniCAD or EGP sources.
const recipeContracts = publicCatalog();
export const formats = {
    cadRecipe: {
        description:
            'Version 1 CAD recipe for createDrawing and applyCadRecipe. Pass the object directly as recipe to cadcam_run_command, or pass actions to cadcam_create_drawing. No recipe file is needed.',
        root: '{"version": 1, "actions": [...]}',
        selection: {
            handles: ['Use DXF entity handles as the sole filter'],
            layers: ['Layer names'],
            types: ['DXF types'],
            contourFilters: recipeContracts.contourFields,
        },
        actions: Object.fromEntries(recipeContracts.operations.map(({ op, fields }) => [op, fields])),
        rules: 'Lengths are in millimetres and angles are in degrees. Dimension uses kind and location, two points for linear kinds, three for angular, or a selection of one circle/arc for radius/diameter; tolerance can be explicit or an ISO fit grade. Trim segment mode requires one pick and cutters. The other trim modes require two picks. Fillet and chamfer take picks or corners. Requirements take items or template. Native CAD validation evaluates operations in order.',
        example: {
            version: 1,
            actions: [
                { op: 'layer', name: 'OUTLINE', color: 7 },
                { op: 'rectangle', start: [0, 0], end: [70, 50], layer: 'OUTLINE' },
            ],
        },
    },
    camRecipe: {
        description:
            'Version 1 CAM recipe for generateCamOperations and for editing a saved project. Use cadcam_machining_rules and cadcam_select_tool first; copy full native tool geometry with cadcam_use_library_tool. Named recipe tools are OperationCommon fields, not complete library geometry.',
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
                    parameters: { bottom: -2, side: 'outside' },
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
export const limits = [
    'A 3D scene recipe does not accept DXF. Closed DXF/CNC profiles are converted with minicad.3d.extrude (--thickness) or minicad.3d.revolve (--axis, --angle), or with the dxf-to-step preset; the same operation is the 3d extrude and 3d revolve command in the MiniCAD CLI.',
    'inspectDrawing returns a summary report (bounds, entity type counts, contour counts), not per-entity coordinates.',
    'The json-to-step preset takes a 3D scene recipe, not a DXF drawing.',
    'export3DModel exports one body when parameters.object is set and the whole scene when parameters.object is empty.',
    'Existing output files can be replaced. The extension enables native overwrite when supported. A STEP output needs a .step or .stp path.',
];

export function parseInvocation(value: unknown): Invocation {
    if (!record(value)) {
        throw new Error(t('Supply a command request as a JSON object.'));
    }
    let request: Record<string, unknown> = value;
    if (request.recipe !== undefined) {
        // The live Drawing Editor accepts 2D polyline vertices. Native MiniCAD
        // validation and recipes require [x, y, bulge]; normalize before validating.
        request = { ...request, recipe: normalizeCad(request.recipe) };
        const errors = validateCad(request.recipe);
        if (errors.length) throw new Error(errors.join('\n'));
        if (record(request.inputs) && Object.hasOwn(request.inputs, 'recipe'))
            throw new Error(t('Choose either inline recipe or inputs.recipe.'));
    }
    for (const key of ['openPreview', 'previewSteps']) {
        if (request[key] !== undefined && typeof request[key] !== 'boolean') {
            throw new Error(t('Supply {0} as a boolean.', key));
        }
    }
    for (const key of ['inputs', 'outputs', 'parameters']) {
        const fields = request[key];
        if (
            fields !== undefined &&
            (!record(fields) || Object.values(fields).some((item) => typeof item !== 'string'))
        ) {
            throw new Error(t('Supply {0} as an object with string values.', key));
        }
    }
    for (const key of ['preset', 'cwd', 'outputDirectory', 'workspaceFolder']) {
        if (request[key] !== undefined && typeof request[key] !== 'string') {
            throw new Error(t('Supply {0} as a string.', key));
        }
    }
    if (request.args !== undefined && !strings(request.args)) {
        throw new Error(t('Supply args as a JSON array of strings.'));
    }
    if (request.app !== undefined && request.app !== 'minicad' && request.app !== 'egp') {
        throw new Error(t('Select MiniCAD or EGP as the native application.'));
    }
    if (
        request.subcommand !== undefined &&
        (!strings(request.subcommand) || request.subcommand.some((part) => !/^[\w][\w-]*$/.test(part)))
    ) {
        throw new Error(t('Supply the native subcommand as an array of command names.'));
    }
    if (request.positionals !== undefined && !strings(request.positionals)) {
        throw new Error(t('Supply positionals as an array of strings.'));
    }
    if (
        request.options !== undefined &&
        (!record(request.options) ||
            Object.entries(request.options).some(
                ([name, option]) =>
                    !/^(?:--?)?[a-zA-Z][\w-]*$/.test(name) ||
                    !(Array.isArray(option)
                        ? option.every((item) => typeof item === 'string' || Number.isFinite(item))
                        : typeof option === 'string' || typeof option === 'boolean' || Number.isFinite(option)),
            ))
    ) {
        throw new Error(t('Supply named native arguments with string, number, boolean, or array values.'));
    }
    return request as Invocation;
}

export function nativeArguments(app: App, request: Invocation) {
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
