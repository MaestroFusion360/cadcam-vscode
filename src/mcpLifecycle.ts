import * as vscode from 'vscode';
import { t } from './core/localization';

type Listener = typeof import('./mcp.mjs', { with: { 'resolution-mode': 'import' } }).listen;

export function registerMcp(context: vscode.ExtensionContext, output: vscode.OutputChannel) {
    const key = 'cadcam.mcp';
    let running: Awaited<ReturnType<Listener>> | undefined;
    let disposed = false;
    let queue: Promise<void> = Promise.resolve();
    const changed = new vscode.EventEmitter<void>();
    const log = (message: string) => output.appendLine('[MCP] ' + message);
    const enabled = () => vscode.workspace.getConfiguration('cadcam').get<boolean>('mcp.enabled', true);
    const projectLabel = () => {
        const folders = (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath);
        if (!folders.length) return t('No workspace folder');
        return (vscode.workspace.name ? vscode.workspace.name + ' — ' : '') + folders.join('; ');
    };
    const shouldRun = () =>
        enabled() &&
        vscode.workspace.isTrusted &&
        Boolean(vscode.workspace.workspaceFolders?.length) &&
        !vscode.env.remoteName;
    const provider: vscode.McpServerDefinitionProvider<vscode.McpHttpServerDefinition> = {
        onDidChangeMcpServerDefinitions: changed.event,
        provideMcpServerDefinitions() {
            return running && shouldRun()
                ? [
                      new vscode.McpHttpServerDefinition(
                          'CAD/CAM',
                          vscode.Uri.parse(running.url),
                          {},
                          context.extension.packageJSON.version,
                      ),
                  ]
                : [];
        },
    };
    context.subscriptions.push(changed, vscode.lm.registerMcpServerDefinitionProvider(key, provider));

    async function start() {
        if (!shouldRun() || running || disposed) return;
        const port = context.workspaceState.get<number>('cadcam.mcp.port', 42729);
        const bundle = './mcp.bundle.js';
        const { listen } = (await import(bundle)) as { listen: Listener };
        let server: Awaited<ReturnType<Listener>>;
        try {
            server = await listen(context.extension, port, log);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error;
            log('Port ' + port + ' unavailable (' + code + '), selecting a free loopback port.');
            server = await listen(context.extension, 0, log);
        }
        if (!shouldRun() || running || disposed) {
            await server.close();
            return;
        }
        running = server;
        log('Listening on ' + running.url + ' · project: ' + projectLabel());
        changed.fire();
        if (running.port !== port) await context.workspaceState.update('cadcam.mcp.port', running.port);
    }

    async function stop() {
        const current = running;
        running = undefined;
        if (!current) return;
        log('Stopped.');
        changed.fire();
        await current.close();
    }

    function enqueue(task: () => Promise<void>) {
        queue = queue.then(task, task).catch((error) => log(String(error)));
        return queue;
    }

    function sync() {
        return enqueue(async () => {
            if (shouldRun()) await start();
            else await stop();
        });
    }

    context.subscriptions.push(
        vscode.workspace.onDidGrantWorkspaceTrust(() => void sync()),
        vscode.workspace.onDidChangeWorkspaceFolders(() => void sync()),
        vscode.workspace.onDidChangeConfiguration((event) => {
            if (!event.affectsConfiguration('cadcam.mcp.enabled')) return;
            log('Setting cadcam.mcp.enabled is ' + (enabled() ? 'true' : 'false') + '.');
            void sync();
        }),
        vscode.commands.registerCommand('cadcam.showMcpServer', async () => {
            let status: string;
            const url = running && shouldRun() ? running.url : undefined;
            if (!enabled()) status = t('disabled by cadcam.mcp.enabled');
            else if (vscode.env.remoteName) status = t('unavailable in a remote window');
            else if (!vscode.workspace.workspaceFolders?.length)
                status = t('unavailable without an open workspace folder');
            else if (!vscode.workspace.isTrusted) status = t('unavailable in an untrusted workspace');
            else if (!url) status = t('not running yet');
            else status = url;
            const message = t('MCP server: {0} · project: {1}', status, projectLabel());
            const copy = t('Copy URL');
            const choice = await vscode.window.showInformationMessage(message, ...(url ? [copy] : []));
            output.appendLine('[MCP] ' + message.replace(/\n/g, ' | '));
            if (choice === copy && url) {
                await vscode.env.clipboard.writeText(url);
                log('Copied ' + url);
            }
        }),
    );

    if (vscode.workspace.isTrusted) void sync();
    return async () => {
        disposed = true;
        await enqueue(stop);
    };
}
