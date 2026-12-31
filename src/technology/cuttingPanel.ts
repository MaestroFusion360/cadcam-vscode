import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import type { Response } from '../../types/protocol/cutting';
import { resolvePreviewAssets } from '../preview/editor/previewAssets';
import { t } from '../core/localization';
import { cuttingLabelKeys } from '../cuttingData/labels';
import type { CuttingDataStore } from './cuttingDatabase';

export function registerCuttingPanel(
    context: vscode.ExtensionContext,
    getStore: () => CuttingDataStore,
    trust: () => void,
) {
    const panels = new Map<string, vscode.WebviewPanel>();
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.cuttingData', async () => {
            const store = getStore();
            const assets = await resolvePreviewAssets(context.extensionUri.fsPath);
            if (!assets) throw Error('Missing compiled preview assets.');
            const existing = panels.get(store.file);
            if (existing) return existing.reveal();
            const root = vscode.Uri.joinPath(vscode.Uri.file(assets), 'cutting');
            const ru = vscode.env.language.startsWith('ru');
            const panel = vscode.window.createWebviewPanel(
                'cadcam.cuttingData',
                t('Materials and cutting data'),
                vscode.ViewColumn.Active,
                { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [root] },
            );
            panels.set(store.file, panel);
            const web = panel.webview;
            const nonce = randomBytes(16).toString('hex');
            const uri = (file: string) => web.asWebviewUri(vscode.Uri.joinPath(root, file));
            const post = (response: Response) => web.postMessage(response);
            const listener = web.onDidReceiveMessage((input: unknown) => {
                try {
                    trust();
                    if (input !== 'load') store.change(input);
                    void post(store.state());
                } catch (error) {
                    void post({ error: error instanceof Error ? error.message : String(error) });
                }
            });
            panel.onDidDispose(() => {
                listener.dispose();
                panels.delete(store.file);
            });
            const translations = JSON.stringify(
                Object.fromEntries(cuttingLabelKeys.map((key) => [key, t(key)])),
            ).replaceAll('<', '\\u003c');
            web.html = `<!doctype html><html lang="${ru ? 'ru' : 'en'}" data-ui-profile="library"><head><meta charset="utf-8">
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; style-src ${web.cspSource}">
 <link rel="stylesheet" href="${uri('styles.css')}"></head><body>
 <nav class="detail-tabs"></nav>
 <main><section><div id="filter"><span></span></div><div id="list"></div></section>
 <div class="splitter" id="splitter" role="separator" aria-orientation="vertical" aria-label="${t('Resize detail pane')}" tabindex="0"></div>
 <form class="detail-pane"><article class="detail-body"></article><output role="alert"></output><footer class="detail-footer"></footer></form></main>
 <script nonce="${nonce}" type="application/json" id="translations">${translations}</script>
 <script type="module" nonce="${nonce}" src="${uri('editor.js')}"></script></body></html>`;
        }),
    );
}
