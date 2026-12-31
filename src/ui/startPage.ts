import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { activeUri } from './activeFile';
import { configureApplications, settingsForCommand } from '../config/configuration';
import { t } from '../core/localization';
import { message } from '../core/model';
import { previewViewType } from '../preview/editor/previewFormats';
import { availableLauncher, resolvePreviewLaunch } from '../preview/editor/previewLaunch';

const samples = ['plate.dxf', 'fusion_sample.step', 'fusion_sample.cnc', 'plate.pdf'];
const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');

async function diagnostics(uri: vscode.Uri | undefined, probe: boolean) {
    const settings = await settingsForCommand(uri, true);
    return Promise.all(
        (['minicad', 'egp'] as const).map(async (app) => {
            const cli = await availableLauncher(settings.launchers[app], settings.workingDirectory);
            const gui = await resolvePreviewLaunch(app, '', 'fanuc_mill', settings);
            let status = cli ? t('Found') : t('Not found');
            if (probe && cli) {
                try {
                    await promisify(execFile)(cli.path, [...(cli.args ?? []), '--help'], {
                        cwd: cli.cwd ?? settings.workingDirectory,
                        windowsHide: true,
                        timeout: 15000,
                        maxBuffer: 1024 * 1024,
                    });
                    status = t('Responded to --help');
                } catch (e) {
                    status =
                        t('Check failed') +
                        ' (' +
                        ((e as NodeJS.ErrnoException).code ?? t('Timeout or launch error')) +
                        ')';
                }
            }
            return {
                name: app === 'egp' ? 'EGP' : 'MiniCAD',
                cli: cli?.path ?? settings.launchers[app].path,
                status,
                desktop: typeof gui === 'string' ? gui : gui.viaCli ? t('Launch via CLI') : gui.launcher.path,
            };
        }),
    );
}

export function registerStartPage(context: vscode.ExtensionContext) {
    let current: vscode.WebviewPanel | undefined;
    const assets = vscode.Uri.joinPath(context.extensionUri, 'resources', 'assets');
    context.subscriptions.push(
        vscode.commands.registerCommand('cadcam.start', async () => {
            if (current) {
                current.reveal();
                return { status: 'ok' };
            }
            const active = activeUri();
            const folder =
                (active && vscode.workspace.getWorkspaceFolder(active)) ?? vscode.workspace.workspaceFolders?.[0];
            const panel = vscode.window.createWebviewPanel(
                'cadcam.start',
                t('Getting Started'),
                vscode.ViewColumn.Active,
                { enableScripts: true, localResourceRoots: [assets] },
            );
            current = panel;
            const web = panel.webview;
            let busy = false;
            async function render(probe = false) {
                if (busy) return;
                busy = true;
                let rows = '';
                try {
                    const results = await diagnostics(folder?.uri, probe && vscode.workspace.isTrusted);
                    rows = results
                        .map(
                            (r) =>
                                `<section><h3>${r.name}</h3><b>CLI · ${escape(r.status)}</b><code>${escape(r.cli)}</code><b>GUI</b><code>${escape(r.desktop)}</code></section>`,
                        )
                        .join('');
                } catch (e) {
                    rows = '<p role="alert">' + escape(message(e)) + '</p>';
                } finally {
                    busy = false;
                }
                if (current !== panel) return;
                const nonce = randomBytes(16).toString('hex');
                const titles = [t('Drawing and layers'), t('3D model'), t('CAM toolpaths'), t('PDF to TXT and DXF')];
                const cards = samples
                    .map((file, i) => {
                        const img = web.asWebviewUri(vscode.Uri.joinPath(assets, file.split('.')[1] + '.png'));
                        return `<button class="card" data-id="${i}"><img alt="" src="${img}"><strong>${titles[i]}</strong><code>${file}</code></button>`;
                    })
                    .join('');
                web.html = `<!DOCTYPE html><html lang="${escape(vscode.env.language)}"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${web.cspSource}; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'"><style nonce="${nonce}">
body{max-width:1000px;margin:auto;padding:3vw;background:var(--vscode-editor-background);color:var(--vscode-foreground);font:var(--vscode-font-size) var(--vscode-font-family)}
h1,h2{font-weight:500;margin:1.3em 0 .4em}h3{margin:0 0 12px}p,code{color:var(--vscode-descriptionForeground)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,224px),1fr));gap:12px;margin:16px 0}
button{font:inherit;cursor:pointer;background:var(--vscode-button-background);color:var(--vscode-button-foreground);border:1px solid var(--vscode-contrastBorder,transparent);border-radius:4px;padding:7px 12px}
button:hover{background:var(--vscode-button-hoverBackground)}button:focus-visible{outline:2px solid var(--vscode-focusBorder);outline-offset:2px}
.card,section{background:var(--vscode-sideBar-background);border:1px solid var(--vscode-panel-border);color:inherit;text-align:left;overflow:hidden;padding:14px;border-radius:6px}
.card{padding:0 0 10px}.card:hover{background:var(--vscode-list-hoverBackground);border-color:var(--vscode-focusBorder)}
img{display:block;width:100%;margin-bottom:12px}.card strong,.card code{margin-inline:12px}code{display:block;overflow-wrap:anywhere;margin:5px 0 10px}
footer{display:flex;gap:8px;flex-wrap:wrap}
</style></head><body><h1>CAD/CAM Tools</h1><p>${t('Open an offline example. No external application is required.')}</p><div class="grid">${cards}</div>
<h2>${t('Application diagnostics')}</h2><p>${escape(folder?.uri.fsPath ?? t('No workspace folder'))}</p><div class="grid">${rows}</div>
<footer><button data-id="configure" ${vscode.workspace.isTrusted ? '' : 'disabled'}>${t('Configure MiniCAD and EGP')}</button><button data-id="refresh">${t('Refresh paths')}</button>
${vscode.workspace.isTrusted ? '<button data-id="probe">' + t('Test both CLIs with --help') + '</button>' : t('CLI checks require a trusted workspace.')}</footer><p role="status"></p>
<script nonce="${nonce}">const api=acquireVsCodeApi();document.querySelectorAll('button').forEach(b=>b.onclick=()=>{if(b.dataset.id==='probe'){b.disabled=true;document.querySelector('[role=status]').textContent='…'}api.postMessage(b.dataset.id)})</script></body></html>`;
            }
            const listener = web.onDidReceiveMessage(async (id: unknown) => {
                if (typeof id !== 'string') return;
                try {
                    if (id === 'configure' && vscode.workspace.isTrusted)
                        await configureApplications(folder?.uri, undefined);
                    if (['configure', 'refresh', 'probe'].includes(id)) await render(id === 'probe');
                    else if (samples.some((_, i) => String(i) === id))
                        await vscode.commands.executeCommand(
                            'vscode.openWith',
                            vscode.Uri.joinPath(context.extensionUri, 'examples', samples[Number(id)]),
                            previewViewType(samples[Number(id)]),
                        );
                } catch (e) {
                    void vscode.window.showErrorMessage(message(e));
                }
            });
            panel.onDidDispose(() => {
                listener.dispose();
                current = undefined;
            });
            await render();
            return { status: 'ok' };
        }),
        { dispose: () => current?.dispose() },
    );
}
