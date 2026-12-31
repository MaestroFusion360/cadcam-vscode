const { createServer } = require('node:http');
const { spawn } = require('node:child_process');
const { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, statSync, watch } = require('node:fs');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const Module = require('node:module');
const os = require('node:os');

const root = path.resolve(__dirname, '..');
const realRoot = realpathSync(root);
const out = path.join(root, 'out');
const version = require('../package.json').version;
const args = process.argv.slice(2);
const managed = args.includes('--managed') && !!process.send;
if (managed) process.once('disconnect', () => process.exit(0));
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

function insideRoot(file) {
    const allowed = (rel) => rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
    if (!allowed(path.relative(root, file))) return false;

    // Resolve existing files and parent directories as well, so symlinks and
    // Windows junctions cannot redirect reads or uploads outside the repository.
    for (let candidate = file; ; candidate = path.dirname(candidate)) {
        try {
            return allowed(path.relative(realRoot, realpathSync(candidate)));
        } catch (error) {
            if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') return false;
            if (path.dirname(candidate) === candidate) return false;
        }
    }
}

function webviewUri(uri) {
    if (!insideRoot(uri.fsPath)) return '/__dev/fs-outside';
    const relative = path.relative(root, uri.fsPath);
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
            return uri && insideRoot(uri.fsPath) ? { uri: Uri.file(root), name: 'cadcam-vscode', index: 0 } : undefined;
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
const catalogFile = path.join(devDir, 'catalog.sqlite3');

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
    const store = new CuttingDataStore(catalogFile);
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

function exampleTools() {
    return [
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
                    number: 3,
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
}
const devTools = exampleTools();
let counter = 10;
async function createToolLibrary(sessionState) {
    const { openToolLibrary } = loadOut('technology/libraryPanel.js');
    const { fingerprint } = loadOut('technology/library.js');
    const entries = devTools;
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
    const absolute = path.resolve(root, file);
    if (!insideRoot(absolute)) throw Object.assign(Error('Outside repository'), { code: 'OUTSIDE_REPOSITORY' });
    const { previewHtml } = loadOut('preview/editor/previewHtml.js');
    const { previewFormat } = loadOut('preview/editor/previewFormats.js');
    const { drawingFontUrls } = loadOut('preview/editor/drawingFonts.js');
    const { readCncProject } = loadOut('minicad/zip.js');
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
        if ((message.type === 'load' || message.type === 'sourceText') && !insideRoot(absolute)) {
            sessionState.send({ type: 'error', id: message.id, message: 'Outside repository' });
            return;
        }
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
        } else if (message.type === 'traceTools' && format === 'nc') {
            sessionState.send({ type: 'traceToolsResult', id: message.id, tools: devTools });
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
    const { previewExtensions } = loadOut('preview/editor/previewFormats.js');
    const accept = previewExtensions.map((ext) => '.' + ext).join(',');
    const icons = {
        open: 'M2 17V4h6l2 3h11v3M2 19l3-9h17l-3 9H2Z',
        drawing: 'M4 8v12h12M3 4h17v17M7 17l1-4 8-8 3 3-8 8-4 1ZM14 7l3 3',
        scene: 'M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10',
        tool: 'M8 2h8v10H8V2ZM9 12v10h6V12M9 17l6-4M9 21l6-4',
        rates: 'M3 5h7m4 0h7M3 12h12m4 0h2M3 19h3m4 0h11M10 3h4v4h-4ZM15 10h4v4h-4ZM6 17h4v4H6Z',
        program: 'm8 7-5 5 5 5m8-10 5 5-5 5m-2-14-4 18',
        cam: 'M3 18V6h18v12H3Zm4-4 3-5 4 6 3-5',
        pdf: 'M5 2h9l5 5v15H5ZM14 2v6h5M8 12h8M8 16h6',
    };
    const icon = (key) =>
        `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[key]}"/></svg>`;
    const action = (view, glyph, title) => `<a href="/view/${view}">${icon(glyph)}${title}</a>`;
    const examples = [
        ['plate.dxf', 'drawing', tr('Drawing', 'Чертёж')],
        ['plate.pdf', 'pdf', tr('Document', 'Документ')],
        ['fusion_sample.step', 'scene', tr('3D model', '3D-модель')],
        ['fusion_sample.cnc', 'cam', tr('CAM project', 'Проект CAM')],
        ['fanuc-mill.nc', 'program', tr('NC program', 'УП Fanuc')],
    ];
    const files = examples.map(([file, glyph, description]) => {
        const url = '/view/preview?file=' + encodeURIComponent('examples/' + file);
        return `<a class="file" href="${url}">${icon(glyph)}<span>${file}</span><small>${description}</small></a>`;
    });
    const hint = tr('Drop a file anywhere in this window', 'Перетащите файл в любую часть окна');
    return `<!doctype html>
<html lang="${ru ? 'ru' : 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>CAD/CAM Tools</title>
<style>
:root {
    color-scheme: dark;
    --bg: #181818;
    --fg: #dedede;
    --muted: #a5a5a5;
    --line: #343434;
    --hover: #26282a;
    --accent: #75beff;
}
* { box-sizing: border-box }
body {
    margin: 0;
    min-height: 100vh;
    background: var(--bg);
    color: var(--fg);
    font: 14px/1.45 "Segoe UI", system-ui, sans-serif;
}
main { width: min(880px, 100%); margin: auto; padding: clamp(28px, 13vh, 132px) 32px 40px }
header, a, button { display: flex; align-items: center; gap: 12px }
header { padding-bottom: 22px; border-bottom: 1px solid var(--line) }
h1 { margin: 0; font-size: 24px; line-height: 1.2; font-weight: 600; letter-spacing: -.5px }
small, #version, p { color: var(--muted); font-size: 13px }
#version { font-variant-numeric: tabular-nums }
nav { display: grid; grid-template-columns: minmax(240px, .85fr) minmax(320px, 1.15fr); gap: 64px; padding: 26px 0 32px }
h2 { font-size: 15px; margin: 0 0 8px; font-weight: 600 }
h2:not(:first-child) { margin-top: 22px }
a { color: inherit; text-decoration: none; margin: 0 -8px; padding: 8px; min-height: 40px; border-radius: 3px }
a svg { flex: none; color: var(--accent) }
a:hover, a:focus-visible { background: var(--hover) }
.file { min-height: 43px }
.file span { font: 14px/1.45 Consolas, "Courier New", monospace }
.file svg { color: var(--muted) }
.file:hover svg, .file:focus-visible svg { color: var(--accent) }
.file small { margin-left: auto; text-align: right }
button {
    margin-left: auto;
    padding: 6px 14px;
    border: 1px solid transparent;
    border-radius: 3px;
    background: #0e639c;
    color: white;
    cursor: pointer;
    font: inherit;
    gap: 8px;
}
button:hover { background: #1177bb }
button:disabled { cursor: progress; opacity: .65 }
a:focus-visible, button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
p { margin: 0; padding-top: 14px; border-top: 1px solid var(--line); overflow-wrap: anywhere }
p.error { color: #f48771 }
body.over { outline: 2px dashed var(--accent); outline-offset: -10px }
body.over p { color: var(--accent) }
@media (max-width: 720px) {
    main { max-width: 520px; padding: 28px 22px }
    header { flex-wrap: wrap; gap: 10px }
    h1 { font-size: 21px }
    nav { grid-template-columns: minmax(0, 1fr); gap: 22px; padding: 20px 0 }
    button { margin: 6px 0 0; justify-content: center; width: 100% }
    .file { min-height: 40px }
}
@media (max-width: 370px) {
    .file small { display: none }
    .file span { overflow-wrap: anywhere }
}
</style>
</head>
<body id="drop">
<main>
    <header>
        <img src="/__dev/fs/resources/assets/logo.png" width="34" height="34" alt="">
        <h1>CAD/CAM Tools</h1><span id="version">${version}</span>
        <button type="button" id="pick">${icon('open')}${tr('Open file…', 'Открыть файл…')}</button>
        <input type="file" hidden id="file" accept="${accept}">
    </header>
    <nav>
        <section>
            <h2>${tr('Editors', 'Редакторы')}</h2>
            ${action('drawing', 'drawing', tr('Drawing editor', 'Редактор чертежей'))}
            ${action('scene', 'scene', tr('3D scene editor', 'Редактор 3D-сцен'))}
            <h2>${tr('Libraries', 'Справочники')}</h2>
            ${action('tool-library', 'tool', tr('Tool library', 'Библиотека инструментов'))}
            ${action('cutting', 'rates', tr('Materials and cutting data', 'Материалы и режимы резания'))}
        </section>
        <section>
            <h2>${tr('Examples', 'Примеры')}</h2>
            ${files.join('')}
        </section>
    </nav>
    <p id="status" role="status">${hint}</p>
</main>
<script>
const input = document.querySelector('#file');
const pick = document.querySelector('#pick');
const statusLine = document.querySelector('#status');
const hint = statusLine.textContent;
const formats = new Set(input.accept.split(','));
function reset() {
    input.value = '';
    pick.disabled = false;
    statusLine.classList.remove('error');
    statusLine.textContent = hint;
}
async function openFile(file) {
    if (!file || pick.disabled) return;
    reset();
    try {
        if (!formats.has(file.name.slice(file.name.lastIndexOf('.')).toLowerCase()))
            throw Error('${tr('Unsupported format', 'Формат не поддерживается')}' + ' · ' + file.name);
        pick.disabled = true;
        statusLine.textContent = '${tr('Opening', 'Открытие')}' + ' ' + file.name + '…';
        const response = await fetch('/__dev/upload?name=' + encodeURIComponent(file.name), {method:'POST', body:file});
        if (!response.ok) throw Error(await response.text());
        const result = await response.json();
        location.href = '/view/preview?file=' + encodeURIComponent(result.file);
    } catch (error) {
        reset();
        statusLine.classList.add('error');
        statusLine.textContent = error.message;
    }
}
pick.onclick = () => input.click();
input.onchange = () => openFile(input.files[0]);
window.addEventListener('pageshow', reset);
window.addEventListener('dragover', event => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    document.body.classList.add('over');
});
window.addEventListener('dragleave', event => {
    if (!event.relatedTarget) document.body.classList.remove('over');
});
window.addEventListener('drop', event => {
    event.preventDefault();
    document.body.classList.remove('over');
    openFile(event.dataTransfer.files[0]);
});
</script>
</body>
</html>`;
}

let extensionLaunchers;
function webSettings(launchers) {
    return {
        workspaceFolder: root,
        workingDirectory: root,
        outputDirectory: root,
        presetsPath: path.join(root, '.cadcam', 'presets.json'),
        launchers,
        gui: {},
    };
}

function egpSettings() {
    if (extensionLaunchers && !process.env.CADCAM_EGP_ENTRY) return webSettings(extensionLaunchers);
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
    return webSettings({
        minicad: { path: 'minicad_cli' },
        egp: { path: found.python, args: [found.entry], cwd: found.cwd },
    });
}

function minicadSettings() {
    if (extensionLaunchers && !process.env.CADCAM_MINICAD_ENTRY) return webSettings(extensionLaunchers);
    const checkout = path.resolve(root, '..', 'minicad');
    const python =
        process.env.CADCAM_MINICAD_PYTHON ||
        path.join(checkout, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
    const entry = process.env.CADCAM_MINICAD_ENTRY || path.join(checkout, 'cad_cli.py');
    if (!existsSync(entry) || !existsSync(python))
        throw Error('MiniCAD is not available for dev:web. Set CADCAM_MINICAD_PYTHON and CADCAM_MINICAD_ENTRY.');
    return webSettings({
        minicad: { path: python, args: [entry], cwd: path.dirname(entry) },
        egp: { path: 'easy_gcode_plot_cli' },
    });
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
    let decoded;
    try {
        decoded = decodeURIComponent(relative).replaceAll('\\', '/');
    } catch {
        response.writeHead(400, { 'content-type': 'text/plain' });
        response.end('Invalid URL encoding');
        return;
    }
    let file = path.resolve(root, decoded);
    const inRoot = insideRoot(file);
    const fallback = file + '.js';
    if (inRoot && !existsSync(file) && insideRoot(fallback) && existsSync(fallback) && statSync(fallback).isFile())
        file = fallback;
    if (!inRoot || !existsSync(file) || !statSync(file).isFile()) {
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
if (!managed)
    try {
        watch(__filename, () => setTimeout(restartSelf, 250));
    } catch {
        /* self-restart is optional */
    }
for (const directory of managed ? [] : ['src', 'resources', 'types']) {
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
    const port = request.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const origin = request.headers.origin;
    if (
        !hosts.includes(request.headers.host) ||
        (request.method === 'POST' && origin !== undefined && !hosts.some((host) => origin === `http://${host}`))
    ) {
        response.writeHead(403, { 'content-type': 'text/plain' });
        response.end('Forbidden');
        return;
    }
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
                const destination = path.join(directory, name);
                if (!insideRoot(destination)) {
                    response.writeHead(403, { 'content-type': 'text/plain' });
                    response.end('Outside repository');
                    return;
                }
                mkdirSync(directory, { recursive: true });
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
            sessions.delete(item.id);
            if (error?.code === 'OUTSIDE_REPOSITORY') {
                response.writeHead(403, { 'content-type': 'text/plain' });
                response.end('Outside repository');
                return;
            }
            console.error('[dev:web] view error', error);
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
        if (managed) process.exit(1);
        process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
        activeServer = server;
        const actual = server.address().port;
        const base = `http://127.0.0.1:${actual}`;
        devBase = base;
        if (managed) process.send(actual);
        const target = initialView
            ? `${base}/view/${encodeURIComponent(initialView)}${option('file', '') ? `?file=${encodeURIComponent(option('file', ''))}` : ''}`
            : base;
        console.log(`[dev:web] ${base}`);
        console.log(`[dev:web] chooser: ${base}`);
        console.log(`[dev:web] view: ${target}`);
        openBrowser(target);
    });
}
if (managed) {
    process.on('message', ({ launchers }) => {
        const first = !extensionLaunchers;
        extensionLaunchers = launchers;
        if (first) start(preferPort);
    });
} else start(preferPort);
