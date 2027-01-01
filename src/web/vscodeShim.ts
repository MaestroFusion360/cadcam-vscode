import { Module, createRequire } from 'node:module';
import { root, out, language, translate } from './configuration';
import { insideRoot, webviewUri } from './security';
import { type Panel, type Session } from './sessions';
import * as path from 'node:path';
export class Uri {
    readonly fsPath: string;
    readonly scheme: string;
    constructor(fsPath: string, scheme = 'file') {
        this.fsPath = path.resolve(fsPath);
        this.scheme = scheme;
    }
    static file(fsPath: string) {
        return new Uri(fsPath);
    }
    static joinPath(base: Uri, ...parts: string[]) {
        return new Uri(path.join(base.fsPath, ...parts));
    }
    static parse(value: string) {
        return new Uri(value.startsWith('file://') ? value.slice(7) : value);
    }
    with() {
        return this;
    }
    toString() {
        return 'file:///' + this.fsPath.replaceAll('\\', '/');
    }
}

export const panels = new Set<Panel>();
export const shim = {
    Uri,
    env: { language, uriScheme: 'vscode', appName: 'CAD/CAM Dev Web' },
    ViewColumn: { Active: -1, One: 1, Two: 2 },
    l10n: { t: translate },
    commands: {
        registerCommand(name: string, callback: (...args: unknown[]) => unknown) {
            shim.__commands.set(name, callback);
            return { dispose() {} };
        },
        async executeCommand(name: string, ...commandArgs: unknown[]) {
            const callback = shim.__commands.get(name);
            if (callback) return callback(...commandArgs);
            return undefined;
        },
    },
    window: {
        createWebviewPanel(viewType: string, title: string) {
            let html = '';
            const disposeHandlers: (() => void)[] = [];
            const panel = {
                viewType,
                title,
                session: shim.__pendingSession,
                webview: {
                    cspSource: "'self'",
                    options: {},
                    get html() {
                        return html;
                    },
                    set html(value: string) {
                        html = String(value);
                    },
                    asWebviewUri: webviewUri,
                    postMessage(value: unknown) {
                        panel.session?.send(value);
                        return Promise.resolve(true);
                    },
                    onDidReceiveMessage(callback: Session['onMessage']) {
                        if (panel.session) panel.session.onMessage = callback;
                        return { dispose() {} };
                    },
                },
                onDidDispose(callback: () => void) {
                    disposeHandlers.push(callback);
                    return { dispose() {} };
                },
                reveal() {},
                dispose() {
                    for (const callback of disposeHandlers) callback();
                    panels.delete(panel);
                },
            };
            panels.add(panel);
            if (shim.__pendingSession) shim.__pendingSession.panel = panel;
            return panel;
        },
        showErrorMessage(message: string) {
            console.error('[dev:web] ' + message);
            return Promise.resolve(undefined);
        },
        showWarningMessage() {
            return Promise.resolve(undefined);
        },
        showInformationMessage() {
            return Promise.resolve(undefined);
        },
    },
    workspace: {
        isTrusted: true,
        workspaceFolders: [{ uri: Uri.file(root), name: 'cadcam-vscode', index: 0 }],
        getWorkspaceFolder(uri: Uri) {
            return uri && insideRoot(uri.fsPath) ? { uri: Uri.file(root), name: 'cadcam-vscode', index: 0 } : undefined;
        },
        getConfiguration() {
            return { get: (_key: string, fallback: unknown) => fallback, update: () => Promise.resolve() };
        },
        textDocuments: [],
    },
    __commands: new Map<string, (...args: unknown[]) => unknown>(),
    __pendingSession: undefined as Session | undefined,
};
// Limit the Node loader hook to this dedicated browser host process.
const load = createRequire(__filename);
const loader = Module as typeof Module & { _load: (request: string, parent: NodeModule, isMain: boolean) => unknown };
const originalLoad = loader._load;
loader._load = function (request, parent, isMain) {
    if (request === 'vscode') return shim;
    return originalLoad.call(this, request, parent, isMain);
};

export function loadOut(relative: string) {
    const file = path.join(out, relative);
    delete require.cache[require.resolve(file)];
    return load(file);
}
// Keep a single registry of live sessions and the same configured launchers across reloads.
export function refreshOut() {
    for (const key of Object.keys(require.cache))
        if (key.startsWith(out + path.sep) && !key.startsWith(__dirname + path.sep)) delete require.cache[key];
    loadOut('core/localization.js').setTranslator(translate);
}
refreshOut();
