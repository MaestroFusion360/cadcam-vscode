import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { settingsFor } from '../configuration';
import { resolveEgpLanguage } from '../egp';
import { t } from '../localization';
import { findMiniCadInstallationAsync } from '../minicadInstallation';
import { Settings, message, record } from '../model';
import { buildPdf } from './previewExport';
import { isOptionalPreview, isPreviewExtension, previewFormat, PreviewFormat } from './previewFormats';
import { previewIcons } from './previewIcons';
import { launchPreview, resolvePreviewLaunch } from './previewLaunch';
import { checkCancelled, runProcess, RunContext } from '../processRunner';
import { previewTrace, traceLanguage } from './previewTrace';
import { readCncProject } from '../minicad/zip';

const viewType = 'cadcam.engineeringPreview';
const ncViewType = 'cadcam.engineeringNcPreview';
type Format = PreviewFormat;
type Language = 'auto' | 'fanuc_mill' | 'fanuc_turn';
type Document = vscode.CustomDocument &
    ({ format: Exclude<Format, 'nc'>; settings?: Settings } | { format: 'nc'; settings: Settings });
const controllers = new Map([
    ['fanuc', 'FANUC'],
    ['sinumerik', 'SINUMERIK'],
    ['heidenhain', 'HEIDENHAIN'],
]);

function requestedLanguage(value: unknown): Language {
    return value === 'fanuc_mill' || value === 'fanuc_turn' ? value : 'auto';
}

export function supportsEngineeringPreview(uri: vscode.Uri) {
    return uri.scheme === 'file' && isPreviewExtension(uri.fsPath);
}

function viewTypeFor(uri: vscode.Uri) {
    return isOptionalPreview(uri.fsPath) ? ncViewType : viewType;
}

async function loadPreview(document: Document & { format: 'nc' }, language: Language, context: RunContext) {
    const file = document.uri.fsPath;
    const { settings } = document;
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'cadcam-preview-'));
    try {
        const destination = path.join(temporary, 'trace.json');
        const launcher = settings.launchers.egp;
        const cwd = settings.workingDirectory;
        const traceArgs = ['trace', file, '-o', destination];
        const args =
            language === 'auto'
                ? await resolveEgpLanguage(traceArgs, launcher.cwd ?? cwd)
                : [...traceArgs, '--lang', language];
        const step = await runProcess(launcher, args, cwd, context).catch((error: unknown) => {
            if (error instanceof Error && record(error.cause) && error.cause.code === 'ENOENT') {
                context.log(`${error.message}\n`);
                throw new Error(t('Easy G-Code Plot CLI was not found. Configure its path in CAD/CAM settings.'));
            }
            throw error;
        });
        checkCancelled(context.signal);
        const data = await readFile(destination, { signal: context.signal }).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        let report: unknown = step.report;
        if (data) {
            try {
                report = JSON.parse(data.toString('utf8'));
            } catch (error) {
                context.log(`${message(error)}\n`);
                throw new Error(t('EGP did not return a valid JSON trace. See the CAD/CAM output.'));
            }
        }
        if (report === undefined) {
            throw new Error(t('EGP did not return a valid JSON trace. See the CAD/CAM output.'));
        }
        const explicit = args.indexOf('--lang');
        const resolved = explicit >= 0 ? args[explicit + 1] : traceLanguage(report);
        if (!resolved && record(report) && Array.isArray(report.motions) && report.motions.length) {
            throw new Error(t('Choose Milling or Turning to display the machining plane.'));
        }
        const turning = resolved === 'fanuc_turn';
        const { cutting, rapid, progress, diagnostics, diagnosticEntries, complete } = previewTrace(report, turning);
        if (step.exitCode !== 0 && !cutting.byteLength && !rapid.byteLength) {
            throw new Error(t('EGP could not calculate the trajectory. See the CAD/CAM output.'));
        }
        const controller =
            record(report) && typeof report.source_dialect === 'string'
                ? controllers.get(report.source_dialect)
                : undefined;
        return {
            trace: {
                cutting,
                rapid,
                progress,
                diagnostics,
                diagnosticEntries,
                complete: complete && step.exitCode === 0,
                controller,
                language: resolved,
            },
        };
    } finally {
        await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
}

type NativeApp = 'egp' | 'minicad';
function nativeApplication(document: Document) {
    if (document.format === 'nc') return 'egp' as const;
    if (document.format === 'drawing') return 'minicad' as const;
    return undefined;
}

