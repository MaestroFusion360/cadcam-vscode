const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { createReadStream, existsSync, mkdirSync, readFileSync, statSync, watch } = require('node:fs');
const { copyFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const Module = require('node:module');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'out');
const version = require('../package.json').version;
const args = process.argv.slice(2);
const option = (name, fallback) => {
    const value = args.find((arg) => arg.startsWith(`--${name}=`));
    return value ? value.slice(name.length + 3) : fallback;
};
function detectLanguage() {
    const explicit = option('lang', process.env.CADCAM_DEV_LANG || '');
    if (explicit) return explicit;
    try {
        const nls = process.env.VSCODE_NLS_CONFIG && JSON.parse(process.env.VSCODE_NLS_CONFIG);
        if (nls?.locale) return String(nls.locale).split(/[-_]/)[0].toLowerCase();
    } catch {
        /* ignore malformed environment */
    }
    for (const file of [
        path.join(os.homedir(), '.vscode', 'argv.json'),
        path.join(os.homedir(), '.vscode-insiders', 'argv.json'),
    ]) {
        try {
            const match = /"locale"\s*:\s*"([^"]+)"/.exec(readFileSync(file, 'utf8'));
            if (match) return match[1].split(/[-_]/)[0].toLowerCase();
        } catch {
            /* file may not exist */
        }
    }
    return 'en';
}
const language = detectLanguage();
const preferPort = Number(option('port', process.env.PORT || 4173));
const initialView = option('view', '');
const open = !args.includes('--no-open');
let devBase = '';
let activeServer;

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.dxf': 'application/octet-stream',
    '.dwg': 'application/octet-stream',
    '.step': 'application/octet-stream',
    '.stp': 'application/octet-stream',
    '.stl': 'application/octet-stream',
    '.cnc': 'application/octet-stream',
    '.nc': 'text/plain; charset=utf-8',
    '.zip': 'application/zip',
};

const translations = (() => {
    if (!language.startsWith('ru')) return {};
    try {
        return JSON.parse(readFileSync(path.join(root, 'l10n', 'bundle.l10n.ru.json'), 'utf8'));
    } catch {
        return {};
    }
})();
function translate(message, ...values) {
    const text = Object.hasOwn(translations, message) ? translations[message] : message;
    return text.replace(/\{(\d+)\}/g, (original, index) => String(values[Number(index)] ?? original));
}

class Uri {
    constructor(fsPath, scheme = 'file') {
        this.fsPath = path.resolve(fsPath);
        this.scheme = scheme;
    }
    static file(fsPath) {
        return new Uri(fsPath);
    }
    static joinPath(base, ...parts) {
        return new Uri(path.join(base.fsPath, ...parts));
    }
    static parse(value) {
        return new Uri(value.startsWith('file://') ? value.slice(7) : value);
    }
    with() {
        return this;
    }
    toString() {
        return 'file:///' + this.fsPath.replaceAll('\\', '/');
    }
}

function webviewUri(uri) {
    const relative = path.relative(root, uri.fsPath);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return '/__dev/fs-outside';
    return (devBase || '') + '/__dev/fs/' + relative.split(path.sep).map(encodeURIComponent).join('/');
}

const panels = new Set();
const sessions = new Map();
const shim = {
    Uri,
    env: { language, uriScheme: 'vscode', appName: 'CAD/CAM Dev Web' },
    ViewColumn: { Active: -1, One: 1, Two: 2 },
    l10n: { t: translate },
    commands: {
        registerCommand(name, callback) {
            shim.__commands.set(name, callback);
            return { dispose() {} };
        },
        async executeCommand(name, ...commandArgs) {
            const callback = shim.__commands.get(name);
            if (callback) return callback(...commandArgs);
            return undefined;
        },
    },
    window: {
        createWebviewPanel(viewType, title) {
            let html = '';
            const disposeHandlers = [];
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
                    set html(value) {
                        html = String(value);
                    },
                    asWebviewUri: webviewUri,
                    postMessage(value) {
                        panel.session?.send(value);
                        return Promise.resolve(true);
                    },
                    onDidReceiveMessage(callback) {
                        if (panel.session) panel.session.onMessage = callback;
                        return { dispose() {} };
                    },
                },
                onDidDispose(callback) {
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
        showErrorMessage(message) {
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
        getWorkspaceFolder(uri) {
            return uri && !path.relative(root, uri.fsPath).startsWith('..')
                ? { uri: Uri.file(root), name: 'cadcam-vscode', index: 0 }
                : undefined;
        },
        getConfiguration() {
            return { get: (_key, fallback) => fallback, update: () => Promise.resolve() };
        },
        textDocuments: [],
    },
    __commands: new Map(),
    __pendingSession: undefined,
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === 'vscode') return shim;
    return originalLoad.call(this, request, parent, isMain);
};

function loadOut(relative) {
    const file = path.join(out, relative);
    delete require.cache[require.resolve(file)];
    return require(file);
}
function refreshOut() {
    for (const key of Object.keys(require.cache)) if (key.startsWith(out + path.sep)) delete require.cache[key];
    loadOut('core/localization.js').setTranslator(translate);
}
refreshOut();

const devDir = path.join(out, 'dev-web');
mkdirSync(devDir, { recursive: true });
const catalogSource = path.join(root, 'technology', 'catalog.sqlite3');
const catalogFile = path.join(devDir, 'catalog.sqlite3');
if (!existsSync(catalogFile) || statSync(catalogSource).mtimeMs > statSync(catalogFile).mtimeMs)
    copyFileSync(catalogSource, catalogFile);

function encode(value) {
    if (value instanceof ArrayBuffer) return { __devBytes: Buffer.from(value).toString('base64') };
    if (ArrayBuffer.isView(value))
        return { __devBytes: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64') };
    if (Array.isArray(value)) return value.map(encode);
    if (value && typeof value === 'object')
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]));
    return value;
}
function sendSse(session, payload) {
    const data = 'data: ' + JSON.stringify(encode(payload)) + '\n\n';
    if (session.sse) session.sse.write(data);
    else session.queue.push(data);
}
const session = (id) => sessions.get(id);

