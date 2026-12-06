import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from './localization';
import { message, record } from './model';

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return record(value) ? value : undefined;
}

export async function openRecipeEditor(
    extension: vscode.Uri,
    options: { source?: string } = {},
): Promise<Record<string, unknown> | null> {
    const root = vscode.Uri.joinPath(extension, 'resources', 'recipe-editor');
    const panel = vscode.window.createWebviewPanel(
        'cadcam.recipeEditor',
        options.source ? t('Edit Drawing Geometry') : t('Create Drawing'),
        vscode.ViewColumn.Active,
        {
            enableScripts: true,
            localResourceRoots: [root],
        },
    );
    const webview = panel.webview;
    const style = webview.asWebviewUri(vscode.Uri.joinPath(root, 'style.css')).toString();
    const script = webview.asWebviewUri(vscode.Uri.joinPath(root, 'app.js')).toString();
    const source = await readFile(vscode.Uri.joinPath(root, 'index.html').fsPath, 'utf8');
    let baseSent = false;
    return new Promise((resolve) => {
        let settled = false;
        const finish = (value: Record<string, unknown> | null) => {
            if (settled) return;
            settled = true;
            subscription.dispose();
            panel.dispose();
            resolve(value);
        };
        const subscription = webview.onDidReceiveMessage(async (request: unknown) => {
            const payload = asRecord(request);
            if (!payload) return;
            if (payload.type === 'ready') {
                if (baseSent || !options.source) return;
                baseSent = true;
                try {
                    const text = await readFile(options.source, 'utf8');
                    void webview.postMessage({ type: 'base', text, source: options.source });
                } catch (error) {
                    void vscode.window.showErrorMessage(message(error));
                }
                return;
            }
            if (payload.type === 'cancel') {
                finish(null);
                return;
            }
            const recipe = asRecord(payload.recipe);
            if (!recipe || recipe.version !== 1 || !Array.isArray(recipe.actions) || !recipe.actions.length) {
                void vscode.window.showErrorMessage(t('The drawing has no actions to save.'));
                return;
            }
            if (payload.type === 'apply') {
                const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
                if (folder) {
                    try {
                        await vscode.workspace.fs.writeFile(
                            vscode.Uri.joinPath(folder, 'drawing-recipe.json'),
                            new TextEncoder().encode(`${JSON.stringify(recipe, null, 2)}\n`),
                        );
                    } catch (error) {
                        void vscode.window.showWarningMessage(message(error));
                    }
                }
                finish(recipe);
                return;
            }
            if (payload.type === 'save') {
                const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
                const target = await vscode.window.showSaveDialog({
                    defaultUri: folder
                        ? vscode.Uri.joinPath(folder, 'drawing-recipe.json')
                        : vscode.Uri.file(path.join(process.cwd(), 'drawing-recipe.json')),
                    filters: { JSON: ['json'] },
                });
                if (!target) return;
                await vscode.workspace.fs.writeFile(
                    target,
                    new TextEncoder().encode(`${JSON.stringify(recipe, null, 2)}\n`),
                );
                void webview.postMessage({ type: 'saved', path: target.fsPath });
            }
        });
        panel.onDidDispose(() => finish(null));
        webview.html = source.replace('{{style}}', style).replace('{{script}}', script);
    });
}