function exportBytes(format: 'svg' | 'pdf' | 'txt', data: unknown, document: Document) {
    if (format === 'txt') {
        if (!record(data) || data.kind !== 'text' || typeof data.text !== 'string') {
            throw new Error(t('Invalid preview export data.'));
        }
        return Buffer.from(data.text, 'utf8');
    }
    if (!record(data) || !(data.bytes instanceof ArrayBuffer) || !data.bytes.byteLength) {
        throw new Error(t('Invalid preview export data.'));
    }
    const bytes = Buffer.from(data.bytes);
    if (format === 'svg' && data.kind === 'svg' && document.format === 'drawing') return bytes;
    const { width, height } = data;
    if (
        data.kind !== 'jpeg' ||
        typeof width !== 'number' ||
        typeof height !== 'number' ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        bytes[0] !== 0xff ||
        bytes[1] !== 0xd8
    ) {
        throw new Error(t('Invalid preview export data.'));
    }
    if (format === 'pdf') return buildPdf(bytes, width, height);
    return Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="data:image/jpeg;base64,${bytes.toString('base64')}"/></svg>`,
        'utf8',
    );
}

async function savePreview(document: Document, request: Record<string, unknown>, format: 'svg' | 'pdf' | 'txt') {
    const file = document.uri.fsPath;
    const name =
        typeof request.name === 'string' &&
        path.basename(request.name) === request.name &&
        path.extname(request.name) === `.${format}`
            ? request.name
            : `${path.parse(file).name}-preview.${format}`;
    const destination = await vscode.window.showSaveDialog({
        title: t('Save preview'),
        defaultUri: vscode.Uri.file(path.join(path.dirname(file), name)),
        filters: { [format.toUpperCase()]: [format] },
    });
    if (!destination) return;
    if (destination.scheme === 'file') {
        const [original, target] = await Promise.all([
            realpath(file),
            realpath(destination.fsPath).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error;
                return destination.fsPath;
            }),
        ]);
        if (path.relative(original, target) === '') throw new Error(t('Choose a different file for the export.'));
    }
    await vscode.workspace.fs.writeFile(destination, exportBytes(format, request.data, document));
    void vscode.window.showInformationMessage(t('Preview exported to {0}.', destination.fsPath));
}

function escape(value: string) {
    return value.replace(
        /[&<>"']/g,
        (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
    );
}

function previewHtml(
    panel: vscode.WebviewPanel,
    assets: vscode.Uri,
    pdf: vscode.Uri,
    document: Document,
    nativeApp?: NativeApp,
) {
    const { webview } = panel;
    const source = webview.cspSource;
    const uri = (name: string) => escape(webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString());
    const pdfUri = (name: string) => escape(webview.asWebviewUri(vscode.Uri.joinPath(pdf, name)).toString());
    const label = (text: string) => escape(t(text));
    const iconButton = (id: string, text: string, icon: keyof typeof previewIcons, disabled = false) =>
        `<button type="button" class="icon" id="${id}" aria-label="${label(text)}" title="${label(text)}"${disabled ? ' disabled' : ''}><svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">${previewIcons[icon].map((d) => `<path d="${d}"/>`).join('')}</svg></button>`;
    const { format } = document;
    // The DWG converter evaluates generated JavaScript inside its parser worker.
    const dwg = path.extname(document.uri.fsPath).toLowerCase() === '.dwg';
    const evaluation =
        dwg || format === 'step' ? "'unsafe-eval' 'wasm-unsafe-eval'" : format === 'pdf' ? "'wasm-unsafe-eval'" : '';
    // MLightCAD creates local style elements and sets styles on its controls at runtime.
    const styles = format === 'drawing' ? `${source} 'unsafe-inline'` : source;
    const canOpen = format === 'nc';
    const drawingArchive = format === 'drawing' && path.extname(document.uri.fsPath).toLowerCase() === '.cnc';
    const nativeLabel = nativeApp === 'egp' ? 'Open in EGP' : 'Open in MiniCAD';
    return `<!DOCTYPE html>
<html lang="${escape(vscode.env.language)}">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${source} ${evaluation}; style-src ${styles}; connect-src ${source} blob:; img-src ${source} blob: data:; font-src ${source} blob: data:; worker-src blob: ${source};">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="stylesheet" href="${uri('viewer.css')}">
    ${
        format === 'pdf'
            ? `<link rel="stylesheet" href="${pdfUri('pdf_viewer.css')}">
    <link rel="modulepreload" href="${pdfUri('pdf.min.mjs')}">
    <link rel="modulepreload" href="${pdfUri('pdf_viewer.mjs')}">
    <link rel="preload" as="fetch" href="${pdfUri('pdf.worker.min.mjs')}" crossorigin>`
            : ''
    }
</head>
<body data-format="${format}" data-pdf="${escape(webview.asWebviewUri(pdf).toString())}/"
    data-filename="${escape(path.parse(document.uri.fsPath).name)}" data-source-name="${escape(path.basename(document.uri.fsPath))}" data-can-open="${canOpen}" data-drawing-archive="${drawingArchive}"
    data-refresh="${label('Refresh')}" data-retry="${label('Retry')}" data-open-source="${label('Open Source')}"
    data-source-error="${label('Could not read the source file.')}" data-export-error="${label('Could not export the preview: {0}')}"
    data-view-cube="${label('View cube')}"
    data-loading="${label('Loading preview…')}" data-error="${label('Could not display the preview.')}"
    data-empty="${label('EGP reported no movement to display.')}" data-partial="${label('EGP returned an incomplete trajectory.')}"
    data-dxf-error="${label('Could not read the DXF drawing.')}" data-dwg-error="${label('Could not read the DWG drawing.')}"
    data-cnc-error="${label('Could not read drawing.dxf from the CNC project.')}"
    data-cam-empty="${label('This CNC project has no saved toolpaths.')}"
    data-cam-error="${label('Could not display the saved CNC toolpaths.')}"
    data-cam-partial="${label('CAM preview is incomplete or contains schematic drilling cycles.')}"
    data-step-error="${label('Could not read the STEP geometry.')}" data-stl-error="${label('Could not read the STL geometry.')}"
    data-pdf-empty="${label('The PDF contains no extractable text.')}"
    data-selection-error="${label('Geometry selection is not available for this preview.')}" data-select-geometry="${label('Select geometry')}"
    data-select-entity="${label('No drawable entity at this point.')}" data-add-point="${label('Add point')}"
    data-finish="${label('Finish')}" data-cancel="${label('Cancel')}" data-invalid-point="${label('Enter finite X and Y coordinates.')}"
    data-hide-errors="${label('Hide errors')}" data-show-errors="${label('Show errors')}">
    <header class="toolbar" aria-label="${label('Preview controls')}">
        <div class="group">
            ${iconButton('refresh', 'Refresh', 'refresh')}
            <button type="button" id="source"${canOpen ? '' : ' hidden'}>${label('Open Source')}</button>
            ${
                nativeApp
                    ? `<button type="button" id="open-native" disabled aria-label="${label(nativeLabel)}">${label(nativeLabel)}</button>`
                    : ''
            }
        </div>
        ${
            format === 'nc'
                ? `<div class="group">
            <button type="button" class="icon" id="diagnostics" aria-label="${label('Hide errors')}" title="${label('Hide errors')}" aria-pressed="true" hidden><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" x2="12" y1="8" y2="12"/><line x1="12" x2="12.01" y1="16" y2="16"/></svg></button>
            <select id="language" title="${label('Machining mode')}" aria-label="${label('Machining mode')}"><option value="auto">${label('Auto')}</option><option value="fanuc_mill">${label('Milling')}</option><option value="fanuc_turn">${label('Turning')}</option></select>
            <label class="rapid" title="${label('Rapid moves')}"><input type="checkbox" id="rapid" aria-label="${label('Rapid moves')}" checked>G0</label>
        </div>`
                : ''
        }
        ${format === 'step' || format === 'stl' ? `<div class="group view-controls">${iconButton('wireframe', 'Wireframe', 'wireframe', true)}</div>` : ''}
        ${format === 'drawing' ? `<details id="layers" class="layers" hidden><summary>${label('Layers')}</summary><div id="layer-list" class="layer-list"></div></details>` : ''}
        ${
            format === 'pdf'
                ? `<div id="pagination" class="group pagination" hidden>
            ${iconButton('previous', 'Previous page', 'previous')}
            <input id="page" type="number" min="1" step="1" inputmode="numeric" value="1" aria-label="${label('Page')}"><span id="pages"></span>
            ${iconButton('next', 'Next page', 'next')}
        </div>`
                : ''
        }
        ${
            format === 'pdf'
                ? `<div class="group exports">
            ${iconButton('export-txt', 'Export TXT', 'fileText', true)}
        </div>`
                : `<div class="group exports">
            ${iconButton('export-svg', 'Export SVG', 'svg', true)}
            ${iconButton('export-pdf', 'Export PDF', 'pdf', true)}
        </div>`
        }
        <div class="group zoom">
            ${
                drawingArchive
                    ? `<select id="plane" aria-label="${label('View plane')}" title="${label('View plane')}" disabled><option value="xy" selected>XY</option><option value="xz">XZ</option><option value="yz">YZ</option></select>`
                    : ''
            }
            ${iconButton('plus', 'Zoom in', 'plus')}
            ${iconButton('minus', 'Zoom out', 'minus')}
            ${iconButton('fit', 'Fit', 'fit')}
        </div>
    </header>
    <main id="viewport" aria-label="${label('Engineering preview')}"></main>
    <pre id="status" role="status">${label('Loading preview…')}</pre>
    ${
        format === 'nc' || drawingArchive
            ? `<div id="trace-controls" hidden>
        <input type="range" id="trace-position" min="0" step="1" aria-label="${label('Trajectory position')}" title="${label('Trajectory position')}">
        <output id="trace-count" for="trace-position"></output>
    </div>`
            : ''
    }
    <script type="module" src="${uri('viewer.js')}"></script>
</body>
</html>`;
}

