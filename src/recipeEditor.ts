import { readFile, stat } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from './localization';
import { record } from './model';
import {
    migrateScene,
    nativeScenePreview,
    rebaseScene,
    validateNativeRecipe,
    withRecipeFile,
    writeNativeRecipe,
} from './minicad/nativeRecipe';
import { nativeCadStage, withNativeCadPreview } from './minicad/cadPreview';
import { annotationEditor } from './minicad/cadAnnotations';
import { readCncDrawing } from './minicad/zip';
import {
    FieldDef,
    JsonRecord,
    normalizeCad,
    publicCatalog,
    validateCad,
    validateProfile,
    validateScene,
} from './opCatalog';

export type EditorMode = 'create' | 'edit' | 'scene' | 'extrude' | 'revolve';

export interface ProfileParameters {
    operation: 'extrude' | 'revolve';
    source: string;
    handles: string[];
    plane: 'XY' | 'XZ' | 'YZ';
    thickness?: number;
    axis?: 'X' | 'Y';
    angle?: number;
}

export type EditorResult =
    | { kind: 'cad'; recipe: JsonRecord }
    | { kind: 'scene'; recipe: JsonRecord }
    | { kind: 'profiles'; profile: ProfileParameters };

export interface ProfileSummary {
    handles: string[];
    layer: string;
    closed: boolean;
    area?: number;
    bbox?: number[];
}

export interface EditorHost {
    inspect(args: string[]): Promise<unknown>;
    inspectStage?(args: string[], signal: AbortSignal): Promise<unknown>;
    dimensions?(file: string, temporarySource?: boolean): Promise<void>;
    workingDirectory?: string;
    workspaceFolder?: string;
}

export interface EditorOptions {
    mode: EditorMode;
    source?: string;
    profile?: { operation: 'extrude' | 'revolve'; source: string; parameters: Record<string, string> };
    host: EditorHost;
}

/**
 * Every string the webview may ask for. Keep this list in sync with the
 * L('...') keys used by resources/recipe-editor/app.js. The client falls back
 * to the English key, so a missing entry degrades gracefully but is untranslated.
 */
