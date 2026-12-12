import { readFile, stat } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../localization';
import {
    migrateScene,
    nativeModelPreview,
    nativeScenePreview,
    rebaseScene,
    validateNativeRecipe,
    withRecipeFile,
    writeNativeRecipe,
} from '../minicad/nativeRecipe';
import { message, record } from '../model';
import { FieldDef, JsonRecord, publicCatalog, validateScene } from '../opCatalog';
import { resolveGroupTransforms } from './sceneTransform';
import { createRecipeWebview } from './webview';

export interface SceneEditorHost {
    inspect(args: string[]): Promise<unknown>;
    workingDirectory?: string;
    workspaceFolder?: string;
}

export interface SceneEditorResult {
    kind: 'scene';
    recipe: JsonRecord;
}

const labelKeys = [
    '3D preview is unavailable. Build the extension to enable it.',
    '3D scene · drag to orbit · wheel to zoom',
    'Actions',
    'Add',
    'Add a body to the scene.',
    'Add action',
    'Add at least two bodies before creating a boolean body.',
    'Add body',
    'Add visibility action',
    'Apply',
    'Applying…',
    'Bodies',
    'Body',
    'Bounds',
    'Build 3D Model',
    'Cancel',
    'Canvas',
    'Choose a body to inspect.',
    'Clear material',
    'Close',
    'Copy',
    'Copy failed.',
    'Cut',
    'Default',
    'Delete',
    'Delete selected (Del)',
    'Discard',
    'Discard unsaved changes?',
    'Down',
    'Duplicate',
    'Fit',
    'Fit (F)',
    'History',
    'Insert after the selected operation.',
    'Inspect',
    'Inspect 3D Model',
    'Inspect input topology',
    'Intersection',
    'JSON',
    'List',
    'MiniCAD report',
    'Name',
    'Native MiniCAD result',
    'Building MiniCAD preview…',
    'Apply Boolean',
    'Apply transform',
    'Group transformed.',
    '{0} bodies selected',
    'Enter a group transformation.',
    'Enter an axis and angle for every rotation and a positive scale.',
    'The selected bodies are not available in the 3D view.',
    'Recipe dimensions must be finite.',
    'Transform',
    'Add at least two STEP or primitive solids.',
    'The scene changed during the Boolean operation. Apply again.',
    'Boolean applied: {0}',
    'Subtract',
    'Intersect',
    'Type',
    'Triangles',
    'Surface area',
    'Volume',
    'Save report',
    'No',
    'No bodies yet.',
    'No matching bodies.',
    'No operations match the search.',
    'No operations yet.',
    'No visible bodies in the MiniCAD result.',
    'New scene',
    'Open 3D scene or model',
    'Operation added.',
    'Parameter name',
    'Parameters',
    'Primitive',
    'Reading topology from MiniCAD…',
    'Recipe JSON copied.',
    'Recipe loaded.',
    'Redo',
    'Redo (Ctrl+Y)',
    'Restored unsaved changes.',
    'STEP or STL source',
    'Save recipe',
    'Saved JSON to {0}',
    'Scene contents',
    'Search',
    'Select',
    'Select all',
    'Clear selection',
    'Copy selected',
    'Paste',
    'Copied {0} items',
    'Pasted {0} items',
    'Selector nesting limit exceeded',
    'Set empty list',
    'Set value',
    'Steps',
    'The editor did not receive the scene in time.',
    'The recipe changed during validation. Apply again.',
    'The recipe changed; the preview was discarded.',
    'Undo',
    'Undo (Ctrl+Z)',
    'Union',
    'Unset',
    'Up',
    'View cube',
    'Visible',
    'Yes',
    'invalid object',
    'modified',
    'Base body',
    'Boolean operation',
    'Boolean result',
    'Imported STEP or STL',
    'Preserve STEP assembly',
    'Text',
    'Number',
    'Boolean',
    'Object',
    'Null',
    'Tool body',
    'Value',
    'edge',
    'face',
    'vertex',
];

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
        sceneActions: catalog.sceneActions.map(localize),
        primitives: catalog.primitives.map(localize),
        transform: localizedField(catalog.transform),
        topologySelectors: Object.fromEntries(
            Object.entries(catalog.topologySelectors).map(([kind, fields]) => [kind, fields.map(localizedField)]),
        ),
    };
}

