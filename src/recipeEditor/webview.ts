import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';

export async function createRecipeWebview(
    extension: vscode.Uri,
    title: string,
    options: { folder?: string; resources?: vscode.Uri[] } = {},
) {
    const root = vscode.Uri.joinPath(extension, 'resources', 'recipe-editor');
    const directory = options.folder ? vscode.Uri.joinPath(root, options.folder) : root;
    const template = await readFile(vscode.Uri.joinPath(directory, 'index.html').fsPath, 'utf8');
    const panel = vscode.window.createWebviewPanel('cadcam.recipeEditor', title, vscode.ViewColumn.Active, {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [root, ...(options.resources ?? [])],
    });
    const version = Date.now().toString(36);
    const resource = (uri: vscode.Uri) => `${panel.webview.asWebviewUri(uri)}?v=${version}`;
    const asset = (filename: string) => resource(vscode.Uri.joinPath(directory, filename));
    const shell = resource(vscode.Uri.joinPath(root, 'shell.css'));
    const html = template
        .replaceAll('{{cspSource}}', panel.webview.cspSource)
        .replaceAll('{{shell}}', shell)
        .replaceAll('{{style}}', asset('style.css'))
        .replaceAll('{{script}}', asset('app.js'))
        .replace('href="../shell.css"', `href="${shell}"`)
        .replace('href="style.css"', `href="${asset('style.css')}"`)
        .replace('src="editor-vscode.js"', `src="${asset('editor-vscode.js')}"`);
    const post = (value: unknown) => void Promise.resolve(panel.webview.postMessage(value)).catch(() => undefined);
    return { panel, html, resource, post };
}