const labelKeys = [
    'Actions',
    'Add action',
    'Scene contents',
    'Add visibility action',
    'Preserve STEP assembly',
    'Native MiniCAD result',
    'No visible bodies in the MiniCAD result.',
    'Schematic preview of initial primitives. Use Preview in MiniCAD for the scene result.',
    'MiniCAD report',
    'Inspect input topology',
    'Inspect',
    'Choose a body to inspect.',
    'Reading topology from MiniCAD…',
    'Preview inputs for this step',
    'MiniCAD input geometry for the selected step.',
    'Select objects in the MiniCAD result.',
    'Select objects in the MiniCAD result before editing the drawing.',
    'Select annotation',
    'Edit annotation',
    'Edit text',
    'No selectable annotations.',
    'The recipe changed during validation. Apply again.',
    'Generate dimensions',
    'Set value',
    'Unset',
    'Set empty list',
    'Set cells',
    'Add row',
    'Add column',
    'Remove last row',
    'Remove last column',
    'Row {0}, column {1}',
    'Pick region point',
    'Click a point inside the hatch region.',
    'Catalogue key',
    'Corners',
    'Rectangle corner',
    'Two edges',
    'Parameter name',
    'Clear material',
    'Loading the MiniCAD fastener catalogue…',
    'Enter catalogue values for MiniCAD to validate during preview and apply.',
    'Create Drawing',
    'Edit Drawing Geometry',
    'Build 3D Model',
    'Extrude Closed Profiles',
    'Revolve Closed Profiles',
    'Canvas',
    'Geometry',
    'History',
    'View',
    'Annotations',
    'Imported STEP or STL',
    'Boolean result',
    'Boolean operation',
    'Base body',
    'Tool body',
    'Union',
    'Cut',
    'Intersection',
    'Create geometry',
    'Modify geometry',
    'Create layer',
    'Preview 3D',
    'Discard',
    'Copy failed.',
    'The editor did not receive the drawing in time.',
    'Add a body to the scene.',
    'No matching bodies.',
    'Recipe editor',
    'CAD recipe v1',
    'scene recipe v1',
    'native 3d command',
    'List',
    'Steps',
    'Bodies',
    'Profiles',
    'Parameters',
    'JSON',
    'No operations yet.',
    'No bodies yet.',
    'No profiles yet.',
    'Select an item.',
    'Add operation',
    'Add body',
    'Add',
    'Search',
    'Insert after the selected operation.',
    'No operations match the search.',
    'Apply',
    'Apply parameters',
    'Save JSON',
    'Open recipe…',
    'Cancel',
    'Close',
    'Copy',
    'Duplicate',
    'Up',
    'Down',
    'Delete',
    'modified',
    'Loading drawing…',
    'Select',
    'Select (Esc)',
    'Line',
    'Polyline',
    'Polyline (Enter to finish)',
    'Rectangle',
    'Circle',
    'Arc',
    'Fillet',
    'Fillet two edges',
    'Chamfer',
    'Chamfer two edges',
    'Closed polyline',
    'Undo',
    'Undo (Ctrl+Z)',
    'Redo',
    'Redo (Ctrl+Y)',
    'Delete selected (Del)',
    'Fit',
    'Fit (F)',
    'Snap',
    'Grid size',
    'Preview',
    'Layer',
    'Zoom in',
    'Zoom out',
    'Auto',
    '3D scene · drag to orbit · wheel to zoom',
    'MiniCAD result',
    'Hide preview',
    'Unsupported entities: {0}',
    'Schematic preview: STEP/STL sources are not rendered and boolean results are approximate.',
    '3D schematic preview exceeded its resource limit. Use the actual MiniCAD result.',
    '3D preview is unavailable. Build the extension to enable it.',
    'Select: click an entity; picked handles can be used by selection fields.',
    'Line: click start and end.',
    'Polyline: click vertices, Enter or double-click to finish.',
    'Rectangle: click two opposite corners.',
    'Circle: click the centre, then a point on the radius.',
    'Arc: click the centre, start and end.',
    'Click an existing edge.',
    'Pick 1/2: click the first edge',
    'Pick 2/2: click the second edge',
    'Corner operation added. Set the size in Parameters.',
    'Corner operations require an existing drawing.',
    'Operation added.',
    'Handle: {0}',
    'Applying…',
    'Previewing…',
    'Recipe JSON copied.',
    'Saved JSON to {0}',
    'The preview was opened in the existing 3D viewer.',
    'Actual MiniCAD result',
    'MiniCAD preview failed:',
    'Source',
    'entities',
    'actions',
    'vertices',
    'create',
    'edit',
    'both',
    'The source drawing has no drawable entities for the canvas.',
    'The source drawing could not be read for the canvas.',
    'The CNC project does not contain drawing.dxf.',
    'Select an edge, or use Fillet/Chamfer and pick two edges.',
    'Ready. Set the size and add the operation.',
    'Apply the size to all corners of the selected step.',
    'Select a rectangle or polyline step, or open Edit Drawing Geometry.',
    'The selected step is no longer available.',
    'The selected step has no editable corners.',
    'Only corners between straight edges can be rounded locally.',
    'Corner size is too large for this step.',
    'Corner operation applied.',
    'Draw a rectangle or polyline, or open Edit Drawing Geometry.',
    'Pick a different edge.',
    'Pick two adjacent edges of the same step.',
    'Fillet and chamfer are not supported for block inserts. Explode the block first.',
    'Only interior corners of an open polyline can be rounded.',
    'The block does not contain a single closed contour.',
    'Enter a positive size.',
    'Fillet radius',
    'Chamfer distance',
    'Current layer: {0}',
    'Current layer',
    'Hide layers to exclude them from the canvas and from edge picks. Click a layer to make it current.',
    'View cube',
    'Recipe loaded.',
    'This recipe does not match the editor mode.',
    'The recipe file is not valid JSON.',
    'The recipe must be CAD recipe v1 or scene recipe v1.',
    'The recipe file could not be read.',
    'Discard unsaved changes?',
    'Restored unsaved changes.',
    'Select at least one profile.',
    'Enter a positive extrusion depth.',
    'Enter a revolution angle greater than 0 and at most 360 degrees.',
    'The recipe must contain at least one operation.',
    'The recipe must contain at least one body.',
    'Open recipe',
    'Save recipe',
    'JSON files',
    'No profiles found in the drawing.',
    'Profile',
    'Closed',
    'Open',
    'Body',
    'Name',
    'Primitive',
    'STEP or STL source',
    'Transform',
    'Translation (X, Y, Z)',
    'Rotate X (degrees)',
    'Rotate Y (degrees)',
    'Rotate Z (degrees)',
    'Scale',
    'Mirror axis',
    'None',
    'Visible',
    'Point',
    'Bulge',
    'Add vertex',
    'Add pick',
    'Pick',
    'Segment',
    'Handles',
    'Use picked',
    'Layers',
    'Entity types',
    'Outer profiles',
    'Nested holes',
    'Construction plane',
    'Extrusion depth (mm)',
    'Revolution axis',
    'Revolution angle (degrees)',
    'Add at least two bodies before creating a boolean body.',
    'Read-only view of the JSON that Apply sends. Save writes it to a file.',
    'required',
    'finite number required',
    'integer required',
    'below {0}',
    'above {0}',
    'text required',
    'boolean required',
    'invalid choice',
    '{0} finite values required',
    'two points required',
    'at least two vertices',
    'each vertex needs X, Y and an optional bulge',
    '{0} picks required',
    'each pick needs a handle, a point and an optional segment index',
    'choose handles, layers or types',
    'at least one text line required',
    'text lines must not be empty',
    'at least one row required',
    'every row must have the same cells',
    'layer name required',
    'Operation {0}: {1}',
    'Body {0}: {1}',
    'missing op',
    'not available in this mode',
    'invalid object',
    'name required',
    'duplicate name',
    'exactly one of primitive, source or boolean is required',
    'unknown primitive',
    'STEP or STL source required',
    'invalid boolean operation',
    '{0} must reference an earlier body',
    'Transform must be an object.',
    'Translation requires three finite values.',
    'Rotation must be a list of axis and angle pairs.',
    'Rotation requires an axis and an angle.',
    'Scale must be a positive number.',
    'Mirror axis must be X, Y or Z.',
    'CAD recipe v1 actions required.',
    'Scene recipe v1 objects required.',
    'Add at least one operation.',
    'Add at least one body.',
    'Profile parameters required.',
    'The profile operation must be extrude or revolve.',
    'Profile handles must be hexadecimal entity handles.',
    'Selection handles must be hexadecimal entity handles.',
    'Preview in MiniCAD',
    'Return to recipe preview',
    'Calculating preview in MiniCAD…',
    'Select objects on the drawing, then choose an operation.',
    'Click an object to use it. Shift+click to select multiple objects.',
    'Pick edge {0} of {1}.',
    'Pick point {0} of 2.',
    'Click the point on the drawing.',
    'Select on drawing',
    'Pick on drawing',
    'Pick {0} on drawing',
    'Selection filters',
    'Selection filters (configured)',
    'Selected objects: {0}',
    'Edit step {0}',
    'Cancel selection',
    'Done',
    'The recipe changed; the preview was discarded.',
    'MiniCAD result (read-only). Return to the recipe to edit.',
    'Preview stops before step {0} ({1}). Use Preview in MiniCAD to see the result.',
    'Canvas picking is unavailable in this preview.',
    'The block contains curves that cannot be represented by a bulge polyline.',
    'The construction plane must be XY, XZ or YZ.',
    'The revolution axis must be X or Y.',
] as const;

