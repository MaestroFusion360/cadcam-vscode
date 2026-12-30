import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { activeUri, fileKind } from './activeFile';
import { operations } from '../workflow/adapters';
import { commandText } from '../commands/commandText';
import {
    commandApplication,
    commandIds,
    commandScope,
    miniCadCommandFormats,
    nativeCommandIds,
} from '../commands/commands';
import { t } from '../core/localization';
import { commandViewRequest, type CommandViewMessage } from './webviewMessages';

function escapeHtml(value: string) {
    const entities: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return value.replace(/[&<>"']/g, (character) => entities[character]);
}

function commandButton(id: string) {
    const { title, description } = commandText(id);
    const app = commandApplication(id);
    const scope = commandScope(id);
    const formats = miniCadCommandFormats(id);
    return `<button type="button" data-command="${escapeHtml(id)}"${app ? ` data-app="${app}"` : ''}${scope ? ` data-scope="${scope}"` : ''}${formats ? ` data-formats="${formats.join(' ')}"` : ''} title="${escapeHtml(`${description}${id.includes('.') ? ` (${id})` : ''}`)}">${escapeHtml(title)}</button>`;
}

function commandsHtml() {
    const cad: string[] = [];
    const cam: string[] = [commandButton('toolLibrary'), commandButton('cuttingData')];
    const gcode: string[] = [];
    for (const operation of operations) {
        const step = operation.steps[0];
        const items = step.app === 'egp' ? gcode : step.command[0] === 'cam' ? cam : cad;
        items.push(commandButton(operation.id));
    }
    // Use the existing editors and guided prompts for commands already exposed
    // as operations. A second native button would bypass that interface.
    const guidedNativeIds = new Set(
        operations.flatMap((operation) => operation.steps.map((step) => `${step.app}.${step.command.join('.')}`)),
    );
    for (const id of nativeCommandIds) {
        if (guidedNativeIds.has(id) || id === 'minicad.cam.library.list') continue;
        const items = id.startsWith('egp.') ? gcode : id.startsWith('minicad.cam.') ? cam : cad;
        items.push(commandButton(id));
    }
    const operationIds = new Set(operations.map(({ id }) => id));
    const other = commandIds.filter((id) => !operationIds.has(id)).map(commandButton);
    const section = (label: string, items: string[]) =>
        `<details><summary>${escapeHtml(label)}</summary>${items.join('\n')}</details>`;
    const nonce = randomBytes(16).toString('base64');
    const filter = escapeHtml(t('Filter commands'));
    return `<!DOCTYPE html>
<html lang="${escapeHtml(vscode.env.language)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">
    body { margin: 0; color: var(--vscode-sideBar-foreground, var(--vscode-foreground)); font-family: var(--vscode-font-family); }
    [hidden] { display: none; }
    header { position: sticky; top: 0; display: flex; flex-direction: column; gap: 4px; padding: 6px 8px; background: var(--vscode-sideBar-background); }
    label { display: flex; align-items: center; gap: 4px; cursor: pointer; }
    input[type=checkbox] { accent-color: var(--vscode-focusBorder); }
    input[type=search] { box-sizing: border-box; width: 100%; padding: 4px 6px; font: inherit;
        color: var(--vscode-input-foreground); background: var(--vscode-input-background);
        border: 1px solid var(--vscode-input-border, transparent); }
    input[type=search]::-webkit-search-cancel-button, input[type=search]::-webkit-search-decoration {
        -webkit-appearance: none; appearance: none; display: none; }
    .search-box { position: relative; display: flex; align-items: center; }
    .search-box input[type=search] { padding-right: 26px; }
    .search-clear { position: absolute; top: 50%; right: 2px; display: inline-flex; align-items: center; justify-content: center;
        width: 22px; min-width: 22px; height: 22px; min-height: 22px; padding: 0; border: 0; border-radius: 2px;
        background: transparent; color: var(--vscode-icon-foreground, var(--vscode-foreground)); font-size: 16px;
        line-height: 1; transform: translateY(-50%); }
    .search-clear:hover { background: var(--vscode-toolbar-hoverBackground); }
    input::placeholder { color: var(--vscode-input-placeholderForeground); }
    input:focus-visible, button:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
    summary, button { cursor: pointer; padding: 4px 8px; }
    button { display: block; box-sizing: border-box; width: 100%; background: transparent; color: inherit;
        border: 0; text-align: start; overflow-wrap: anywhere; font: inherit; }
    details button { padding-inline-start: 24px; }
    summary:hover, button:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-list-hoverForeground, inherit); }
    p { margin: 8px; }
</style>
</head>
<body>
<header>
<span class="search-box"><input id="filter" type="search" placeholder="${filter}" aria-label="${filter}"><button type="button" id="filter-clear" class="search-clear" aria-label="${escapeHtml(t('Clear search'))}" title="${escapeHtml(t('Clear search'))}" hidden>×</button></span>
<label hidden><input id="scope" type="checkbox" checked>${escapeHtml(t('Filter by active file'))} <span></span></label>
</header>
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
    const clearFilter = document.querySelector('#filter-clear');
    const commands = document.querySelector('#commands');
    const buttons = [...commands.querySelectorAll('button')];
    const groups = [...commands.querySelectorAll('details')];
    const scope = document.querySelector('#scope');
    const state = vscode.getState() ?? {};
    filter.value = state.query ?? '';
    clearFilter.hidden = !filter.value;
    scope.checked = state.scoped ?? true;
    const expanded = new Set(state.expanded ?? []);
    let searching = false;
    let activeKind = '';
    let activeExtension = '';
    function matchesKind(button) {
        if (!scope.checked || !activeKind) return true;
        const app = button.dataset.app;
        if (activeKind === 'minicad' && button.dataset.formats) {
            return button.dataset.formats.split(' ').includes(activeExtension);
        }
        return !app || app === activeKind || button.dataset.scope === 'folder';
    }
    function applyFilter() {
        const query = filter.value.trim().toLocaleLowerCase();
        for (const button of buttons) {
            const text = [button.textContent, button.title, button.dataset.command].join(' ').toLocaleLowerCase();
            button.hidden = !matchesKind(button) || !text.includes(query);
        }
        for (const [index, group] of groups.entries()) {
            group.hidden = !group.querySelector('button:not([hidden])');
            group.open = query ? !group.hidden : expanded.has(index);
        }
        searching = Boolean(query);
        document.querySelector('#empty').hidden = buttons.some(button => !button.hidden);
    }
    window.addEventListener('message', event => {
        if (event.data?.type !== 'activeKind') return;
        activeKind = event.data.kind || '';
        activeExtension = event.data.extension || '';
        scope.parentElement.hidden = !activeKind;
        scope.nextElementSibling.textContent = activeExtension ? '(.' + activeExtension + ')' : '';
        applyFilter();
    });
    function save() {
        vscode.setState({ query: filter.value, scoped: scope.checked, expanded: [...expanded] });
    }
    groups.forEach((group, index) => group.addEventListener('toggle', () => {
        if (searching) return;
        if (group.open) expanded.add(index);
        else expanded.delete(index);
        save();
    }));
    function update() {
        clearFilter.hidden = !filter.value;
        save();
        applyFilter();
    }
    clearFilter.addEventListener('click', () => {
        filter.value = '';
        filter.focus();
        update();
    });
    filter.addEventListener('input', update);
    scope.addEventListener('change', update);
    commands.addEventListener('click', event => {
        const button = event.target.closest('button[data-command]');
        if (button) vscode.postMessage({ command: button.dataset.command });
    });
    applyFilter();
    vscode.postMessage({ ready: true });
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
                const refreshKind = async () => {
                    const uri = activeUri();
                    const kind = uri ? fileKind(uri) : undefined;
                    const extension = uri && path.extname(uri.fsPath).slice(1).toLowerCase();
                    const message: CommandViewMessage = { type: 'activeKind', kind, extension };
                    await view.webview.postMessage(message).then(undefined, () => undefined);
                };
                const tabListener = vscode.window.tabGroups.onDidChangeTabs(() => void refreshKind());
                const groupListener = vscode.window.tabGroups.onDidChangeTabGroups(() => void refreshKind());
                const editorListener = vscode.window.onDidChangeActiveTextEditor(() => void refreshKind());
                const listener = view.webview.onDidReceiveMessage(async (input: unknown) => {
                    if (!commandViewRequest(input)) return;
                    if ('ready' in input) {
                        await refreshKind();
                        return;
                    }
                    if (
                        input.command === 'toolLibrary' ||
                        input.command === 'cuttingData' ||
                        commandIds.includes(input.command) ||
                        nativeCommandIds.includes(input.command)
                    ) {
                        await vscode.commands.executeCommand(`cadcam.${input.command}`);
                    }
                });
                view.onDidDispose(() => {
                    listener.dispose();
                    tabListener.dispose();
                    groupListener.dispose();
                    editorListener.dispose();
                });
            },
        }),
    );
}