async function sceneResources(extension: vscode.Uri) {
    try {
        const preview = vscode.Uri.joinPath(extension, 'out', 'preview');
        const revision = (await readFile(vscode.Uri.joinPath(preview, 'webview-revision').fsPath, 'utf8')).trim();
        if (!/^[a-f0-9]{16}$/.test(revision)) return undefined;
        const root = vscode.Uri.joinPath(preview, 'webview', revision);
        const three = vscode.Uri.joinPath(root, 'three-view.js');
        const cube = vscode.Uri.joinPath(root, 'view-cube.js');
        await stat(three.fsPath);
        const cubeExists = await stat(cube.fsPath).then(
            () => true,
            () => false,
        );
        return { root, three, cube: cubeExists ? cube : undefined };
    } catch {
        return undefined;
    }
}

function sceneInit(
    title: string,
    resources: Awaited<ReturnType<typeof sceneResources>>,
    resource: (uri: vscode.Uri) => string,
) {
    return {
        type: 'init',
        title,
        locale: vscode.env.language,
        labels: Object.fromEntries(labelKeys.map((key) => [key, t(key)])),
        catalog: localizedCatalog(),
        three: resources ? resource(resources.three) : '',
        cube: resources?.cube ? resource(resources.cube) : '',
    };
}

export async function openSceneInspector(
    extension: vscode.Uri,
    host: SceneEditorHost,
    source: string,
    report: unknown,
    object?: string,
) {
    const resources = await sceneResources(extension);
    const title = t('Inspect 3D Model');
    const { panel, html, resource, post } = await createRecipeWebview(extension, title, {
        resources: resources ? [resources.root] : [],
    });
    let ready = false;
    let disposed = false;
    let saving = false;
    const subscription = panel.webview.onDidReceiveMessage(async (request: unknown) => {
        if (!record(request)) return;
        if (request.type === 'cancel') panel.dispose();
        else if (request.type === 'ready' && !ready) {
            ready = true;
            post({ ...sceneInit(title, resources, resource), mode: 'inspect', source, report });
            if (!resources) return;
            try {
                const result = await nativeModelPreview(host.inspect, source, report, object);
                if (!disposed) post({ type: 'inspection-preview', ...result });
            } catch (error) {
                if (!disposed) post({ type: 'inspection-preview', error: message(error) });
            }
        } else if (request.type === 'save' && ready && !saving) {
            saving = true;
            try {
                const target = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file(path.join(path.dirname(source), 'scene-report.json')),
                    filters: { [t('JSON files')]: ['json'] },
                    saveLabel: t('Save report'),
                });
                if (target && !disposed) {
                    await vscode.workspace.fs.writeFile(target, Buffer.from(JSON.stringify(report, null, 2) + '\n'));
                    post({ type: 'report-saved', path: target.fsPath });
                }
            } catch (error) {
                if (!disposed) post({ type: 'error', message: message(error) });
            } finally {
                saving = false;
            }
        }
    });
    panel.onDidDispose(() => {
        disposed = true;
        subscription.dispose();
    });
    panel.webview.html = html;
}

