import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../localization';
import { message, record, RunResult } from '../model';
import { readDrawingSource } from './drawingSource';
import { createRecipeWebview } from './webview';

export interface InspectDrawingOptions {
    mode: 'inspect';
    source: string;
}

export interface EditDrawingOptions {
    mode: 'create' | 'edit';
    source?: string;
    apply(dxf: string): Promise<RunResult>;
}

async function nativeDrawingResources(extension: vscode.Uri) {
    try {
        const preview = vscode.Uri.joinPath(extension, 'out', 'preview');
        const revision = (await readFile(vscode.Uri.joinPath(preview, 'webview-revision').fsPath, 'utf8')).trim();
        if (!/^[\da-f]{16}$/.test(revision)) return undefined;
        const root = vscode.Uri.joinPath(preview, 'webview', revision);
        const engine = vscode.Uri.joinPath(root, 'cad', 'cad.js');
        await stat(engine.fsPath);
        const adapter = vscode.Uri.joinPath(extension, 'resources', 'recipe-editor', 'recipe-drawing.mjs');
        return { root, engine, adapter };
    } catch {
        return undefined;
    }
}

export async function openDrawingEditor(extension: vscode.Uri, options: InspectDrawingOptions | EditDrawingOptions) {
    let activeSource = options.source;
    const workspace = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();
    const directory = () => (activeSource ? path.dirname(activeSource) : workspace);
    const read = async (source: string) => ({
        source: path.basename(source),
        ...(path.extname(source).toLowerCase() === '.json'
            ? { document: JSON.parse(await readFile(source, 'utf8')) as unknown }
            : { drawing: await readDrawingSource(extension.fsPath, source) }),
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
        folder: 'drawing-editor',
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
                        native: native && { engine: resource(native.engine), adapter: resource(native.adapter) },
                        labels: {
                            apply: t('Apply'),
                            cancel: t('Cancel'),
                            close: t('Close'),
                            report: t('Save JSON…'),
                            properties: t('Drawing properties'),
                            entities: t('entities'),
                            layers: t('Layers'),
                            contours: t('Contours'),
                            retained: t('Native entities kept in the drawing'),
                            saved: t('Saved JSON to {0}', '{path}'),
                        },
                    });
                    if (options.source) {
                        busy = true;
                        try {
                            post({ type: 'loaded', ...(await read(options.source)) });
                        } finally {
                            busy = false;
                            post({ type: 'open-finished' });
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
                    if (request.type === 'open') post({ type: 'open-finished' });
                    if (request.type === 'apply') post({ type: 'apply-finished' });
                    return;
                }
                busy = true;
                try {
                    if (request.type === 'open' && options.mode !== 'inspect') {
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
                        const result = await options.apply(request.dxf);
                        if (result.status === 'ok') {
                            applied = result;
                            if (!disposed) panel.dispose();
                        } else {
                            post({ type: 'apply-finished', error: result.error });
                        }
                    }
                } finally {
                    busy = false;
                    if (request.type === 'open') post({ type: 'open-finished' });
                }
            } catch (error) {
                post({ type: 'apply-finished', error: message(error) });
            }
        });
        panel.onDidDispose(() => {
            disposed = true;
            subscription.dispose();
            resolve(applied);
        });
        panel.webview.html = html;
        if (options.mode === 'inspect') resolve(undefined);
    });
}
