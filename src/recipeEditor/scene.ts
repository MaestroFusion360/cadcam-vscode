import { exportSceneStep, usesNativeHistory } from '../afr/gateway';
import { monitor } from '../runtime/diagnostics';
import { sceneRequest } from './requests';
import { readFile, stat } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../core/localization';
import { resolvePreviewAssets } from '../preview/editor/previewAssets';
import {
    type SceneInspect,
    migrateScene,
    nativeModelPreview,
    nativeScenePreview,
    rebaseScene,
    validateNativeRecipe,
    withRecipeFile,
    writeNativeRecipe,
} from '../minicad/nativeRecipe';
import { message, record } from '../core/model';
import { labelKeys, localizedCatalog } from './sceneLabels';
import { JsonRecord, validateScene } from '../catalog/opCatalog';
import { resolveGroupTransforms, validateEditorScene } from './sceneTransform';
import { createRecipeWebview } from './webview';
import { playFrames } from './playback';
import { resolvePickedAction, scenePickFrame, scenePoint } from './scenePicking';

export interface SceneEditorHost {
    inspect(args: string[], signal?: AbortSignal): Promise<unknown>;
    connect?(lifetime: AbortSignal): NonNullable<SceneInspect['query']>;
    workingDirectory?: string;
    workspaceFolder?: string;
}

// Per CLI invocation; the runner terminates the child process on abort.
const INSPECT_TIMEOUT_MS = 5 * 60 * 1000;

function scopedInspect(host: SceneEditorHost, signal: AbortSignal): SceneInspect {
    const inspect: SceneInspect = async (args: string[]) => {
        const deadline = AbortSignal.timeout(INSPECT_TIMEOUT_MS);
        try {
            return await host.inspect(args, AbortSignal.any([signal, deadline]));
        } catch (error) {
            if (deadline.aborted) throw new Error(t('MiniCAD operation timed out.'));
            throw error;
        }
    };
    inspect.query = host.connect?.(signal);
    return inspect;
}

export interface SceneEditorResult {
    kind: 'scene';
    recipe: JsonRecord;
}

