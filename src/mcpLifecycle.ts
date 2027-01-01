import * as vscode from 'vscode';

type Listener = typeof import('./mcp.mjs', { with: { 'resolution-mode': 'import' } }).listen;

export function registerMcp(context: vscode.ExtensionContext, output: vscode.OutputChannel) {
    const key = 'cadcam.mcp';
    let running: Awaited<ReturnType<Listener>> | undefined;
    const changed = new vscode.EventEmitter<void>();
    const provider: vscode.McpServerDefinitionProvider<vscode.McpHttpServerDefinition> = {
        onDidChangeMcpServerDefinitions: changed.event,
        provideMcpServerDefinitions() {
            return running && vscode.workspace.isTrusted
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
        if (!vscode.workspace.workspaceFolders?.length || vscode.env.remoteName) return;
        const port = context.workspaceState.get<number>('cadcam.mcp.port', 42729);
        const bundle = './mcp.bundle.js';
        const { listen } = (await import(bundle)) as { listen: Listener };
        const log = (message: string) => output.appendLine('[MCP] ' + message);
        try {
            running = await listen(context.extension, port, log);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error;
            log('Port ' + port + ' unavailable (' + code + '), selecting a free loopback port.');
            running = await listen(context.extension, 0, log);
        }
        log('Listening on ' + running.url);
        changed.fire();
        if (running.port !== port) await context.workspaceState.update('cadcam.mcp.port', running.port);
    }

    let pending: Promise<void> | undefined;
    function activate() {
        pending ??= start().catch((error) => output.appendLine('[MCP] ' + String(error)));
    }
    if (vscode.workspace.isTrusted) activate();
    else context.subscriptions.push(vscode.workspace.onDidGrantWorkspaceTrust(activate));
    return async () => {
        await pending;
        const current = running;
        running = undefined;
        await current?.close();
    };
}
