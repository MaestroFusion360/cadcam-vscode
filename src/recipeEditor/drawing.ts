import { drawingRequest } from './requests';
import { stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../core/localization';
import { readBoundedFile } from '../runtime/readBoundedFile';
import { resolvePreviewAssets } from '../preview/editor/previewAssets';
import { message, RunResult } from '../core/model';
import { readDrawingSource } from './drawingSource';
import { drawingLabelKeys } from './drawingLabels';
import { createRecipeWebview } from './webview';
import { playFrames } from './playback';

export interface InspectDrawingOptions {
    mode: 'inspect';
    source: string;
}

export interface EditDrawingOptions {
    mode: 'create' | 'edit';
    source?: string;
    apply(dxf: string, signal?: AbortSignal): Promise<RunResult>;
    agent?: { actions: Record<string, unknown>[]; previewSteps: boolean; signal: AbortSignal; output: string };
}

let graphicProperties: import('../../types/protocol/requests').GraphicProperties | undefined;

const debugProbe = process.env.CADCAM_RECIPE_TEST === '1';

async function nativeDrawingResources(extension: vscode.Uri) {
    try {
        const assets = await resolvePreviewAssets(extension.fsPath);
        if (!assets) return undefined;
        const root = vscode.Uri.file(assets);
        const engine = vscode.Uri.joinPath(root, 'cad', 'cad.js');
        await stat(engine.fsPath);
        const adapter = vscode.Uri.joinPath(
            extension,
            'src',
            'recipeEditor',
            'drawing-editor',
            'native',
            'recipe-drawing.mjs',
        );
        await stat(adapter.fsPath);
        return { root, engine, adapter };
    } catch {
        return undefined;
    }
}

export async function openDrawingEditor(extension: vscode.Uri, options: InspectDrawingOptions | EditDrawingOptions) {
    const controller = new AbortController();
    let activeSource = options.source;
    const agent = options.mode === 'inspect' ? undefined : options.agent;
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    const directory = () => (activeSource ? path.dirname(activeSource) : workspace);
    const read = async (source: string) => {
        const documentSource = source;
        const sourceName = path.basename(source);
        if (path.extname(source).toLowerCase() === '.json') {
            const document: unknown = JSON.parse(
                (await readBoundedFile(source, 32 * 1024 * 1024, controller.signal))
                    .toString('utf8')
                    .replace(/^\uFEFF/, ''),
            );
            return { source: sourceName, documentSource, document };
        }
        return {
            source: sourceName,
            documentSource,
            drawing: await readDrawingSource(extension.fsPath, source, controller.signal),
        };
    };
    const title = t(
        options.mode === 'inspect'
            ? 'Inspect Drawing'
            : options.mode === 'edit'
              ? 'Edit Drawing Geometry'
              : 'Create Drawing',
    );
    const native = await nativeDrawingResources(extension);
    const { panel, html, post, resource } = await createRecipeWebview(extension, title, {
        editor: 'drawing',
        mode: options.mode,
        fontResource: options.source ? vscode.Uri.file(options.source) : undefined,
        resources: native ? [native.root] : [],
    });

    return new Promise<RunResult | undefined>((resolve) => {
        let disposed = false;
        let busy = false;
        let applied: RunResult | undefined;
        let sent = false;
        let pendingSource: string | undefined;
        let reloadPending = false;
        let agentStarted = false;
        let agentFinished = false;
        const finishAgent = (result: RunResult) => {
            if (!agent || agentFinished) return;
            agentFinished = true;
            clearTimeout(agentTimer);
            agent.signal.removeEventListener('abort', cancelAgent);
            resolve(result);
        };
        const cancelAgent = () => {
            finishAgent({ status: 'cancelled', steps: [], files: [] });
            panel.dispose();
        };
        const agentTimer =
            agent &&
            setTimeout(() => {
                finishAgent({
                    status: 'error',
                    steps: [],
                    files: [],
                    error: 'Drawing editor did not finish the requested construction.',
                });
                if (!disposed) panel.dispose();
            }, 120000);
        if (agent?.signal.aborted) {
            cancelAgent();
            return;
        }
        agent?.signal.addEventListener('abort', cancelAgent, { once: true });
        async function handle(request: unknown): Promise<void> {
            if (!drawingRequest(request) || disposed) return;
            try {
                if (request.type === 'opened') {
                    if (pendingSource && request.documentSource === pendingSource) {
                        activeSource = pendingSource;
                        pendingSource = undefined;
                    }
                    return;
                }
                if (request.type === 'ready') {
                    if (busy) {
                        reloadPending = true;
                        return;
                    }
                    sent = true;
                    post({
                        type: 'init',
                        mode: options.mode,
                        title,
                        documentSource: activeSource ?? '',
                        locale: vscode.env.language,
                        native: native && { engine: resource(native.engine), adapter: resource(native.adapter) },
                        labels: Object.fromEntries(drawingLabelKeys.map((key) => [key, t(key)])),
                        ...(debugProbe ? { debug: true } : {}),
                    });
                    if (agent && !agentStarted) {
                        agentStarted = true;
                        busy = true;
                        post({ type: 'agent-build', actions: agent.actions, previewSteps: agent.previewSteps });
                        return;
                    }
                    if (activeSource) {
                        busy = true;
                        let error: string | undefined;
                        try {
                            post({ type: 'loaded', ...(await read(activeSource)) });
                        } catch (failure) {
                            error = message(failure);
                        } finally {
                            busy = false;
                            post({ type: 'open-finished', error });
                        }
                    }
                    return;
                }
                if (!sent) return;
                if (request.type === 'agent-built') {
                    if (!agent || agentFinished || options.mode === 'inspect') return;
                    busy = false;
                    if (request.error || !request.dxf) {
                        const error = request.error ?? 'Drawing editor did not return DXF.';
                        post({ type: 'agent-error', message: error });
                        finishAgent({ status: 'error', steps: [], files: [], error });
                        return;
                    }
                    try {
                        agent.signal.throwIfAborted();
                        const result = await options.apply(request.dxf, agent.signal);
                        if (result.status === 'ok') {
                            activeSource = agent.output;
                            post({ type: 'agent-saved', path: agent.output });
                            finishAgent({ ...result, drawing: request.report });
                        } else {
                            post({ type: 'agent-error', message: result.error ?? 'Drawing creation cancelled.' });
                            finishAgent(result);
                        }
                    } catch (error) {
                        post({ type: 'agent-error', message: message(error) });
                        finishAgent({ status: 'error', steps: [], files: [], error: message(error) });
                    }
                    return;
                }
                if (request.type === 'copy-properties') {
                    graphicProperties = request.properties;
                    return;
                }
                if (request.type === 'paste-properties') {
                    if (options.mode !== 'inspect')
                        post({ type: 'graphic-properties', id: request.id, properties: graphicProperties });
                    return;
                }
                if (busy) {
                    if (request.type === 'cancel') post({ type: 'cancel-finished' });
                    if (request.type === 'open' || request.type === 'new') post({ type: 'open-finished' });
                    if (request.type === 'save') post({ type: 'save-finished' });
                    if (request.type === 'save-dxf') post({ type: 'save-dxf-finished' });
                    if (request.type === 'apply') post({ type: 'apply-finished' });
                    return;
                }
                busy = true;
                let error: string | undefined;
                try {
                    if (request.type === 'open' || request.type === 'new' || request.type === 'cancel') {
                        if (request.dirty === true) {
                            const discard = t('Discard');
                            if (
                                (await vscode.window.showWarningMessage(
                                    t('Discard unsaved changes?'),
                                    { modal: true },
                                    discard,
                                )) !== discard
                            )
                                return;
                        }
                        if (disposed) return;
                        if (request.type === 'cancel') {
                            panel.dispose();
                            return;
                        }
                        if (options.mode === 'inspect') return;
                        if (request.type === 'new') {
                            pendingSource = undefined;
                            activeSource = undefined;
                            post({ type: 'new-approved' });
                            return;
                        }
                        const selected = await vscode.window.showOpenDialog({
                            defaultUri: vscode.Uri.file(directory()),
                            canSelectMany: false,
                            filters: { [t('Supported files')]: ['dxf', 'dwg', 'cnc', 'json'] },
                        });
                        if (!selected?.[0] || disposed) return;
                        const source = selected[0].fsPath;
                        const contents = await read(source);
                        pendingSource = source;
                        post({ type: 'loaded', ...contents });
                    } else if (request.type === 'save') {
                        const name = options.mode === 'inspect' ? 'drawing-report.json' : 'drawing.json';
                        const target = await vscode.window.showSaveDialog({
                            defaultUri: vscode.Uri.file(path.join(directory(), name)),
                            filters: { JSON: ['json'] },
                        });
                        if (!disposed && target) {
                            await vscode.workspace.fs.writeFile(
                                target,
                                Buffer.from(JSON.stringify(request.document, null, 2) + '\n'),
                            );
                            post({ type: 'saved', path: target.fsPath });
                        }
                    } else if (request.type === 'save-dxf' && options.mode !== 'inspect') {
                        const target = await vscode.window.showSaveDialog({
                            defaultUri: vscode.Uri.file(path.join(directory(), 'drawing.dxf')),
                            filters: { DXF: ['dxf'] },
                        });
                        if (!disposed && target) {
                            await vscode.workspace.fs.writeFile(target, Buffer.from(request.dxf, 'utf8'));
                            post({ type: 'saved', path: target.fsPath });
                        }
                    } else if (
                        request.type === 'apply' &&
                        options.mode !== 'inspect' &&
                        typeof request.dxf === 'string'
                    ) {
                        const result = await options.apply(request.dxf, controller.signal);
                        if (result.status === 'ok') {
                            applied = result;
                            if (!disposed) panel.dispose();
                        } else {
                            error = result.error;
                        }
                    }
                } catch (failure) {
                    error = message(failure);
                } finally {
                    busy = false;
                    if (!disposed) {
                        if (request.type === 'open' || request.type === 'new') post({ type: 'open-finished', error });
                        if (request.type === 'save') post({ type: 'save-finished', error });
                        if (request.type === 'save-dxf') post({ type: 'save-dxf-finished', error });
                        if (request.type === 'apply') post({ type: 'apply-finished', error });
                        if (request.type === 'cancel') post({ type: 'cancel-finished', error });
                    }
                }
            } catch (error) {
                post({ type: 'open-finished', error: message(error) });
            }
        }
        const subscription = panel.webview.onDidReceiveMessage(async (request) => {
            await handle(request);
            while (reloadPending && !busy && !disposed) {
                reloadPending = false;
                await handle({ type: 'ready' });
            }
        });
        panel.onDidDispose(() => {
            disposed = true;
            controller.abort();
            subscription.dispose();
            if (agent && !agentFinished) finishAgent({ status: 'cancelled', steps: [], files: [] });
            else resolve(applied);
        });
        panel.webview.html = html;
        if (options.mode === 'inspect') resolve(undefined);
    });
}

export async function playDrawingRecipe(
    extension: vscode.Uri,
    signal: AbortSignal,
    produce: Parameters<typeof playFrames>[4],
) {
    const native = await nativeDrawingResources(extension);
    const title = t('Create Drawing');
    const { panel, html, resource } = await createRecipeWebview(extension, title, {
        editor: 'drawing',
        mode: 'inspect',
        resources: native ? [native.root] : [],
    });
    await playFrames(
        panel,
        html,
        {
            type: 'init',
            mode: 'inspect',
            title,
            locale: vscode.env.language,
            native: native && { engine: resource(native.engine), adapter: resource(native.adapter) },
            labels: Object.fromEntries(drawingLabelKeys.map((key) => [key, t(key)])),
            ...(debugProbe ? { debug: true } : {}),
        },
        signal,
        produce,
    );
}