export interface PreviewSelectionPoint {
    x: number;
    y: number;
}

export interface PreviewSelectionPick extends PreviewSelectionPoint {
    handle: string;
    segment?: number;
}

export interface PreviewSelection {
    points: PreviewSelectionPoint[];
    picks: PreviewSelectionPick[];
    release(): void;
}

export interface PreviewSelectionOptions {
    mode: 'points' | 'entities';
    title: string;
    count: number;
    min?: number;
    groups?: string[][];
    edges?: boolean;
    editable?: boolean;
    types?: readonly string[];
}

interface PendingSelection {
    id: number;
    options: PreviewSelectionOptions;
    complete(value: PreviewSelection | null | undefined): void;
    fail(error: unknown): void;
}

interface SelectionState {
    loadId?: unknown;
    ready?: { canSelect: boolean; error?: string };
    pending?: PendingSelection;
}

export class EngineeringPreview implements vscode.CustomReadonlyEditorProvider<Document> {
    readonly #settings = new Map<string, Settings>();
    readonly #panels = new Map<string, Set<vscode.WebviewPanel>>();
    readonly #opening = new Map<
        string,
        { panel: Promise<vscode.WebviewPanel>; resolve: (panel: vscode.WebviewPanel) => void }
    >();
    readonly #selectionStates = new WeakMap<vscode.WebviewPanel, SelectionState>();
    #selectionId = 0;

