import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { operations } from './adapters';
import { commandText } from './commandText';
import { commandIds } from './commands';
import { t } from './localization';
import { record } from './model';

function escapeHtml(value: string) {
    const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return value.replace(/[&<>"']/g, (character) => entities[character]);
}

function commandButton(id: string) {
    const { title, description } = commandText(id);
    return `<button type="button" data-command="${escapeHtml(id)}" title="${escapeHtml(description)}">${escapeHtml(title)}</button>`;
}

function commandsHtml() {
    const cad: string[] = [];
    const cam: string[] = [];
    const gcode: string[] = [];
    for (const operation of operations) {
        const step = operation.steps[0];
        const items = step.app === 'egp' ? gcode : step.command[0] === 'cam' ? cam : cad;
        items.push(commandButton(operation.id));
    }
    const operationIds = new Set(operations.map(({ id }) => id));
    const other = commandIds.filter((id) => !operationIds.has(id)).map(commandButton);
    const section = (label: string, items: string[]) =>
        `<details><summary>${escapeHtml(label)}</summary>${items.join('\n')}</details>`;
    const nonce = randomBytes(16).toString('base64');
    const filter = escapeHtml(t('Filter commands'));
    const settings = escapeHtml(t('Open Settings'));
    return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
    body { margin: 0; color: var(--vscode-sideBar-foreground, var(--vscode-foreground)); font-family: var(--vscode-font-family); }
    [hidden] { display: none; }
    header { position: sticky; top: 0; display: flex; gap: 4px; align-items: center; padding: 6px 8px; background: var(--vscode-sideBar-background); }
    input { box-sizing: border-box; width: 100%; padding: 4px 6px; font: inherit;
        color: var(--vscode-input-foreground); background: var(--vscode-input-background);
        border: 1px solid var(--vscode-input-border, transparent); }
    input::placeholder { color: var(--vscode-input-placeholderForeground); }
    input:focus-visible, button:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
    summary, button { cursor: pointer; padding: 4px 8px; }
    button { display: block; box-sizing: border-box; width: 100%; background: transparent; color: inherit;
        border: 0; text-align: start; overflow-wrap: anywhere; font: inherit; }
    #settings { flex: 0 0 auto; width: 24px; padding: 2px 0; text-align: center; }
    details button { padding-inline-start: 24px; }
    summary:hover, button:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-list-hoverForeground, inherit); }
    p { margin: 8px; }
</style>
</head>
<body>
<header><input id="filter" type="search" placeholder="${filter}" aria-label="${filter}"><button id="settings" type="button" title="${settings}" aria-label="${settings}">⚙</button></header>
<main id="commands">
${section(t('CAD and 3D'), cad)}
${section('CAM', cam)}
${section(t('G-code'), gcode)}
${other.join('\n')}
</main>
<p id="empty" role="status" hidden>${escapeHtml(t('No matching commands'))}</p>
<script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const filter = document.querySelector('#filter');
    const commands = document.querySelector('#commands');
    const buttons = [...commands.querySelectorAll('button')];
    const groups = [...commands.querySelectorAll('details')];
    filter.value = vscode.getState()?.query ?? '';
    function applyFilter() {
        const query = filter.value.trim().toLocaleLowerCase();
        for (const button of buttons) {
            const text = [button.textContent, button.title, button.dataset.command].join(' ').toLocaleLowerCase();
            button.hidden = !text.includes(query);
        }
        for (const group of groups) {
            group.hidden = !group.querySelector('button:not([hidden])');
            if (query && !group.hidden) group.open = true;
        }
        document.querySelector('#empty').hidden = buttons.some(button => !button.hidden);
    }
    filter.addEventListener('input', () => {
        vscode.setState({ query: filter.value });
        applyFilter();
    });
    document.querySelector('#settings').addEventListener('click', () => vscode.postMessage({ settings: true }));
    commands.addEventListener('click', event => {
        const button = event.target.closest('button[data-command]');
        if (button) vscode.postMessage({ command: button.dataset.command });
    });
    applyFilter();
</script>
</body>
</html>`;
}

export function registerCommandsView(context: vscode.ExtensionContext) {
    context.subscriptions.push(
        vscode.window.registerWebviewViewProvider('cadcam-sidebar-commands', {
            resolveWebviewView(view) {
                view.title = t('Commands');
                view.webview.options = { enableScripts: true, localResourceRoots: [] };
                view.webview.html = commandsHtml();
                const listener = view.webview.onDidReceiveMessage(async (input: unknown) => {
                    if (!record(input)) {
                        return;
                    }
                    if (input.settings === true) {
                        await vscode.commands.executeCommand('cadcam.openSettings');
                    } else if (typeof input.command === 'string' && commandIds.includes(input.command)) {
                        await vscode.commands.executeCommand(`cadcam.${input.command}`);
                    }
                });
                view.onDidDispose(() => listener.dispose());
            },
        }),
    );
}