function strings(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function asRecord(value: unknown): JsonRecord | undefined {
    return record(value) ? value : undefined;
}

function localizedField(field: FieldDef): FieldDef {
    return {
        ...field,
        label: t(field.label),
        ...(field.help ? { help: t(field.help) } : {}),
        ...(field.choices ? { choices: field.choices.map((choice) => ({ ...choice, label: t(choice.label) })) } : {}),
        ...(field.fields ? { fields: field.fields.map(localizedField) } : {}),
        ...(field.item ? { item: localizedField(field.item) } : {}),
    };
}

function localizedCatalog() {
    const catalog = publicCatalog();
    const localize = <T extends { label: string; fields: readonly FieldDef[]; description?: string }>(spec: T) => ({
        ...spec,
        label: t(spec.label),
        fields: spec.fields.map(localizedField),
        ...(spec.description ? { description: t(spec.description) } : {}),
    });
    return {
        operations: catalog.operations.map(localize),
        sceneActions: catalog.sceneActions.map(localize),
        primitives: catalog.primitives.map(localize),
        transform: localizedField(catalog.transform),
        contourFields: catalog.contourFields.map(localizedField),
        topologySelectors: Object.fromEntries(
            Object.entries(catalog.topologySelectors).map(([kind, fields]) => [kind, fields.map(localizedField)]),
        ),
    };
}

function labels() {
    return Object.fromEntries(labelKeys.map((key) => [key, t(key)]));
}

function contours(report: unknown): ProfileSummary[] {
    if (!record(report) || !Array.isArray(report.contour_details)) return [];
    return report.contour_details.flatMap((item) => {
        if (!record(item)) return [];
        const handles = strings(item.handles);
        if (!handles.length || item.problem) return [];
        return [
            {
                handles: handles.map((handle) => handle.toUpperCase()),
                layer: typeof item.layer === 'string' ? item.layer : '0',
                closed: item.closed === true,
                area: typeof item.area === 'number' ? item.area : undefined,
                bbox: Array.isArray(item.bbox)
                    ? item.bbox.filter((value): value is number => typeof value === 'number')
                    : undefined,
            },
        ];
    });
}

async function readBase(source?: string): Promise<{ bytes?: string; warning?: string }> {
    if (!source) return {};
    try {
        const extension = path.extname(source).toLowerCase();
        if (extension !== '.dxf' && extension !== '.cnc') {
            throw new Error(t('The source drawing could not be read for the canvas.'));
        }
        const input = await readFile(source);
        const drawing = extension === '.cnc' ? readCncDrawing(input) : input;
        return { bytes: drawing.toString('base64') };
    } catch (error) {
        return { warning: error instanceof Error ? error.message : String(error) };
    }
}

function initialProfile(options: EditorOptions): ProfileParameters {
    const parameters = options.profile?.parameters ?? {};
    const operation = options.profile?.operation ?? (options.mode === 'revolve' ? 'revolve' : 'extrude');
    const handles = strings(parameters.handles).length
        ? strings(parameters.handles)
        : typeof parameters.handles === 'string'
          ? parameters.handles.split(/[\s,]+/).filter(Boolean)
          : [];
    return {
        operation,
        source: options.source ?? options.profile?.source ?? '',
        handles: handles.map((handle) => handle.toUpperCase()),
        plane: ['XY', 'XZ', 'YZ'].includes(String(parameters.plane)) ? (parameters.plane as 'XY' | 'XZ' | 'YZ') : 'XY',
        ...(operation === 'extrude'
            ? { thickness: Number(parameters.thickness) || 10 }
            : { axis: parameters.axis === 'Y' ? 'Y' : 'X', angle: Number(parameters.angle) || 360 }),
    };
}

async function readThree(
    extension: vscode.Uri,
): Promise<{ root?: vscode.Uri; script?: string; cube?: string; cad?: string }> {
    try {
        const previewRoot = vscode.Uri.joinPath(extension, 'out', 'preview');
        const revision = (await readFile(vscode.Uri.joinPath(previewRoot, 'webview-revision').fsPath, 'utf8')).trim();
        if (!/^[a-f0-9]{16}$/.test(revision)) return {};
        const root = vscode.Uri.joinPath(previewRoot, 'webview', revision);
        await stat(vscode.Uri.joinPath(root, 'three-view.js').fsPath);
        await stat(vscode.Uri.joinPath(root, 'cad', 'cad.js').fsPath);
        const cube = vscode.Uri.joinPath(root, 'view-cube.js');
        const cubeExists = await stat(cube.fsPath).then(
            () => true,
            () => false,
        );
        return {
            root,
            script: vscode.Uri.joinPath(root, 'three-view.js').toString(),
            cad: vscode.Uri.joinPath(root, 'cad', 'cad.js').toString(),
            ...(cubeExists ? { cube: cube.toString() } : {}),
        };
    } catch {
        return {};
    }
}

export async function openRecipeEditor(extension: vscode.Uri, options: EditorOptions): Promise<EditorResult | null> {
    const root = vscode.Uri.joinPath(extension, 'resources', 'recipe-editor');
    const { root: threeRoot, script: threeScript, cube: cubeScript, cad: cadScript } = await readThree(extension);
    const titles: Record<EditorMode, string> = {
        create: t('Create Drawing'),
        edit: t('Edit Drawing Geometry'),
        scene: t('Build 3D Model'),
        extrude: t('Extrude Closed Profiles'),
        revolve: t('Revolve Closed Profiles'),
    };
    const html = await readFile(vscode.Uri.joinPath(root, 'index.html').fsPath, 'utf8');
    const panel = vscode.window.createWebviewPanel(
        'cadcam.recipeEditor',
        titles[options.mode],
        vscode.ViewColumn.Active,
        {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: threeRoot ? [root, threeRoot] : [root],
        },
    );
    const webview = panel.webview;
    const version = Date.now().toString(36);
    const style = `${webview.asWebviewUri(vscode.Uri.joinPath(root, 'style.css')).toString()}?v=${version}`;
    const script = `${webview.asWebviewUri(vscode.Uri.joinPath(root, 'app.js')).toString()}?v=${version}`;
    let settled = false;
    let sent = false;
    let previewRunning = false;
    let applyRunning = false;
    const stageController = new AbortController();
    let approved: { id: number; result: EditorResult } | undefined;
    const initialBase = options.host.workingDirectory ?? options.host.workspaceFolder ?? os.homedir();
    const baseDirectory = (payload: JsonRecord) =>
        typeof payload.base === 'string' && path.isAbsolute(payload.base) ? payload.base : initialBase;
    let resolve!: (value: EditorResult | null) => void;

    const finish = (value: EditorResult | null) => {
        if (settled) return;
        settled = true;
        stageController.abort();
        subscription.dispose();
        panel.dispose();
        resolve(value);
    };
    const post = (value: unknown) => {
        if (settled) return;
        Promise.resolve(webview.postMessage(value)).catch(() => undefined);
    };

    const subscription = webview.onDidReceiveMessage(async (request: unknown) => {
        const payload = asRecord(request);
        if (!payload || typeof payload.type !== 'string') return;
        try {
            if (payload.type === 'ready') {
                if (sent) return;
                sent = true;
                const base = await readBase(options.mode === 'scene' ? undefined : options.source);
                post({
                    type: 'init',
                    mode: options.mode,
                    title: titles[options.mode],
                    source: options.source ?? '',
                    locale: vscode.env.language,
                    recipeBase: initialBase,
                    dimensions: Boolean(options.source && options.host.dimensions),
                    labels: labels(),
                    catalog: localizedCatalog(),
                    profile: initialProfile(options),
                    three: threeScript ? webview.asWebviewUri(vscode.Uri.parse(threeScript)).toString() : '',
                    cube: cubeScript ? webview.asWebviewUri(vscode.Uri.parse(cubeScript)).toString() : '',
                    cad: cadScript ? webview.asWebviewUri(vscode.Uri.parse(cadScript)).toString() : '',
                    drawingAdapter: webview.asWebviewUri(vscode.Uri.joinPath(root, 'recipe-drawing.mjs')).toString(),
                    base: { bytes: base.bytes, warnings: base.warning ? [base.warning] : [] },
                });
                // The drawing must not wait for CAM/contour inspection. Only the profile
                // workflow needs its authoritative MiniCAD contour list.
                if (options.source && (options.mode === 'extrude' || options.mode === 'revolve')) {
                    try {
                        post({
                            type: 'profiles',
                            profiles: contours(
                                await options.host.inspect(['inspect', '--geometry', '--json', '--', options.source]),
                            ),
                        });
                    } catch {
                        post({ type: 'profiles', profiles: [] });
                    }
                }
                return;
            }
            if (payload.type === 'cancel') {
                finish(null);
                return;
            }
            if (payload.type === 'fastener-catalog') {
                try {
                    const report = await options.host.inspect(['cad', 'fasteners', '--json']);
                    if (!record(report) || !record(report.standards))
                        throw new Error(t('MiniCAD fastener catalogue is unavailable.'));
                    post({ type: 'fastener-catalog', standards: report.standards });
                } catch (error) {
                    post({ type: 'fastener-catalog', error: error instanceof Error ? error.message : String(error) });
                }
                return;
            }
            if (payload.type === 'dimensions') {
                const { source, host } = options;
                const { document } = payload;
                const { inspect, dimensions } = host;
                if (options.mode !== 'edit' || !source || !dimensions || !record(document)) return;
                try {
                    if (Array.isArray(document.actions) && !document.actions.length) await dimensions(source);
                    else
                        await withNativeCadPreview(inspect, document, 'edit', source, (drawing) =>
                            dimensions(drawing, true),
                        );
                } catch (error) {
                    post({ type: 'invalid', message: error instanceof Error ? error.message : String(error) });
                }
                return;
            }
            if (payload.type === 'annotation' && (options.mode === 'create' || options.mode === 'edit')) {
                const { id, handle, document } = payload;
                if (
                    typeof id !== 'number' ||
                    typeof handle !== 'string' ||
                    !/^[0-9A-F]+$/.test(handle) ||
                    !record(document) ||
                    !Array.isArray(document.actions)
                )
                    return;
                try {
                    const inspect = (file: string) => options.host.inspect(['inspect', '--json', '--', file]);
                    const report = document.actions.length
                        ? await withNativeCadPreview(
                              options.host.inspect,
                              document,
                              options.mode,
                              options.source,
                              inspect,
                          )
                        : options.source && (await inspect(options.source));
                    post({ type: 'annotation', id, ...annotationEditor(report, handle) });
                } catch (error) {
                    post({ type: 'annotation', id, error: error instanceof Error ? error.message : String(error) });
                }
                return;
            }
            if (payload.type === 'topology' && options.mode === 'scene') {
                const { id, document, object, kind } = payload;
                if (
                    !record(document) ||
                    typeof id !== 'number' ||
                    typeof object !== 'string' ||
                    (kind !== 'edge' && kind !== 'face' && kind !== 'vertex')
                )
                    return;
                try {
                    const errors = validateScene(document);
                    if (errors.length) throw new Error(errors.join('\n'));
                    const report = await withRecipeFile(async (file) => {
                        await writeNativeRecipe(file, rebaseScene(document, baseDirectory(payload)));
                        return options.host.inspect([
                            '3d',
                            'topology',
                            '--object',
                            object,
                            '--kind',
                            kind,
                            '--json',
                            '--',
                            file,
                        ]);
                    });
                    post({ type: 'topology', id, report });
                } catch (error) {
                    post({ type: 'topology', id, error: error instanceof Error ? error.message : String(error) });
                }
                return;
            }
            if (payload.type === 'cad-stage' && (options.mode === 'create' || options.mode === 'edit')) {
                const { id, document } = payload;
                if (typeof id !== 'number' || !Number.isSafeInteger(id)) return;
                try {
                    const inspect = (args: string[]) =>
                        options.host.inspectStage
                            ? options.host.inspectStage(args, stageController.signal)
                            : options.host.inspect(args);
                    post({
                        type: 'cad-stage',
                        id,
                        ...(await nativeCadStage(inspect, document, options.mode, options.source)),
                    });
                } catch (error) {
                    post({
                        type: 'cad-stage',
                        id,
                        completed: 0,
                        error: error instanceof Error ? error.message : String(error),
                    });
                }
                return;
            }
            if (payload.type === 'native-preview') {
                if (previewRunning || options.mode !== 'scene') return;
                const id = payload.id;
                if (typeof id !== 'number' || !Number.isSafeInteger(id)) return;
                previewRunning = true;
                try {
                    const document = asRecord(payload.document);
                    if (!document) throw new Error(t('Expected an object.'));
                    const errors = validateScene(document);
                    if (errors.length) throw new Error(errors.join('\n'));
                    const result = await nativeScenePreview(
                        (args) => options.host.inspect(args),
                        rebaseScene(document, baseDirectory(payload)),
                    );
                    post({ type: 'native-preview', id, ...result });
                } catch (error) {
                    post({ type: 'native-preview', id, error: error instanceof Error ? error.message : String(error) });
                } finally {
                    previewRunning = false;
                }
                return;
            }
            if (payload.type === 'confirm-apply') {
                if (approved && approved.id === payload.id) finish(approved.result);
                return;
            }
            if (payload.type === 'apply') {
                if (applyRunning || typeof payload.id !== 'number') return;
                const id = payload.id;
                const document = asRecord(payload.document);
                if (!document) return;
                approved = undefined;
                applyRunning = true;
                try {
                    let result: EditorResult;
                    let errors: string[];
                    if (options.mode === 'create' || options.mode === 'edit') {
                        const recipe = normalizeCad(document);
                        errors = validateCad(recipe);
                        result = { kind: 'cad', recipe };
                    } else if (options.mode === 'scene') {
                        errors = validateScene(document);
                        result = { kind: 'scene', recipe: rebaseScene(document, baseDirectory(payload)) };
                    } else {
                        const profile = document as unknown as ProfileParameters;
                        errors = validateProfile(profile);
                        result = { kind: 'profiles', profile: normalizeProfile(profile) };
                    }
                    if (errors.length) throw new Error(errors.join('\n'));
                    if (result.kind !== 'profiles') {
                        await validateNativeRecipe(
                            (args) => options.host.inspect(args),
                            result.kind,
                            result.recipe,
                            options.source,
                        );
                    }
                    approved = { id, result };
                    post({ type: 'apply-checked', id });
                } catch (error) {
                    post({ type: 'apply-checked', id, error: error instanceof Error ? error.message : String(error) });
                } finally {
                    applyRunning = false;
                }
                return;
            }
            if (payload.type === 'save') {
                const document = asRecord(payload.document);
                if (!document) return;
                const target = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file(
                        path.join(
                            options.host.workspaceFolder ?? os.homedir(),
                            options.mode === 'scene' ? 'scene-recipe.json' : 'drawing-recipe.json',
                        ),
                    ),
                    filters: { [t('JSON files')]: ['json'] },
                    saveLabel: t('Save recipe'),
                });
                if (!target) return;
                const snapshot = JSON.stringify(document);
                const output =
                    options.mode === 'scene'
                        ? rebaseScene(document, baseDirectory(payload), path.dirname(target.fsPath))
                        : normalizeCad(document);
                await vscode.workspace.fs.writeFile(
                    target,
                    new TextEncoder().encode(JSON.stringify(output, null, 2) + '\n'),
                );
                post({ type: 'saved', path: target.fsPath, snapshot });
                return;
            }
            if (payload.type === 'open') {
                const picked = await vscode.window.showOpenDialog({
                    canSelectMany: false,
                    defaultUri: options.host.workspaceFolder
                        ? vscode.Uri.file(options.host.workspaceFolder)
                        : undefined,
                    filters: { [t('JSON files')]: ['json'] },
                    openLabel: t('Open recipe'),
                });
                if (!picked?.length) return;
                let text: string;
                try {
                    text = await readFile(picked[0].fsPath, 'utf8');
                } catch {
                    post({ type: 'invalid', message: t('The recipe file could not be read.') });
                    return;
                }
                let parsed: unknown;
                try {
                    parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
                } catch {
                    post({ type: 'invalid', message: t('The recipe file is not valid JSON.') });
                    return;
                }
                const document = asRecord(parsed);
                if (!document || document.version !== 1) {
                    post({ type: 'invalid', message: t('The recipe must be CAD recipe v1 or scene recipe v1.') });
                    return;
                }
                const kind = Array.isArray(document.objects)
                    ? 'scene'
                    : Array.isArray(document.actions)
                      ? 'cad'
                      : undefined;
                if (!kind) {
                    post({ type: 'invalid', message: t('The recipe must be CAD recipe v1 or scene recipe v1.') });
                    return;
                }
                const recipe = kind === 'cad' ? normalizeCad(document) : migrateScene(document);
                const errors = kind === 'cad' ? validateCad(recipe) : validateScene(recipe);
                post({ type: 'loaded', kind, document: recipe, errors, base: path.dirname(picked[0].fsPath) });
                return;
            }
        } catch (error) {
            post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
        }
    });
    panel.onDidDispose(() => finish(null));
    webview.html = html
        .replaceAll('{{style}}', style)
        .replaceAll('{{script}}', script)
        .replaceAll('{{cspSource}}', webview.cspSource);
    return new Promise<EditorResult | null>((resolvePromise) => {
        resolve = resolvePromise;
    });
}

function normalizeProfile(profile: ProfileParameters): ProfileParameters {
    const rawHandles: unknown = profile.handles;
    const handles = strings(rawHandles).length
        ? strings(rawHandles)
        : typeof rawHandles === 'string'
          ? rawHandles.split(/[\s,]+/).filter(Boolean)
          : [];
    const result: ProfileParameters = {
        ...profile,
        handles: handles.map((handle) => handle.toUpperCase()),
        plane: ['XY', 'XZ', 'YZ'].includes(String(profile.plane)) ? profile.plane : 'XY',
    };
    if (profile.operation === 'revolve') {
        result.axis = profile.axis === 'Y' ? 'Y' : 'X';
        result.angle = Number(profile.angle) || 360;
    } else {
        result.thickness = Number(profile.thickness) || 10;
    }
    return result;
}