    constructor(
        private readonly extension: vscode.Uri,
        private readonly requireTrust: () => void,
        private readonly output: vscode.OutputChannel,
    ) {}

    register() {
        const options = { supportsMultipleEditorsPerDocument: true };
        return vscode.Disposable.from(
            vscode.window.registerCustomEditorProvider(viewType, this, options),
            vscode.window.registerCustomEditorProvider(ncViewType, this, options),
        );
    }

    async open(uri: vscode.Uri, settings?: Settings, viewColumn = vscode.ViewColumn.Active, refresh = false) {
        this.requireTrust();
        if (!supportsEngineeringPreview(uri)) {
            throw new Error(t('Unsupported preview file: {0}', uri.fsPath));
        }
        const panels = this.#panels.get(uri.toString());
        if (refresh && panels?.size) {
            const panel = [...panels].find((item) => item.visible) ?? [...panels][0];
            // Reveal before posting: a hidden custom editor may recreate its webview.
            panel.reveal(panel.viewColumn, true);
            for (const item of panels) {
                if (item.visible) await item.webview.postMessage({ type: 'reload' });
            }
            return;
        }
        if (settings) this.#settings.set(uri.toString(), settings);
        try {
            await vscode.commands.executeCommand('vscode.openWith', uri, viewTypeFor(uri), {
                viewColumn,
                preview: !refresh,
            });
        } finally {
            if (settings) this.#settings.delete(uri.toString());
        }
    }

