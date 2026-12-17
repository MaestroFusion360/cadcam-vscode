import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../localization';
import { message, record, RunResult } from '../model';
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
}

async function nativeDrawingResources(extension: vscode.Uri) {
    try {
        const preview = vscode.Uri.joinPath(extension, 'out', 'preview');
        const revision = (await readFile(vscode.Uri.joinPath(preview, 'webview-revision').fsPath, 'utf8')).trim();
        if (!/^[\da-f]{16}$/.test(revision)) return undefined;
        const root = vscode.Uri.joinPath(preview, 'webview', revision);
        const engine = vscode.Uri.joinPath(root, 'cad', 'cad.js');
        await stat(engine.fsPath);
        const adapter = vscode.Uri.joinPath(
            extension,
            'resources',
            'recipe-editor',
            'drawing-editor',
            'native',
            'recipe-drawing.mjs',
        );
        return { root, engine, adapter };
    } catch {
        return undefined;
    }
}

export async function openDrawingEditor(extension: vscode.Uri, options: InspectDrawingOptions | EditDrawingOptions) {
    const controller = new AbortController();
    let activeSource = options.source;
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    const directory = () => (activeSource ? path.dirname(activeSource) : workspace);
    const read = async (source: string) => ({
        source: path.basename(source),
        ...(path.extname(source).toLowerCase() === '.json'
            ? {
                  document: JSON.parse(
                      await readFile(source, { encoding: 'utf8', signal: controller.signal }),
                  ) as unknown,
              }
            : { drawing: await readDrawingSource(extension.fsPath, source, controller.signal) }),
    });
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
        resources: native ? [native.root] : [],
    });

    return new Promise<RunResult | undefined>((resolve) => {
        let disposed = false;
        let busy = false;
        let applied: RunResult | undefined;
        let sent = false;
        const subscription = panel.webview.onDidReceiveMessage(async (request: unknown) => {
            if (!record(request) || disposed) return;
            try {
                if (request.type === 'ready' && !sent) {
                    sent = true;
                    post({
                        type: 'init',
                        mode: options.mode,
                        title,
                        locale: vscode.env.language,
                        native: native && { engine: resource(native.engine), adapter: resource(native.adapter) },
                        labels: Object.fromEntries(drawingLabelKeys.map((key) => [key, t(key)])),
                    });
                    if (options.source) {
                        busy = true;
                        let error: string | undefined;
                        try {
                            post({ type: 'loaded', ...(await read(options.source)) });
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
                if (request.type === 'cancel') {
                    panel.dispose();
                    return;
                }
                if (busy) {
                    if (request.type === 'open' || request.type === 'new') post({ type: 'open-finished' });
                    if (request.type === 'save') post({ type: 'save-finished' });
                    if (request.type === 'apply') post({ type: 'apply-finished' });
                    return;
                }
                busy = true;
                let error: string | undefined;
                try {
                    if ((request.type === 'open' || request.type === 'new') && options.mode !== 'inspect') {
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
                        if (request.type === 'new') {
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
                        post({ type: 'loaded', ...(await read(source)) });
                        activeSource = source;
                    } else if (request.type === 'save' && record(request.document)) {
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
                        if (request.type === 'apply') post({ type: 'apply-finished', error });
                    }
                }
            } catch (error) {
                post({ type: 'open-finished', error: message(error) });
            }
        });
        panel.onDidDispose(() => {
            disposed = true;
            controller.abort();
            subscription.dispose();
            resolve(applied);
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
        },
        signal,
        produce,
    );
}