export async function openSceneEditor(extension: vscode.Uri, host: SceneEditorHost): Promise<SceneEditorResult | null> {
    const resources = await sceneResources(extension);
    const title = t('Build 3D Model');
    const { panel, html, resource, post } = await createRecipeWebview(extension, title, {
        resources: resources ? [resources.root] : [],
    });
    const initialBase = host.workingDirectory ?? host.workspaceFolder ?? os.homedir();
    const baseDirectory = (payload: JsonRecord) =>
        typeof payload.base === 'string' && path.isAbsolute(payload.base) ? payload.base : initialBase;
    const check = (document: JsonRecord) => {
        const errors = validateScene(document);
        if (errors.length) throw new Error(errors.join('\n'));
    };
    const resolveDocument = (document: JsonRecord, base: string) =>
        resolveGroupTransforms(host.inspect, rebaseScene(document, base), check);

    return new Promise<SceneEditorResult | null>((resolve) => {
        let sent = false;
        let applying = false;
        let previewing = false;
        let approved: { id: number; recipe: JsonRecord } | undefined;
        const subscription = panel.webview.onDidReceiveMessage(async (payload: unknown) => {
            if (!record(payload)) return;
            try {
                switch (payload.type) {
                    case 'ready':
                        if (sent) return;
                        sent = true;
                        post({
                            ...sceneInit(title, resources, resource),
                            mode: 'scene',
                            recipeBase: initialBase,
                        });
                        break;
                    case 'cancel':
                        panel.dispose();
                        break;
                    case 'apply': {
                        const { id, document } = payload;
                        if (applying || typeof id !== 'number' || !record(document)) return;
                        applying = true;
                        approved = undefined;
                        try {
                            const recipe = await resolveDocument(document, baseDirectory(payload));
                            check(recipe);
                            await validateNativeRecipe(host.inspect, 'scene', recipe);
                            approved = { id, recipe };
                            post({ type: 'apply-checked', id });
                        } catch (error) {
                            post({ type: 'apply-checked', id, error: message(error) });
                        } finally {
                            applying = false;
                        }
                        break;
                    }
                    case 'confirm-apply':
                        if (approved && approved.id === payload.id) {
                            resolve({ kind: 'scene', recipe: approved.recipe });
                            panel.dispose();
                        }
                        break;
                    case 'topology': {
                        const { id, document, object, kind } = payload;
                        if (
                            typeof id !== 'number' ||
                            !record(document) ||
                            typeof object !== 'string' ||
                            (kind !== 'edge' && kind !== 'face' && kind !== 'vertex')
                        )
                            return;
                        try {
                            const recipe = await resolveDocument(document, baseDirectory(payload));
                            check(recipe);
                            const report = await withRecipeFile(async (file) => {
                                await writeNativeRecipe(file, recipe);
                                return host.inspect([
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
                            post({ type: 'topology', id, error: message(error) });
                        }
                        break;
                    }
                    case 'native-preview': {
                        const { id, document } = payload;
                        if (previewing || typeof id !== 'number' || !Number.isSafeInteger(id) || !record(document))
                            return;
                        previewing = true;
                        try {
                            const recipe = await resolveDocument(document, baseDirectory(payload));
                            check(recipe);
                            const result = await nativeScenePreview(host.inspect, recipe, { separate: true });
                            post({ type: 'native-preview', id, ...result });
                        } catch (error) {
                            post({ type: 'native-preview', id, error: message(error) });
                        } finally {
                            previewing = false;
                        }
                        break;
                    }
                    case 'save': {
                        const { document } = payload;
                        if (!record(document)) return;
                        const target = await vscode.window.showSaveDialog({
                            defaultUri: vscode.Uri.file(
                                path.join(host.workspaceFolder ?? os.homedir(), 'scene-recipe.json'),
                            ),
                            filters: { [t('JSON files')]: ['json'] },
                            saveLabel: t('Save recipe'),
                        });
                        if (!target) return;
                        const base = baseDirectory(payload);
                        const recipe = await resolveDocument(document, base);
                        const output = rebaseScene(
                            { ...recipe, objects: document.objects },
                            base,
                            path.dirname(target.fsPath),
                        );
                        await vscode.workspace.fs.writeFile(
                            target,
                            Buffer.from(JSON.stringify(output, null, 2) + '\n'),
                        );
                        post({ type: 'saved', path: target.fsPath, snapshot: JSON.stringify(document) });
                        break;
                    }
                    case 'open': {
                        const picked = await vscode.window.showOpenDialog({
                            canSelectMany: false,
                            defaultUri: host.workspaceFolder ? vscode.Uri.file(host.workspaceFolder) : undefined,
                            filters: { [t('3D scenes and models')]: ['json', 'step', 'stp', 'stl'] },
                            openLabel: t('Open'),
                        });
                        if (!picked?.[0]) return;
                        const file = picked[0].fsPath;
                        if (/\.(step|stp|stl)$/i.test(file)) {
                            const document = { version: 1, objects: [{ name: path.parse(file).name, source: file }] };
                            post({
                                type: 'loaded',
                                kind: 'scene',
                                document,
                                errors: validateScene(document),
                                base: path.dirname(file),
                            });
                            return;
                        }
                        let text: string;
                        try {
                            text = await readFile(file, 'utf8');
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
                        if (!record(parsed) || parsed.version !== 1 || !Array.isArray(parsed.objects)) {
                            post({ type: 'invalid', message: t('The recipe must be a version 1 scene recipe.') });
                            return;
                        }
                        const document = migrateScene(parsed);
                        post({
                            type: 'loaded',
                            kind: 'scene',
                            document,
                            errors: validateScene(document),
                            base: path.dirname(file),
                        });
                        break;
                    }
                }
            } catch (error) {
                post({ type: 'error', message: message(error) });
            }
        });
        panel.onDidDispose(() => {
            subscription.dispose();
            resolve(null);
        });
        panel.webview.html = html;
    });
}