    async select(uri: vscode.Uri, options: PreviewSelectionOptions): Promise<PreviewSelection | null | undefined> {
        const panel = await this.#panel(uri);
        const state = this.#selectionStates.get(panel);
        if (!state) return null;
        panel.reveal(panel.viewColumn);
        if (state.pending) this.#dismiss(panel, state.pending);
        return new Promise((resolve, reject) => {
            const id = ++this.#selectionId;
            let timer: ReturnType<typeof setTimeout> | undefined = undefined;
            const pending: PendingSelection = {
                id,
                options,
                complete(value) {
                    if (timer) clearTimeout(timer);
                    if (state.pending !== pending) return;
                    state.pending = undefined;
                    resolve(value);
                },
                fail(error) {
                    if (timer) clearTimeout(timer);
                    if (state.pending !== pending) return;
                    state.pending = undefined;
                    reject(error);
                },
            };
            state.pending = pending;
            timer = setTimeout(() => this.#dismiss(panel, pending), 120000);
            this.#sendSelection(panel, state);
        });
    }

    // Drop a pending or retained selection and make sure its overlay is removed.
    #dismiss(panel: vscode.WebviewPanel, pending: PendingSelection) {
        pending.complete(null);
        void panel.webview.postMessage({ type: 'selectionClear', id: pending.id }).then(undefined, () => undefined);
    }