async function sceneResources(extension: vscode.Uri) {
    try {
        const assets = await resolvePreviewAssets(extension.fsPath);
        if (!assets) return undefined;
        const root = vscode.Uri.file(assets);
        const three = vscode.Uri.joinPath(root, 'three-view.js');
        const cube = vscode.Uri.joinPath(root, 'geometry', 'view-cube.js');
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
        ...(process.env.CADCAM_RECIPE_TEST === '1' ? { debug: true } : {}),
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
        editor: 'scene',
        mode: 'inspect',
        resources: resources ? [resources.root] : [],
    });
    const controller = new AbortController();
    const inspect = scopedInspect(host, controller.signal);
    let ready = false;
    let preview: ReturnType<typeof nativeModelPreview> | undefined;
    let disposed = false;
    let saving = false;
    const subscription = panel.webview.onDidReceiveMessage(async (request: unknown) => {
        if (disposed || !sceneRequest(request)) return;
        if (request.type === 'cancel') panel.dispose();
        else if (request.type === 'ready') {
            ready = true;
            post({ ...sceneInit(title, resources, resource), mode: 'inspect', source, report });
            if (!resources) return;
            try {
                preview ??= nativeModelPreview(inspect, source, report, object);
                const result = await preview;
                if (!disposed) post({ type: 'inspection-preview', ...result });
            } catch (error) {
                preview = undefined;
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
        controller.abort();
        subscription.dispose();
    });
    panel.webview.html = html;
}

export async function openSceneEditor(extension: vscode.Uri, host: SceneEditorHost): Promise<SceneEditorResult | null> {
    const resources = await sceneResources(extension);
    const title = t('Build 3D Model');
    const { panel, html, resource, post } = await createRecipeWebview(extension, title, {
        editor: 'scene',
        mode: 'scene',
        resources: resources ? [resources.root] : [],
    });
    const controller = new AbortController();
    const inspect = scopedInspect(host, controller.signal);
    const initialBase = host.workingDirectory ?? host.workspaceFolder ?? os.homedir();
    const baseDirectory = (payload: JsonRecord) =>
        typeof payload.base === 'string' && path.isAbsolute(payload.base) ? payload.base : initialBase;
    const check = (document: JsonRecord) => {
        const errors = validateScene(document);
        if (errors.length) throw new Error(errors.join('\n'));
    };
    const resolveDocument = (document: JsonRecord, base: string) =>
        resolveGroupTransforms(inspect, rebaseScene(document, base), check);

    return new Promise<SceneEditorResult | null>((resolve) => {
        let operation: 'apply' | 'preview' | 'file' | undefined;
        let disposed = false;
        let approved: { id: number; recipe: JsonRecord } | undefined;
        const subscription = panel.webview.onDidReceiveMessage(async (payload: unknown) => {
            if (!sceneRequest(payload) || disposed) return;
            let exported: string | undefined;
            const fileRequest =
                payload.type === 'export-step' ||
                payload.type === 'save' ||
                payload.type === 'open' ||
                payload.type === 'import-model';
            if (fileRequest && operation) {
                post({ type: 'file-finished', id: payload.id, error: t('Another editor operation is running.') });
                return;
            }
            if (fileRequest) {
                operation = 'file';
                approved = undefined;
            }
            let fileError: string | undefined;
            try {
                switch (payload.type) {
                    case 'ready':
                        approved = undefined;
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
                        if (typeof id !== 'number' || !record(document)) return;
                        if (operation) {
                            post({ type: 'apply-checked', id, error: t('Applying…') });
                            return;
                        }
                        operation = 'apply';
                        approved = undefined;
                        const finish = monitor(
                            (event) => panel.webview.postMessage(event),
                            'OCCT · ' + payload.type,
                            controller.signal,
                        );
                        try {
                            const recipe = await resolveDocument(document, baseDirectory(payload));
                            check(recipe);
                            await validateNativeRecipe(inspect, 'scene', recipe);
                            if (disposed) return;
                            approved = { id, recipe };
                            post({ type: 'apply-checked', id });
                        } catch (error) {
                            finish(error);
                            post({ type: 'apply-checked', id, error: message(error) });
                        } finally {
                            finish();
                            operation = undefined;
                        }
                        break;
                    }
                    case 'reject-apply':
                        if (approved?.id === payload.id) approved = undefined;
                        break;
                    case 'confirm-apply':
                        if (approved && approved.id === payload.id) {
                            resolve({ kind: 'scene', recipe: approved.recipe });
                            panel.dispose();
                        } else
                            post({
                                type: 'apply-checked',
                                id: payload.id,
                                error: t('The recipe changed during validation. Apply again.'),
                            });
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
                        const finish = monitor(
                            (event) => panel.webview.postMessage(event),
                            'OCCT · ' + payload.type,
                            controller.signal,
                        );
                        try {
                            const recipe = await resolveDocument(document, baseDirectory(payload));
                            check(recipe);
                            const report = await withRecipeFile(async (file) => {
                                await writeNativeRecipe(file, recipe);
                                const result = await inspect.query?.({ method: 'topology', scene: file, object, kind });
                                if (result !== undefined) return result;
                                return inspect([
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
                            finish(error);
                            post({ type: 'topology', id, error: message(error) });
                        } finally {
                            finish();
                        }
                        break;
                    }
                    case 'native-preview': {
                        const { id, document, selection, worldPivot } = payload;
                        if (typeof id !== 'number' || !Number.isSafeInteger(id) || !record(document)) return;
                        if (operation) {
                            post({ type: 'native-preview', id, error: t('Building OCCT preview…') });
                            return;
                        }
                        operation = 'preview';
                        approved = undefined;
                        const finish = monitor(
                            (event) => panel.webview.postMessage(event),
                            'OCCT · ' + payload.type,
                            controller.signal,
                        );
                        try {
                            const inputActions = Array.isArray(document.actions) ? document.actions : [];
                            const hasPick = selection !== undefined || worldPivot === true;
                            const input = hasPick ? { ...document, actions: inputActions.slice(0, -1) } : document;
                            const existingActions = hasPick ? inputActions.slice(0, -1) : inputActions;
                            let recipe = await resolveDocument(input, baseDirectory(payload));
                            const baseActions = Array.isArray(recipe.actions) ? recipe.actions : [];
                            const canReorder =
                                hasPick &&
                                existingActions.length === baseActions.length &&
                                !existingActions.some((item: unknown) => record(item) && item.op === 'group_transform');
                            let resolvedAction;
                            let resolvedPoint;
                            if (hasPick) {
                                const candidate: unknown = inputActions.at(-1);
                                if (!record(candidate)) throw new Error(t('Select faces or edges on the canvas.'));
                                check(recipe);
                                let action = candidate;
                                if (selection !== undefined) {
                                    resolvedAction = await resolvePickedAction(inspect, recipe, candidate, selection);
                                    action = resolvedAction;
                                } else {
                                    if (
                                        candidate.op !== 'pivot' ||
                                        candidate.mode !== 'custom' ||
                                        typeof candidate.object !== 'string' ||
                                        !candidate.object.trim() ||
                                        !scenePoint(candidate.point)
                                    )
                                        throw new Error(t('Could not resolve the body coordinate system.'));
                                    const toLocal = await scenePickFrame(inspect, recipe, candidate.object);
                                    resolvedPoint = toLocal(candidate.point);
                                    action = { ...candidate, point: resolvedPoint };
                                }
                                const actions = Array.isArray(recipe.actions) ? recipe.actions : [];
                                recipe = { ...recipe, actions: [...actions, action] };
                            }
                            check(recipe);
                            if (resolvedAction?.op === 'measure') {
                                const report = await validateNativeRecipe(inspect, 'scene', recipe);
                                const result: unknown =
                                    record(report) && Array.isArray(report.actions) ? report.actions.at(-1) : undefined;
                                if (
                                    !record(result) ||
                                    result.op !== 'measure' ||
                                    (!record(result.measurement) && !record(result.properties))
                                )
                                    throw new Error(t('Measurement unavailable.'));
                                post({ type: 'native-preview', id, resolvedAction, measurementResult: result });
                                break;
                            }
                            try {
                                const result = await nativeScenePreview(inspect, recipe, { separate: true });
                                post({ type: 'native-preview', id, ...result, resolvedAction, resolvedPoint });
                            } catch (error) {
                                const selectable = (item: unknown) =>
                                    record(item) &&
                                    (item.op === 'fillet' || item.op === 'chamfer') &&
                                    typeof item.object === 'string' &&
                                    item.object.trim() &&
                                    record(item.select) &&
                                    item.select.selector !== undefined &&
                                    item.select.indices === undefined;
                                const candidate = resolvedAction;
                                if (!canReorder || !record(candidate) || !selectable(candidate)) throw error;
                                let start = baseActions.length;
                                while (
                                    start > 0 &&
                                    selectable(baseActions[start - 1]) &&
                                    baseActions[start - 1].object === candidate.object
                                )
                                    start--;
                                if (start === baseActions.length) throw error;
                                const reordered = {
                                    ...recipe,
                                    actions: [...baseActions.slice(0, start), candidate, ...baseActions.slice(start)],
                                };
                                check(reordered);
                                let result;
                                try {
                                    result = await nativeScenePreview(inspect, reordered, { separate: true });
                                } catch {
                                    throw error;
                                }
                                post({
                                    type: 'native-preview',
                                    id,
                                    ...result,
                                    resolvedAction: candidate,
                                    resolvedPoint,
                                    insertAt: start,
                                });
                            }
                        } catch (error) {
                            finish(error);
                            post({ type: 'native-preview', id, error: message(error) });
                        } finally {
                            finish();
                            operation = undefined;
                        }
                        break;
                    }
                    case 'export-step': {
                        const recipe = await resolveDocument(payload.document, baseDirectory(payload));
                        check(recipe);
                        if (disposed) return;
                        const target = await vscode.window.showSaveDialog({
                            defaultUri: vscode.Uri.file(path.join(host.workspaceFolder ?? os.homedir(), 'model.step')),
                            filters: { STEP: ['step', 'stp'] },
                            saveLabel: t('Export STEP'),
                        });
                        if (!target || disposed) return;
                        if (usesNativeHistory(recipe)) {
                            // MiniCAD owns resolve history; OCCT cannot reproduce it.
                            await withRecipeFile(async (file) => {
                                await writeNativeRecipe(file, recipe);
                                await inspect([
                                    '3d',
                                    'apply',
                                    '--all',
                                    '--visible-only',
                                    '-o',
                                    target.fsPath,
                                    '--json',
                                    '--overwrite',
                                    '--',
                                    file,
                                ]);
                            });
                        } else await exportSceneStep(recipe, target.fsPath, controller.signal);
                        exported = target.fsPath;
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
                        if (!target || disposed) return;
                        const base = baseDirectory(payload);
                        const recipe = await resolveDocument(document, base);
                        if (disposed) return;
                        const output = rebaseScene(
                            { ...recipe, objects: document.objects },
                            base,
                            path.dirname(target.fsPath),
                        );
                        await vscode.workspace.fs.writeFile(
                            target,
                            Buffer.from(JSON.stringify(output, null, 2) + '\n'),
                        );
                        post({
                            type: 'saved',
                            id: payload.id,
                            path: target.fsPath,
                            snapshot: JSON.stringify(document),
                        });
                        break;
                    }
                    case 'open':
                    case 'import-model': {
                        const importing = payload.type === 'import-model';
                        const picked = await vscode.window.showOpenDialog({
                            canSelectMany: false,
                            defaultUri: host.workspaceFolder ? vscode.Uri.file(host.workspaceFolder) : undefined,
                            filters: importing
                                ? { [t('STEP or STL source')]: ['step', 'stp', 'stl'] }
                                : { [t('3D scenes and models')]: ['json', 'step', 'stp', 'stl'] },
                            openLabel: t(importing ? 'Import' : 'Open'),
                        });
                        if (!picked?.[0] || disposed) return;
                        const file = picked[0].fsPath;
                        if (importing) {
                            if (/\.(step|stp|stl)$/i.test(file)) post({ type: 'model-imported', source: file });
                            else post({ type: 'invalid', message: t('STEP or STL source required') });
                            return;
                        }
                        if (/\.(step|stp|stl)$/i.test(file)) {
                            const document = { version: 1, objects: [{ name: path.parse(file).name, source: file }] };
                            post({
                                type: 'loaded',
                                kind: 'scene',
                                document,
                                errors: validateEditorScene(document),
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
                            errors: validateEditorScene(document),
                            base: path.dirname(file),
                        });
                        break;
                    }
                }
            } catch (error) {
                if (fileRequest) fileError = message(error);
                else post({ type: 'error', message: message(error) });
            } finally {
                if (fileRequest) {
                    operation = undefined;
                    if (!disposed)
                        post({
                            type: 'file-finished',
                            id: payload.id,
                            error: fileError,
                            ...(exported ? { exported } : {}),
                        });
                }
            }
        });
        panel.onDidDispose(() => {
            disposed = true;
            controller.abort();
            subscription.dispose();
            resolve(null);
        });
        panel.webview.html = html;
    });
}

export async function playSceneRecipe(
    extension: vscode.Uri,
    host: SceneEditorHost,
    source: string,
    signal: AbortSignal,
    produce: (
        inspect: SceneInspect,
        emit: (frame: Record<string, unknown>) => Promise<void>,
        signal: AbortSignal,
    ) => Promise<void>,
) {
    const resources = await sceneResources(extension);
    if (!resources) throw new Error(t('Could not display the preview.'));
    const title = t('Build 3D Model');
    const { panel, html, resource } = await createRecipeWebview(extension, title, {
        editor: 'scene',
        mode: 'inspect',
        resources: [resources.root],
    });
    await playFrames(
        panel,
        html,
        { ...sceneInit(title, resources, resource), mode: 'inspect', source, report: { objects: [] } },
        signal,
        (emit, active) => produce(scopedInspect(host, active), emit, active),
    );
}