function adapterScript(id) {
    return `<script src="/__dev/adapter.js?session=${id}"></script>`;
}
function prepareHtml(html, id) {
    return html
        .replace(/<meta[^>]+http-equiv=["']Content-Security-Policy["'][^>]*>/gi, '')
        .replace(/<\/head>/i, adapterScript(id) + '</head>');
}

function assetsFiles() {
    return {
        revision: readFileSync(path.join(out, 'preview', 'webview-revision'), 'utf8').trim(),
    };
}

function createSession(view) {
    const id = randomUUID();
    const state = { id, view, queue: [], sse: undefined, onMessage: () => {}, panel: undefined, send: undefined };
    sessions.set(id, state);
    state.send = (value) => sendSse(state, { type: '__host', data: value });
    return state;
}

async function createCutting(sessionState) {
    const { CuttingDataStore } = loadOut('technology/cuttingDatabase.js');
    const { registerCuttingPanel } = loadOut('technology/cuttingPanel.js');
    const store = new CuttingDataStore(catalogFile, [], false);
    const context = {
        extensionUri: Uri.file(root),
        globalStorageUri: Uri.file(devDir),
        subscriptions: [],
    };
    shim.__commands.clear();
    shim.__pendingSession = sessionState;
    registerCuttingPanel(
        context,
        () => store,
        () => {},
    );
    await shim.__commands.get('cadcam.cuttingData')();
    shim.__pendingSession = undefined;
    const created = [...panels].at(-1);
    sessionState.panel = created;
    return created.webview.html;
}

async function createToolLibrary(sessionState) {
    const { openToolLibrary } = loadOut('technology/libraryPanel.js');
    const { fingerprint } = loadOut('technology/library.js');
    const entries = [
        {
            key: 'DEV-FLAT-10',
            kind: 'milling',
            tool: {
                number: 1,
                name: 'Dev flat mill',
                type: 'mill_flat',
                diameter: 10,
                h: 1,
                d: 1,
                tool_angle: 90,
                tip_diameter: 0,
                length: 40,
                flute_length: 20,
                body_length: 20,
                shank_diameter: 10,
                corner_radius: 0,
                taper_angle: 6,
                tip_angle: 118,
                thread_root_diameter: 8,
                thread_angle: 60,
                thread_tip_width: 0.1,
                spindle_direction: 'cw',
            },
        },
        {
            key: 'DEV-D6',
            kind: 'milling',
            tool: {
                number: 2,
                name: 'Dev drill',
                type: 'drill',
                diameter: 6,
                h: 2,
                d: 2,
                tool_angle: 90,
                tip_diameter: 0,
                length: 50,
                flute_length: 25,
                body_length: 25,
                shank_diameter: 6,
                corner_radius: 0,
                taper_angle: 6,
                tip_angle: 118,
                thread_root_diameter: 5,
                thread_angle: 60,
                thread_tip_width: 0.1,
                spindle_direction: 'cw',
            },
        },
        {
            key: 'DEV-TURN-OD',
            kind: 'turning',
            tool: {
                number: 3,
                name: 'Dev turning insert',
                spindle_direction: 'cw',
                insert: {
                    number: 1,
                    shape: 'diamond_80',
                    application: 'od',
                    nose_radius: 0.4,
                    insert_length: 12,
                    groove_width: 3,
                    orientation: 3,
                    drill_diameter: 10,
                },
            },
        },
    ];
    let counter = 10;
    const state = () => ({
        status: 'ok',
        database: 'dev-web (in-memory)',
        tools: entries.map((entry) => ({ ...entry, fingerprint: fingerprint(entry) })),
    });
    const edit = async (request) => {
        if (request.action === 'new') {
            const key = 'DEV-' + ++counter;
            entries.push({ key, kind: request.kind, tool: structuredClone(request.tool) });
            return { ...state(), focus: { kind: request.kind, key } };
        }
        if (request.action === 'save' || request.action === 'copy' || request.action === 'delete') {
            const index = entries.findIndex((entry) => entry.kind === request.kind && entry.key === request.key);
            if (index < 0) throw Error('Unknown tool');
            if (request.action === 'delete') {
                entries.splice(index, 1);
                return state();
            }
            if (request.action === 'save') {
                entries[index].tool = structuredClone(request.tool);
                return { ...state(), focus: { kind: request.kind, key: request.key } };
            }
            const key = 'DEV-' + ++counter;
            entries.push({ key, kind: request.kind, tool: structuredClone(entries[index].tool) });
            return { ...state(), focus: { kind: request.kind, key } };
        }
        return state();
    };
    shim.__pendingSession = sessionState;
    const panel = await openToolLibrary({ extensionUri: Uri.file(root), subscriptions: [] }, state, edit, () => {});
    shim.__pendingSession = undefined;
    sessionState.panel = panel;
    return panel.webview.html;
}

async function createPreview(sessionState, file) {
    const { previewHtml } = loadOut('preview/editor/previewHtml.js');
    const { previewFormat } = loadOut('preview/editor/previewFormats.js');
    const { drawingFontUrls } = loadOut('preview/editor/drawingFonts.js');
    const { readCncProject } = loadOut('minicad/zip.js');
    const absolute = path.resolve(root, file);
    if (!existsSync(absolute)) throw Error('File not found: ' + file);
    const assetsDir = path.join(out, 'preview', 'webview', assetsFiles().revision);
    const format = previewFormat(absolute);
    shim.__pendingSession = sessionState;
    const panel = shim.window.createWebviewPanel('cadcam.engineeringPreview', 'Preview');
    shim.__pendingSession = undefined;
    sessionState.panel = panel;
    const webview = panel.webview;
    const fonts =
        format === 'drawing' ? await drawingFontUrls(webview, [Uri.file(path.join(root, 'resources', 'fonts'))]) : '';
    const html = previewHtml(
        webview,
        Uri.file(assetsDir),
        Uri.file(path.join(out, 'preview', 'pdfjs')),
        {
            uri: Uri.file(absolute),
            format,
        },
        undefined,
        fonts,
    );
    panel.session.onMessage = async (message) => {
        if (!message || typeof message !== 'object') return;
        if (message.type === 'load') {
            try {
                if (format === 'nc') {
                    const { loadNcTrace } = loadOut('preview/trace/loadNcTrace.js');
                    const settings = egpSettings();
                    const language = ['fanuc_mill', 'fanuc_turn'].includes(message.language)
                        ? message.language
                        : 'auto';
                    const result = await loadNcTrace(
                        absolute,
                        settings,
                        language,
                        { signal: new AbortController().signal, log: () => {} },
                        { arcType: message.arcType },
                    );
                    sessionState.send({ type: 'data', id: message.id, ...result });
                } else if (absolute.toLowerCase().endsWith('.cnc')) {
                    const { drawing, cam } = readCncProject(readFileSync(absolute));
                    sessionState.send({
                        type: 'data',
                        id: message.id,
                        project: { drawing: Uint8Array.from(drawing).buffer, cam: Uint8Array.from(cam).buffer },
                    });
                } else {
                    sessionState.send({ type: 'data', id: message.id, url: webviewUri(Uri.file(absolute)) });
                }
            } catch (error) {
                sessionState.send({ type: 'error', id: message.id, message: String(error?.message ?? error) });
            }
        } else if (message.type === 'kinematicsProfiles') {
            sessionState.send({ type: 'kinematicsProfiles', profiles: [] });
        } else if (message.type === 'nativeState') {
            sessionState.send({
                type: 'nativeState',
                id: message.id,
                available: false,
                message: 'Not available in dev-web',
            });
        } else if (message.type === 'exportPdfDxf') {
            sessionState.send({ type: 'exportDxfDone', id: message.id });
        } else if (message.type === 'export') {
            sessionState.send({ type: 'exportDone', id: message.id });
        } else if (message.type === 'sourceText') {
            sessionState.send({
                type: 'sourceText',
                id: message.id,
                text: absolute.endsWith('.nc') ? readFileSync(absolute, 'utf8') : undefined,
                diagnostic: message.diagnostic === true,
            });
        }
    };
    return html;
}

async function createRecipe(sessionState, editor) {
    if (editor === 'scene') {
        const { openSceneEditor } = loadOut('recipeEditor/scene.js');
        const { execute, rawJob } = loadOut('workflow/workflow.js');
        const settings = minicadSettings();
        const host = {
            inspect: async (args, signal) => {
                const job = rawJob('minicad', args, settings, root);
                const result = await execute([job], settings, {
                    signal: signal ?? new AbortController().signal,
                    log: () => {},
                });
                if (result.status !== 'ok') throw Error(result.error || 'MiniCAD inspection failed');
                return result.steps[0]?.report;
            },
            workingDirectory: root,
            workspaceFolder: root,
        };
        shim.__pendingSession = sessionState;
        const pending = openSceneEditor(Uri.file(root), host);
        pending.catch((error) => console.error('[dev:web] scene editor', error));
        const send = sessionState.send;
        sessionState.send = (value) => {
            if (value?.type === 'native-preview')
                console.log(
                    '[dev:web] scene native-preview',
                    'id=' + value.id,
                    value.error ? 'error: ' + value.error : `meshes=${value.meshes?.length ?? 0}`,
                );
            send(value);
        };
        for (let i = 0; i < 250 && !sessionState.panel?.webview?.html; i++) await new Promise((r) => setTimeout(r, 20));
        shim.__pendingSession = undefined;
        if (!sessionState.panel?.webview?.html) throw Error('Scene editor did not start');
        const handler = sessionState.onMessage;
        sessionState.onMessage = async (message) => {
            if (message?.type === 'native-preview')
                console.log('[dev:web] scene request', message.type, 'id=' + message.id);
            if (message?.type === 'ready') {
                await handler(message);
                sessionState.send({
                    type: 'loaded',
                    kind: 'scene',
                    document: JSON.parse(readFileSync(path.join(root, 'examples', 'bearing-housing.json'), 'utf8')),
                    base: path.join(root, 'examples'),
                });
            } else await handler(message);
        };
        return sessionState.panel.webview.html;
    }
    const { createRecipeWebview } = loadOut('recipeEditor/webview.js');
    const drawingLabelKeys = editor === 'drawing' ? loadOut('recipeEditor/drawingLabels.js').drawingLabelKeys : [];
    shim.__pendingSession = sessionState;
    const { panel, html, resource } = await createRecipeWebview(
        Uri.file(root),
        editor === 'drawing' ? 'Drawing Editor' : 'Scene Editor',
        { editor, mode: editor === 'drawing' ? 'edit' : 'scene' },
    );
    shim.__pendingSession = undefined;
    sessionState.panel = panel;
    const assetsDir = path.join(out, 'preview', 'webview', assetsFiles().revision);
    let copiedProperties;
    panel.session.onMessage = (message) => {
        if (!message || typeof message !== 'object') return;
        if (message.type === 'ready') {
            if (editor === 'drawing') {
                const source = path.join(root, 'examples', 'plate.dxf');
                sessionState.send({
                    type: 'init',
                    mode: 'edit',
                    title: 'Drawing Editor',
                    locale: language,
                    labels: Object.fromEntries(drawingLabelKeys.map((key) => [key, translate(key)])),
                    documentSource: source,
                });
                sessionState.send({
                    type: 'loaded',
                    drawing: readFileSync(source, 'utf8'),
                    source: 'plate.dxf',
                    documentSource: source,
                });
                // The real host sends this after loading so the editor can leave its busy state.
                sessionState.send({ type: 'open-finished' });
            } else {
                sessionState.send({
                    type: 'init',
                    mode: 'scene',
                    title: 'Scene Editor',
                    locale: language,
                    labels: {},
                    catalog: {},
                    three: resource(Uri.file(path.join(assetsDir, 'three-view.js'))),
                    cube: resource(Uri.file(path.join(assetsDir, 'geometry', 'view-cube.js'))),
                    recipeBase: path.join(root, 'examples'),
                });
                sessionState.send({
                    type: 'loaded',
                    kind: 'scene',
                    document: JSON.parse(readFileSync(path.join(root, 'examples', 'bearing-housing.json'), 'utf8')),
                    base: path.join(root, 'examples'),
                });
            }
        } else if (editor === 'drawing') {
            switch (message.type) {
                case 'new':
                    sessionState.send({ type: 'new-approved' });
                    sessionState.send({ type: 'open-finished' });
                    break;
                case 'open':
                    sessionState.send({
                        type: 'open-finished',
                        error: 'Opening files is not available in the browser preview.',
                    });
                    break;
                case 'cancel':
                    sessionState.send({ type: 'cancel-finished' });
                    break;
                case 'copy-properties':
                    copiedProperties = message.properties;
                    break;
                case 'paste-properties':
                    sessionState.send({ type: 'graphic-properties', id: message.id, properties: copiedProperties });
                    break;
                case 'save':
                    sessionState.send({
                        type: 'save-finished',
                        error: 'Saving is not available in the browser preview.',
                    });
                    break;
                case 'save-dxf':
                    sessionState.send({
                        type: 'save-dxf-finished',
                        error: 'Saving DXF is not available in the browser preview.',
                    });
                    break;
                case 'apply':
                    sessionState.send({
                        type: 'apply-finished',
                        error: 'Applying is not available in the browser preview.',
                    });
                    break;
                default:
                    break;
            }
        }
    };
    return html;
}

function chooser() {
    const ru = language.startsWith('ru');
    const tr = (en, value) => (ru ? value : en);
    const previews = [
        ['examples/plate.dxf', 'plate.dxf'],
        ['examples/plate.pdf', 'plate.pdf'],
        ['examples/fusion_sample.step', 'fusion_sample.step'],
        ['examples/fanuc-mill.nc', 'fanuc-mill.nc'],
        ['examples/fusion_sample.cnc', 'fusion_sample.cnc'],
    ];
    const cards = [
        ['/view/cutting', 'Режимы резания', 'Cutting data'],
        ['/view/tool-library', 'Библиотека инструмента', 'Tool library'],
        ['/view/drawing', 'Drawing Editor', 'Drawing Editor'],
        ['/view/scene', 'Scene Editor', 'Scene Editor'],
    ];
    return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>CAD/CAM Tools</title>
<style>
:root{color-scheme:dark;--bg:#141414;--panel:#1b1b1b;--panel2:#222;--border:#2b2b2b;--border-strong:#3c3c3c;--text:#d4d4d4;--muted:#8c8c8c;--accent:#007acc;--accent-hover:#1a8ad4;--focus:#4da3ff}
*{box-sizing:border-box}html,body{height:100%}body{display:flex;flex-direction:column;min-height:100vh;margin:0;background:var(--bg);color:var(--text);font:14px/1.5 'Segoe UI',system-ui,sans-serif}
a{color:inherit}.top{height:52px;display:flex;align-items:center;padding:0 24px;border-bottom:1px solid var(--border);background:var(--panel)}
.brand{display:flex;align-items:center;gap:10px}.brand img{width:22px;height:22px}.brand h1{margin:0;font-size:13px;font-weight:500}
.shell{flex:1;width:100%;max-width:1120px;margin:0 auto;padding:40px 32px 48px;display:grid;grid-template-columns:minmax(0,1.5fr) minmax(280px,1fr);gap:32px 40px;align-content:start}
section{min-width:0}h2{margin:0 0 12px;font-size:13px;font-weight:400;color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.card{display:flex;align-items:center;min-height:92px;padding:20px;border:1px solid var(--border);border-radius:6px;background:var(--panel);text-decoration:none;font-size:14px;font-weight:400;transition:border-color .15s ease-out,background .15s ease-out}
.card:hover{border-color:var(--border-strong);background:var(--panel2)}
.list{border:1px solid var(--border);border-radius:6px;background:var(--panel);overflow:hidden}
.file{display:block;padding:12px 16px;border-bottom:1px solid var(--border);text-decoration:none;font:13px/1.4 Consolas,'Courier New',monospace;transition:background .15s ease-out}
.file:last-child{border-bottom:0}.file:hover{background:var(--panel2)}
.preview{grid-column:1/-1}.drop{display:flex;align-items:center;justify-content:space-between;gap:24px;padding:24px;border:1px solid var(--border);border-radius:6px;background:var(--panel);transition:border-color .15s ease-out,background .15s ease-out}
.drop.over{border-color:var(--focus);background:var(--panel2)}.drop p{margin:0;color:var(--text);font-size:14px;font-weight:400}
.primary{min-width:116px;padding:8px 16px;border:1px solid transparent;border-radius:4px;background:var(--accent);color:#fff;font:inherit;font-weight:400;cursor:pointer}
.primary:hover{background:var(--accent-hover)}.primary:disabled{opacity:.5;cursor:default}
.card:focus-visible,.file:focus-visible,.primary:focus-visible{outline:2px solid var(--focus);outline-offset:2px}
.footer{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 24px;border-top:1px solid var(--border);background:var(--panel);color:var(--muted);font-size:12px}
@media (max-width:800px){.shell{grid-template-columns:1fr;padding:24px 16px 40px;gap:32px}.grid{grid-template-columns:1fr}.drop{flex-direction:column;align-items:flex-start}.footer{padding:16px}}
</style></head><body>
<header class="top"><div class="brand"><img src="/__dev/fs/resources/assets/logo.png" alt=""><h1>CAD/CAM Tools</h1></div></header>
<main class="shell">
<section><h2>${tr('Editors', 'Редакторы')}</h2><div class="grid">${cards
        .map(
            ([href, ruTitle, enTitle]) =>
                `<a class="card" href="${href}"><strong>${ru ? ruTitle : enTitle}</strong></a>`,
        )
        .join('')}</div></section>
<section><h2>${tr('Examples', 'Примеры')}</h2><div class="list">${previews
        .map(([file, name]) => `<a class="file" href="/view/preview?file=${encodeURIComponent(file)}">${name}</a>`)
        .join('')}</div></section>
<section class="preview"><h2>${tr('Preview a file', 'Просмотр файла')}</h2><div class="drop" id="drop"><p>${tr('Drop a file here', 'Перетащите файл сюда')}</p><button type="button" class="primary" id="pick">${tr('Open file', 'Открыть файл')}</button><input id="file" type="file" hidden accept=".dxf,.dwg,.step,.stp,.stl,.pdf,.cnc,.nc,.mpf,.spf,.ptp,.tap,.gcode"></div></section>
</main>
<footer class="footer"><span>CAD/CAM Tools ${version}</span><span>${tr('Local preview', 'Локальный предпросмотр')}</span></footer>
<script>
const input=document.querySelector('#file');const drop=document.querySelector('#drop');const pick=document.querySelector('#pick');
pick.onclick=()=>input.click();
async function openFile(file){if(!file)return;try{input.disabled=true;const response=await fetch('/__dev/upload?name='+encodeURIComponent(file.name),{method:'POST',body:await file.arrayBuffer()});if(!response.ok)throw Error(await response.text());const result=await response.json();location.href='/view/preview?file='+encodeURIComponent(result.file)}catch(error){alert(String(error));input.disabled=false}}
input.onchange=e=>openFile(e.target.files&&e.target.files[0]);
for(const type of ['dragenter','dragover'])drop.addEventListener(type,e=>{e.preventDefault();drop.classList.add('over')});
for(const type of ['dragleave','drop'])drop.addEventListener(type,e=>{e.preventDefault();drop.classList.remove('over')});
drop.addEventListener('drop',e=>openFile(e.dataTransfer.files&&e.dataTransfer.files[0]));
</script></body></html>`;
}

function egpSettings() {
    const candidates = [];
    if (process.env.CADCAM_EGP_ENTRY) {
        candidates.push({
            entry: process.env.CADCAM_EGP_ENTRY,
            python: process.env.CADCAM_EGP_PYTHON || 'python',
            cwd: path.dirname(process.env.CADCAM_EGP_ENTRY),
        });
    }
    const checkout = path.resolve(root, '..', 'easy_gcode_plot');
    candidates.push({
        entry: path.join(checkout, 'cli_main.py'),
        python: path.join(checkout, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
        cwd: checkout,
    });
    const found = candidates.find(
        (item) => existsSync(item.entry) && (item.python === 'python' || existsSync(item.python)),
    );
    if (!found) throw Error('EGP CLI is not available for dev:web. Set CADCAM_EGP_PYTHON and CADCAM_EGP_ENTRY.');
    return {
        workspaceFolder: root,
        workingDirectory: root,
        outputDirectory: root,
        presetsPath: path.join(root, '.cadcam', 'presets.json'),
        launchers: {
            minicad: { path: 'minicad_cli' },
            egp: { path: found.python, args: [found.entry], cwd: found.cwd },
        },
        gui: {},
    };
}

function minicadSettings() {
    const checkout = path.resolve(root, '..', 'minicad');
    const python =
        process.env.CADCAM_MINICAD_PYTHON ||
        path.join(checkout, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const entry = process.env.CADCAM_MINICAD_ENTRY || path.join(checkout, 'cad_cli.py');
    if (!existsSync(entry) || !existsSync(python))
        throw Error('MiniCAD is not available for dev:web. Set CADCAM_MINICAD_PYTHON and CADCAM_MINICAD_ENTRY.');
    return {
        workspaceFolder: root,
        workingDirectory: root,
        outputDirectory: root,
        presetsPath: path.join(root, '.cadcam', 'presets.json'),
        launchers: {
            minicad: { path: python, args: [entry], cwd: checkout },
            egp: { path: 'easy_gcode_plot_cli' },
        },
        gui: {},
    };
}

function parseRange(header, size) {
    if (!header) return undefined;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match) return undefined;
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2] || 0));
    const end = match[2] && match[1] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return undefined;
    return { start, end };
}

function serveFile(request, response, relative) {
    const decoded = decodeURIComponent(relative).replaceAll('\\', '/');
    let file = path.resolve(root, decoded);
    if (!existsSync(file) && existsSync(file + '.js') && statSync(file + '.js').isFile()) file += '.js';
    if (path.relative(root, file).startsWith('..') || !existsSync(file) || !statSync(file).isFile()) {
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('Not found');
        return;
    }
    const stat = statSync(file);
    const range = parseRange(request.headers.range, stat.size);
    const headers = {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
        'accept-ranges': 'bytes',
    };
    if (range) {
        response.writeHead(206, {
            ...headers,
            'content-range': `bytes ${range.start}-${range.end}/${stat.size}`,
            'content-length': range.end - range.start + 1,
        });
        createReadStream(file, { start: range.start, end: range.end }).pipe(response);
    } else {
        response.writeHead(200, { ...headers, 'content-length': stat.size });
        createReadStream(file).pipe(response);
    }
}

function adapterResponse() {
    const script = `(function(){
const params=new URLSearchParams(location.search);
const script=document.currentScript;
const session=new URL(script.src).searchParams.get('session');
const key='cadcam.devweb:'+session;
let state;try{state=JSON.parse(localStorage.getItem(key)||'null')}catch{}
function revive(value){if(value instanceof ArrayBuffer||ArrayBuffer.isView(value))return value;if(Array.isArray(value))return value.map(revive);if(value&&typeof value==='object'){if(typeof value.__devBytes==='string'){const bin=atob(value.__devBytes);const bytes=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);return bytes.buffer}const out={};for(const k in value)out[k]=revive(value[k]);return out}return value}
function encode(value){if(value instanceof ArrayBuffer)return{__devBytes:btoa(String.fromCharCode(...new Uint8Array(value)))};if(ArrayBuffer.isView(value))return{__devBytes:btoa(String.fromCharCode(...new Uint8Array(value.buffer,value.byteOffset,value.byteLength)))};if(Array.isArray(value))return value.map(encode);if(value&&typeof value==='object'){const out={};for(const k in value)out[k]=encode(value[k]);return out}return value}
const api={getState:()=>state??undefined,setState:(next)=>{state=next;try{localStorage.setItem(key,JSON.stringify(encode(next)))}catch{}return next},postMessage:(message)=>{fetch('/__dev/message?session='+encodeURIComponent(session),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(encode(message))}).catch((error)=>console.error('dev:web message',error))}};
window.acquireVsCodeApi=()=>api;
const style=document.createElement('style');style.textContent=':root{color-scheme:dark;--vscode-font-family:"Segoe UI",sans-serif;--vscode-font-size:13px;--vscode-foreground:#ddd;--vscode-editor-background:#181818;--vscode-sideBar-background:#202020;--vscode-panel-border:#343434;--vscode-descriptionForeground:#aaa;--vscode-focusBorder:#3794ff;--vscode-input-background:#282828;--vscode-input-foreground:#ddd;--vscode-input-border:#3c3c3c;--vscode-button-background:#0e639c;--vscode-button-foreground:#fff;--vscode-button-hoverBackground:#1177bb;--vscode-button-secondaryBackground:#3a3d41;--vscode-button-secondaryForeground:#ddd;--vscode-list-hoverBackground:#2a2d2e;--vscode-list-inactiveSelectionBackground:#37373d;--vscode-textLink-foreground:#3794ff;--vscode-sideBarSectionHeader-background:#24262a;--vscode-toolbar-hoverBackground:#2a2d2e;--vscode-icon-foreground:#ccc;--vscode-testing-iconPassed:#73c991}body{margin:0;background:var(--vscode-editor-background);color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}';document.head.append(style);
const source=new EventSource('/__dev/events?session='+encodeURIComponent(session));
let sseFailed=false;source.onerror=()=>{if(sseFailed)return;sseFailed=true;setTimeout(()=>location.reload(),600)};
source.onmessage=(event)=>{let message;try{message=JSON.parse(event.data,(_key,value)=>revive(value))}catch{return}if(message&&message.type==='__reload'){location.reload();return}if(message&&message.type==='__host'){window.dispatchEvent(new MessageEvent('message',{data:message.data}))}else{window.dispatchEvent(new MessageEvent('message',{data:message}))}};
})();`;
    return script;
}

let building = false;
let queuedBuild = false;
function rebuild() {
    if (building) {
        queuedBuild = true;
        return;
    }
    building = true;
    const command = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : 'npm';
    const commandArgs = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', 'run', 'compile'] : ['run', 'compile'];
    const child = spawn(command, commandArgs, { cwd: root, stdio: 'inherit' });
    child.on('exit', (code) => {
        building = false;
        if (code === 0) {
            refreshOut();
            for (const item of sessions.values()) sendSse(item, { type: '__reload' });
        } else {
            console.error('[dev:web] compile failed; reload skipped');
        }
        if (queuedBuild) {
            queuedBuild = false;
            rebuild();
        }
    });
}
const watchers = [];
let restarting = false;
function restartSelf() {
    if (restarting) return;
    restarting = true;
    const finish = () => {
        const child = spawn(process.execPath, [__filename, ...process.argv.slice(2)], {
            detached: true,
            stdio: 'ignore',
            env: { ...process.env, CADCAM_DEV_WEB_RESTART: '1' },
        });
        child.unref();
        process.exit(0);
    };
    for (const item of sessions.values()) item.sse?.end();
    if (activeServer) {
        activeServer.close(() => setTimeout(finish, 100));
        activeServer.closeAllConnections?.();
    } else finish();
}
try {
    watch(__filename, () => setTimeout(restartSelf, 250));
} catch {
    /* self-restart is optional */
}
for (const directory of ['src', 'resources', 'types']) {
    const absolute = path.join(root, directory);
    if (!existsSync(absolute)) continue;
    try {
        const watcher = watch(absolute, { recursive: true }, (_event, file) => {
            if (!file) return;
            const name = String(file);
            if (/\.(ts|js|mjs|css|html|json|d\.ts)$/i.test(name)) rebuild();
        });
        watchers.push(watcher);
    } catch (error) {
        console.error('[dev:web] watch failed for ' + directory + ': ' + error.message);
    }
}

async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/__dev/adapter.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        response.end(adapterResponse());
        return;
    }
    if (url.pathname === '/__dev/fs-outside') {
        response.writeHead(403);
        response.end('Outside repository');
        return;
    }
    if (url.pathname.startsWith('/__dev/fs/')) {
        serveFile(request, response, url.pathname.slice('/__dev/fs/'.length));
        return;
    }
    if (url.pathname === '/__dev/events') {
        const item = session(url.searchParams.get('session'));
        if (!item) {
            response.writeHead(404);
            response.end();
            return;
        }
        response.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-store',
            connection: 'keep-alive',
        });
        item.sse = response;
        for (const data of item.queue.splice(0)) response.write(data);
        const heartbeat = setInterval(() => response.write(': ping\n\n'), 20000);
        request.on('close', () => {
            clearInterval(heartbeat);
            if (item.sse === response) item.sse = undefined;
        });
        return;
    }
    if (url.pathname === '/__dev/message' && request.method === 'POST') {
        const item = session(url.searchParams.get('session'));
        if (!item) {
            response.writeHead(404);
            response.end();
            return;
        }
        const chunks = [];
        request.on('data', (chunk) => chunks.push(chunk));
        request.on('end', async () => {
            try {
                const message = reviveJson(JSON.parse(Buffer.concat(chunks).toString('utf8')));
                await item.onMessage(message);
                response.writeHead(200, { 'content-type': 'text/plain' });
                response.end('ok');
            } catch (error) {
                console.error('[dev:web] message error', error);
                response.writeHead(500, { 'content-type': 'text/plain' });
                response.end(String(error?.message ?? error));
            }
        });
        return;
    }
    if (url.pathname === '/__dev/upload' && request.method === 'POST') {
        const chunks = [];
        request.on('data', (chunk) => chunks.push(chunk));
        request.on('end', () => {
            try {
                const name = path.basename(url.searchParams.get('name') || 'file');
                const directory = path.join(devDir, 'uploads', randomUUID());
                mkdirSync(directory, { recursive: true });
                const destination = path.join(directory, name);
                require('node:fs').writeFileSync(destination, Buffer.concat(chunks));
                response.writeHead(200, { 'content-type': 'application/json' });
                response.end(JSON.stringify({ file: path.relative(root, destination).replaceAll('\\', '/') }));
            } catch (error) {
                response.writeHead(500, { 'content-type': 'text/plain' });
                response.end(String(error?.message ?? error));
            }
        });
        return;
    }
    if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(chooser());
        return;
    }
    if (url.pathname.startsWith('/view/')) {
        const view = url.pathname.slice('/view/'.length);
        const item = createSession(view);
        try {
            let html;
            if (view === 'cutting') html = await createCutting(item);
            else if (view === 'tool-library') html = await createToolLibrary(item);
            else if (view === 'preview') {
                const file = url.searchParams.get('file') || 'examples/plate.dxf';
                html = await createPreview(item, file);
            } else if (view === 'drawing' || view === 'scene') {
                html = await createRecipe(item, view);
            } else throw Error('Unknown view: ' + view);
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            response.end(prepareHtml(html, item.id));
        } catch (error) {
            console.error('[dev:web] view error', error);
            sessions.delete(item.id);
            response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
            response.end(String(error?.stack ?? error));
        }
        return;
    }
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('Not found');
}

function reviveJson(value) {
    if (Array.isArray(value)) return value.map(reviveJson);
    if (value && typeof value === 'object') {
        if (typeof value.__devBytes === 'string') {
            const bytes = Buffer.from(value.__devBytes, 'base64');
            return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        }
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, reviveJson(v)]));
    }
    return value;
}

function openBrowser(url) {
    if (!open || process.env.CADCAM_DEV_WEB_RESTART === '1') return;
    let command;
    let commandArgs;
    if (process.platform === 'win32') {
        command = process.env.ComSpec || 'cmd.exe';
        commandArgs = ['/d', '/s', '/c', 'start', '', url];
    } else if (process.platform === 'darwin') {
        command = 'open';
        commandArgs = [url];
    } else {
        command = 'xdg-open';
        commandArgs = [url];
    }
    const child = spawn(command, commandArgs, { detached: true, stdio: 'ignore' });
    child.unref();
}

function start(port, attempt = 0) {
    const server = createServer((request, response) => {
        handle(request, response).catch((error) => {
            console.error('[dev:web]', error);
            if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain' });
            response.end(String(error?.message ?? error));
        });
    });
    server.on('error', (error) => {
        if (error.code === 'EADDRINUSE' && attempt < 10) {
            start(port + 1, attempt + 1);
            return;
        }
        console.error(error);
        process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
        activeServer = server;
        const actual = server.address().port;
        const base = `http://127.0.0.1:${actual}`;
        devBase = base;
        const target = initialView
            ? `${base}/view/${encodeURIComponent(initialView)}${option('file', '') ? `?file=${encodeURIComponent(option('file', ''))}` : ''}`
            : base;
        console.log(`[dev:web] ${base}`);
        console.log(`[dev:web] chooser: ${base}`);
        console.log(`[dev:web] view: ${target}`);
        openBrowser(target);
    });
}
start(preferPort);