    #sendSelection(panel: vscode.WebviewPanel, state: SelectionState) {
        const { ready, pending } = state;
        if (!ready || !pending) return;
        if (ready.error) {
            pending.fail(new Error(ready.error));
        } else if (!ready.canSelect) {
            pending.complete(undefined);
        } else {
            void panel.webview.postMessage({ type: 'select', id: pending.id, ...pending.options }).then(
                (sent) => {
                    if (!sent) pending.complete(null);
                },
                (error) => pending.fail(error),
            );
        }
    }

    async #panel(uri: vscode.Uri) {
        const key = uri.toString();
        const panels = [...(this.#panels.get(key) ?? [])];
        const existing = panels.find((panel) => panel.active) ?? panels.find((panel) => panel.visible) ?? panels.at(-1);
        if (existing) return existing;
        const opening = this.#opening.get(key);
        if (opening) return opening.panel;
        let resolvePanel!: (panel: vscode.WebviewPanel) => void;
        let timer: ReturnType<typeof setTimeout>;
        const panel = new Promise<vscode.WebviewPanel>((resolve, reject) => {
            resolvePanel = resolve;
            timer = setTimeout(() => reject(new Error(t('Could not open the drawing preview.'))), 15000);
        });
        this.#opening.set(key, { panel, resolve: resolvePanel });
        // The resolver and the open command can fail independently.
        try {
            const [opened] = await Promise.all([panel, this.open(uri)]);
            return opened;
        } finally {
            clearTimeout(timer!);
            this.#opening.delete(key);
        }
    }

    async openCustomDocument(uri: vscode.Uri): Promise<Document> {
        this.requireTrust();
        if (!supportsEngineeringPreview(uri)) throw new Error(t('Unsupported preview file: {0}', uri.fsPath));
        const format = previewFormat(uri.fsPath);
        const document = { uri, dispose() {} };
        const settings = this.#settings.get(uri.toString());
        if (format !== 'nc') return { ...document, format, settings };
        return { ...document, format, settings: settings ?? settingsFor(uri, false, {}) };
    }

    async resolveCustomEditor(document: Document, panel: vscode.WebviewPanel, token: vscode.CancellationToken) {
        let closed = false;
        let controller: AbortController | undefined;
        const key = document.uri.toString();
        const selection: SelectionState = {};
        panel.onDidDispose(() => {
            closed = true;
            controller?.abort();
            const panels = this.#panels.get(key);
            panels?.delete(panel);
            if (!panels?.size) this.#panels.delete(key);
            this.#selectionStates.delete(panel);
            selection.pending?.complete(null);
        });
        const webview = panel.webview;
        const post = (data: Record<string, unknown>) => (closed ? undefined : webview.postMessage(data));
        const preview = vscode.Uri.joinPath(this.extension, 'out', 'preview');
        const revision = await readFile(vscode.Uri.joinPath(preview, 'webview-revision').fsPath, 'utf8');
        if (closed || token.isCancellationRequested) return;
        if (!/^[a-f0-9]{16}$/.test(revision)) throw new Error(t('Could not display the preview.'));
        const assets = vscode.Uri.joinPath(preview, 'webview', revision);
        const pdf = vscode.Uri.joinPath(preview, 'pdfjs');
        const documentRoot = vscode.Uri.file(path.dirname(document.uri.fsPath));
        webview.options = {
            enableScripts: true,
            localResourceRoots: [
                assets,
                ...(document.format === 'pdf' ? [pdf] : []),
                ...(document.format === 'nc' ? [] : [documentRoot]),
            ],
        };
        const nativeApp = nativeApplication(document);
        // Availability is resolved after the preview is shown; it must never delay or block the document.
        let nativeSettings: Promise<Settings | undefined> | undefined;
        const getNativeSettings = () =>
            (nativeSettings ??= (async () => {
                if (!nativeApp) return undefined;
                try {
                    return document.settings ?? settingsFor(document.uri, false, await findMiniCadInstallationAsync());
                } catch (error) {
                    // A broken launcher setting must not prevent the preview itself from opening.
                    this.output.appendLine(message(error));
                    return undefined;
                }
            })());
        const listener = webview.onDidReceiveMessage(async (request: unknown) => {
            if (closed || !record(request)) return;
            try {
                this.requireTrust();
                if (request.type === 'ready') {
                    if (request.id !== selection.loadId) return;
                    selection.ready = {
                        canSelect: request.canSelect === true,
                        error: typeof request.error === 'string' ? request.error : undefined,
                    };
                    this.#sendSelection(panel, selection);
                    return;
                }
                if (request.type === 'selection') {
                    const { pending } = selection;
                    if (!pending || request.id !== pending.id) return;
                    if (request.cancelled === true) {
                        pending.complete(null);
                        return;
                    }
                    if (request.unavailable === true) {
                        // A hidden editor can be recreated between reveal and message delivery.
                        // Its next ready message will retry the same request.
                        selection.ready = undefined;
                        return;
                    }
                    const release = () => {
                        void post({ type: 'selectionClear', id: pending.id })?.then(undefined, () => undefined);
                    };
                    const validPoint = (value: unknown) =>
                        record(value) && Number.isFinite(value.x) && Number.isFinite(value.y);
                    const { points, picks } = request;
                    const values = pending.options.mode === 'points' ? points : picks;
                    const { count, min = count || 1 } = pending.options;
                    if (
                        !Array.isArray(values) ||
                        values.length < min ||
                        (count > 0 && values.length > count) ||
                        !values.every(
                            (value) =>
                                validPoint(value) &&
                                (pending.options.mode === 'points' ||
                                    (typeof value.handle === 'string' &&
                                        /^[\dA-F]+$/i.test(value.handle) &&
                                        (value.segment === undefined ||
                                            (Number.isSafeInteger(value.segment) && value.segment >= 0)))),
                        )
                    ) {
                        release();
                        pending.fail(new Error(t('Geometry selection is not available for this preview.')));
                        return;
                    }
                    pending.complete({
                        points: pending.options.mode === 'points' ? values : [],
                        picks: pending.options.mode === 'entities' ? values : [],
                        release,
                    });
                    return;
                }
                const exportFormat: 'svg' | 'pdf' | 'txt' | undefined =
                    request.type === 'export' &&
                    (request.format === 'svg' || request.format === 'pdf' || request.format === 'txt')
                        ? request.format
                        : undefined;
                if (exportFormat && (document.format === 'pdf' ? exportFormat === 'txt' : exportFormat !== 'txt')) {
                    try {
                        await savePreview(document, request, exportFormat);
                    } catch (error) {
                        void vscode.window.showErrorMessage(t('Could not export the preview: {0}', message(error)));
                    } finally {
                        await post({ type: 'exportDone', id: request.id });
                    }
                } else if (request.type === 'sourceText' && document.format === 'nc') {
                    let text: string | undefined;
                    try {
                        text = (await vscode.workspace.openTextDocument(document.uri)).getText();
                    } catch (error) {
                        this.output.appendLine(message(error));
                    }
                    await post({ type: 'sourceText', id: request.id, text, diagnostic: request.diagnostic === true });
                } else if (request.type === 'previewError' && typeof request.detail === 'string') {
                    this.output.appendLine(
                        `[${document.format}] ${document.uri.fsPath}\n${request.detail.slice(0, 4096)}`,
                    );
                } else if (request.type === 'source') {
                    const extension = path.extname(document.uri.fsPath).toLowerCase();
                    if (document.format === 'nc' || extension === '.dxf') {
                        await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default', {
                            viewColumn: vscode.ViewColumn.Beside,
                        });
                    } else if (extension === '.dwg') {
                        if (!(await vscode.env.openExternal(document.uri))) {
                            throw new Error(
                                t('Could not open {0} with the system file association.', document.uri.fsPath),
                            );
                        }
                    } else if (document.format !== 'drawing' && !(await vscode.env.openExternal(document.uri))) {
                        throw new Error(t('Could not open {0} with the system file association.', document.uri.fsPath));
                    }
                } else if (request.type === 'nativeState' && nativeApp) {
                    const settings = await getNativeSettings();
                    if (!settings) return;
                    const error = await resolvePreviewLaunch(
                        nativeApp,
                        document.uri.fsPath,
                        requestedLanguage(request.language),
                        settings,
                    )
                        .then((value) => (typeof value === 'string' ? value : undefined))
                        .catch(message);
                    await post({
                        type: 'nativeState',
                        id: request.id,
                        available: !error,
                        message: error,
                    });
                } else if (request.type === 'openNative') {
                    const settings = await getNativeSettings();
                    if (!settings || !nativeApp) return;
                    const language = requestedLanguage(request.language);
                    const resolved = await resolvePreviewLaunch(nativeApp, document.uri.fsPath, language, settings);
                    if (typeof resolved === 'string') {
                        await post({
                            type: 'nativeState',
                            id: request.id,
                            available: false,
                            message: resolved,
                        });
                        void vscode.window.showErrorMessage(resolved);
                        return;
                    }
                    try {
                        await launchPreview(resolved, settings, {
                            signal: new AbortController().signal,
                            log: (text) => this.output.append(text),
                        });
                    } catch (error) {
                        await post({
                            type: 'nativeError',
                            id: request.id,
                            message: message(error),
                        });
                    }
                } else if (request.type === 'load') {
                    selection.loadId = request.id;
                    selection.ready = undefined;
                    const language = requestedLanguage(request.language);
                    controller?.abort();
                    const active = new AbortController();
                    controller = active;
                    try {
                        if (document.format !== 'nc') {
                            if (
                                document.format === 'drawing' &&
                                path.extname(document.uri.fsPath).toLowerCase() === '.cnc'
                            ) {
                                const { drawing, cam } = readCncProject(
                                    await readFile(document.uri.fsPath, { signal: active.signal }),
                                );
                                if (!active.signal.aborted) {
                                    await post({
                                        type: 'data',
                                        id: request.id,
                                        project: {
                                            drawing: Uint8Array.from(drawing).buffer,
                                            cam: Uint8Array.from(cam).buffer,
                                        },
                                    });
                                }
                                return;
                            }
                            if (!active.signal.aborted) {
                                await post({
                                    type: 'data',
                                    id: request.id,
                                    url: webview
                                        .asWebviewUri(document.uri)
                                        .with({ query: `v=${Date.now()}` })
                                        .toString(),
                                });
                            }
                            return;
                        }
                        const content = await loadPreview(document, language, {
                            signal: active.signal,
                            log: (text) => this.output.append(text),
                        });
                        if (!active.signal.aborted) {
                            await post({
                                type: 'data',
                                id: request.id,
                                trace: content.trace,
                            });
                        }
                    } catch (error) {
                        if (!active.signal.aborted) {
                            this.output.appendLine(message(error));
                            await post({ type: 'error', id: request.id, message: message(error) });
                        }
                    }
                }
            } catch (error) {
                if (!closed) void vscode.window.showErrorMessage(message(error));
            }
        });
        panel.onDidChangeViewState(({ webviewPanel }) => {
            if (!webviewPanel.visible) {
                controller?.abort();
                if (selection.pending) this.#dismiss(panel, selection.pending);
            }
        });
        panel.onDidDispose(() => listener.dispose());
        this.#selectionStates.set(panel, selection);
        const panels = this.#panels.get(key) ?? new Set();
        panels.add(panel);
        this.#panels.set(key, panels);
        webview.html = previewHtml(panel, assets, pdf, document, nativeApp);
        this.#opening.get(key)?.resolve(panel);
    }
}
