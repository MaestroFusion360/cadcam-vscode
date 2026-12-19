import { drawingFontDirectories, drawingFontPaths, drawingFontUrls } from '../drawingFonts';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { settingsFor } from '../configuration';
import { listEgpKinematics, resolveEgpLanguage } from '../egp';
import { t } from '../localization';
import { findMiniCadInstallationAsync } from '../minicadInstallation';
import { Settings, message, record } from '../model';
import { requireNew } from '../destinations';
import { convertPdfToDxf } from './pdfInspection';
import { resolvePreviewAssets } from './previewAssets';
import { buildPdf } from './previewExport';
import { isOptionalPreview, isPreviewExtension, previewFormat, PreviewFormat } from './previewFormats';
import { launchPreview, PreviewLanguage, resolvePreviewLaunch } from './previewLaunch';
import { previewHtml } from './previewHtml';
import { checkCancelled, runProcess, RunContext } from '../processRunner';
import { previewTrace, traceLanguage } from './previewTrace';
import { readCncProject } from '../minicad/zip';

const viewType = 'cadcam.engineeringPreview';
const ncViewType = 'cadcam.engineeringNcPreview';
type Format = PreviewFormat;
type Language = PreviewLanguage;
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

async function loadPreview(
    document: Document & { format: 'nc' },
    language: Language,
    context: RunContext,
    { arcType, buffer, kinematics }: { arcType?: unknown; buffer?: string; kinematics?: string },
) {
    const file = document.uri.fsPath;
    const { settings } = document;
    const temporary = await mkdtemp(path.join(os.tmpdir(), 'cadcam-preview-'));
    try {
        const destination = path.join(temporary, 'trace.json');
        const launcher = settings.launchers.egp;
        const cwd = settings.workingDirectory;
        const input = buffer === undefined ? file : path.join(temporary, 'source' + path.extname(file));
        if (buffer !== undefined) await writeFile(input, buffer);
        const traceArgs = ['trace', input, '-o', destination];
        if (typeof arcType === 'string' && ['auto', 'ijk-relative', 'ijk-absolute', 'radius'].includes(arcType))
            traceArgs.push('--source-arc-type', arcType);
        if (kinematics) traceArgs.push('--kinematics', kinematics);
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
        const trace = previewTrace(report, turning);
        if (step.exitCode !== 0 && !trace.cutting.byteLength && !trace.rapid.byteLength && !trace.diagnostics.length) {
            throw new Error(t('EGP could not calculate the trajectory. See the CAD/CAM output.'));
        }
        const controller =
            record(report) && typeof report.source_dialect === 'string'
                ? controllers.get(report.source_dialect)
                : undefined;
        return {
            trace: {
                ...trace,
                complete: trace.complete && step.exitCode === 0,
                controller,
                language: resolved,
            },
        };
    } finally {
        await rm(temporary, { recursive: true, force: true, maxRetries: 3 });
    }
}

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

export async function savePdfPageAsDxf(extension: string, file: string, page: number, signal: AbortSignal) {
    const scaleFromInput = (value: string) => Number(value.trim().replace(',', '.'));
    const validScale = (value: string) => {
        const scale = scaleFromInput(value);
        return Number.isFinite(scale) && scale > 0;
    };
    const value = await vscode.window.showInputBox({
        title: t('Export DXF'),
        prompt: t('Enter the confirmed drawing scale (1 keeps the paper size).'),
        value: '1',
        validateInput: (input) => (validScale(input) ? undefined : t('Scale factor must be positive')),
    });
    if (value === undefined) return;
    signal.throwIfAborted();
    if (!validScale(value)) throw new Error(t('Scale factor must be positive'));
    const name = `${path.parse(file).name}${page === 1 ? '' : `-p${page}`}.dxf`;
    const destination = await vscode.window.showSaveDialog({
        title: t('Export DXF'),
        defaultUri: vscode.Uri.file(path.join(path.dirname(file), name)),
        filters: { DXF: ['dxf'] },
    });
    if (!destination) return;
    signal.throwIfAborted();
    if (destination.scheme !== 'file' || path.extname(destination.fsPath).toLowerCase() !== '.dxf') {
        throw new Error(t('Choose a new local DXF file.'));
    }
    await requireNew({ path: destination.fsPath, kind: 'file' });
    await convertPdfToDxf(
        extension,
        file,
        destination.fsPath,
        page,
        scaleFromInput(value),
        signal,
        vscode.workspace.getConfiguration('cadcam.pdf', vscode.Uri.file(file)).get<boolean>('gostStrokes', false),
        drawingFontPaths(vscode.Uri.file(extension), vscode.Uri.file(file)),
    );
    void vscode.window.showInformationMessage(t('Preview exported to {0}.', destination.fsPath));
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

type Opening = {
    panel: Promise<vscode.WebviewPanel>;
    resolve: (panel: vscode.WebviewPanel) => void;
    expired: boolean;
};

export class EngineeringPreview implements vscode.CustomReadonlyEditorProvider<Document> {
    readonly #queues = new Map<string, Promise<void>>();
    readonly #active = new Map<string, { settings?: Settings; opening?: Opening }>();
    readonly #panels = new Map<string, Set<vscode.WebviewPanel>>();
    readonly #opening = new Map<string, Opening>();
    readonly #owners = new WeakMap<Document, Opening>();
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
        return this.#open(uri, settings, viewColumn, refresh);
    }

    async #open(
        uri: vscode.Uri,
        settings: Settings | undefined,
        viewColumn: vscode.ViewColumn,
        refresh: boolean,
        opening?: Opening,
    ) {
        // VS Code only passes the URI to openCustomDocument. Keep the command's
        // slot until openWith settles, even if a selection waiter times out.
        const key = uri.toString();
        const previous = this.#queues.get(key);
        let release!: () => void;
        const slot = new Promise<void>((resolve) => {
            release = resolve;
        });
        this.#queues.set(key, slot);
        try {
            if (previous) await previous;
            if (opening?.expired) return;
            const existing = opening && this.#existingPanel(key);
            if (opening && existing) return opening.resolve(existing);
            this.#active.set(key, { settings, opening });
            await this.#executeOpen(uri, viewColumn, refresh);
        } finally {
            this.#active.delete(key);
            if (this.#queues.get(key) === slot) this.#queues.delete(key);
            release();
        }
    }

    async #executeOpen(uri: vscode.Uri, viewColumn: vscode.ViewColumn, refresh: boolean) {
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
        await vscode.commands.executeCommand('vscode.openWith', uri, viewTypeFor(uri), {
            viewColumn,
            preview: !refresh,
        });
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

    #existingPanel(key: string) {
        const panels = [...(this.#panels.get(key) ?? [])];
        return panels.find((panel) => panel.active) ?? panels.find((panel) => panel.visible) ?? panels.at(-1);
    }

    async #panel(uri: vscode.Uri) {
        const key = uri.toString();
        const existing = this.#existingPanel(key);
        if (existing) return existing;
        const opening = this.#opening.get(key);
        if (opening) return opening.panel;
        let resolvePanel!: (panel: vscode.WebviewPanel) => void;
        let timer: ReturnType<typeof setTimeout>;
        const ready = new Promise<vscode.WebviewPanel>((resolve) => {
            resolvePanel = resolve;
        });
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(t('Could not open the drawing preview.'))), 15000);
        });
        const attempt: Opening = { panel: ready, resolve: resolvePanel, expired: false };
        const command = Promise.resolve().then(() =>
            this.#open(uri, undefined, vscode.ViewColumn.Active, false, attempt),
        );
        attempt.panel = Promise.race([timeout, Promise.all([ready, command]).then(([panel]) => panel)]);
        this.#opening.set(key, attempt);
        try {
            return await attempt.panel;
        } catch (error) {
            attempt.expired = true;
            throw error;
        } finally {
            clearTimeout(timer!);
            if (this.#opening.get(key) === attempt) this.#opening.delete(key);
        }
    }

    async openCustomDocument(uri: vscode.Uri): Promise<Document> {
        this.requireTrust();
        if (!supportsEngineeringPreview(uri)) throw new Error(t('Unsupported preview file: {0}', uri.fsPath));
        const format = previewFormat(uri.fsPath);
        const request = this.#active.get(uri.toString());
        const settings = request?.settings;
        const document: Document =
            format === 'nc'
                ? { uri, dispose() {}, format, settings: settings ?? settingsFor(uri, false, {}) }
                : { uri, dispose() {}, format, settings };
        if (request?.opening) this.#owners.set(document, request.opening);
        return document;
    }

    async resolveCustomEditor(document: Document, panel: vscode.WebviewPanel, token: vscode.CancellationToken) {
        // Bind before the first await. A later selection may already have replaced this one.
        const owner = this.#owners.get(document);
        this.#owners.delete(document);
        let closed = false;
        let controller: AbortController | undefined;
        const lifetime = new AbortController();
        let kinematicsProfiles: string[] | undefined;
        let loadingKinematics = false;
        const key = document.uri.toString();
        const selection: SelectionState = {};
        panel.onDidDispose(() => {
            closed = true;
            controller?.abort();
            lifetime.abort();
            const panels = this.#panels.get(key);
            panels?.delete(panel);
            if (!panels?.size) this.#panels.delete(key);
            this.#selectionStates.delete(panel);
            selection.pending?.complete(null);
        });
        const webview = panel.webview;
        const post = (data: Record<string, unknown>) => (closed ? undefined : webview.postMessage(data));
        const preview = vscode.Uri.joinPath(this.extension, 'out', 'preview');
        const assetPath = await resolvePreviewAssets(this.extension.fsPath);
        if (closed || token.isCancellationRequested) return;
        if (!assetPath) throw new Error(t('Could not display the preview.'));
        const assets = vscode.Uri.file(assetPath);
        const pdf = vscode.Uri.joinPath(preview, 'pdfjs');
        const fonts = drawingFontDirectories(this.extension, document.uri);
        const documentRoot = vscode.Uri.file(path.dirname(document.uri.fsPath));
        webview.options = {
            enableScripts: true,
            localResourceRoots: [
                assets,
                ...(document.format === 'drawing' ? fonts : []),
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
        let tracedVersion: number | undefined;
        const matchesTrace = (source: vscode.TextDocument) =>
            tracedVersion === undefined ? !source.isDirty : source.version === tracedVersion;
        const cursor = vscode.window.onDidChangeTextEditorSelection((event) => {
            if (
                document.format === 'nc' &&
                event.textEditor.document.uri.toString() === document.uri.toString() &&
                matchesTrace(event.textEditor.document)
            ) {
                void post({ type: 'highlightLine', line: event.textEditor.selection.active.line + 1 });
            }
        });
        panel.onDidDispose(() => cursor.dispose());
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
                if (
                    request.type === 'exportPdfDxf' &&
                    document.format === 'pdf' &&
                    request.id === selection.loadId &&
                    typeof request.page === 'number' &&
                    Number.isSafeInteger(request.page) &&
                    request.page > 0 &&
                    controller
                ) {
                    const { signal } = controller;
                    try {
                        await savePdfPageAsDxf(this.extension.fsPath, document.uri.fsPath, request.page, signal);
                    } catch (error) {
                        if (!signal.aborted) {
                            void vscode.window.showErrorMessage(t('Could not export the preview: {0}', message(error)));
                        }
                    } finally {
                        await post({ type: 'exportDxfDone', id: request.id });
                    }
                } else if (
                    exportFormat &&
                    (document.format === 'pdf' ? exportFormat === 'txt' : exportFormat !== 'txt')
                ) {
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
                } else if (
                    request.type === 'revealTraceLine' &&
                    document.format === 'nc' &&
                    request.id === selection.loadId &&
                    typeof request.line === 'number' &&
                    Number.isSafeInteger(request.line) &&
                    request.line > 0
                ) {
                    for (const editor of vscode.window.visibleTextEditors) {
                        const source = editor.document;
                        if (source.uri.toString() === key && matchesTrace(source) && request.line <= source.lineCount) {
                            editor.revealRange(
                                source.lineAt(request.line - 1).range,
                                vscode.TextEditorRevealType.InCenter,
                            );
                        }
                    }
                } else if (
                    request.type === 'pickLine' &&
                    document.format === 'nc' &&
                    typeof request.line === 'number' &&
                    Number.isSafeInteger(request.line)
                ) {
                    const source = await vscode.workspace.openTextDocument(document.uri);
                    if (!matchesTrace(source) || request.line < 1 || request.line > source.lineCount) return;
                    const editor =
                        vscode.window.visibleTextEditors.find((e) => e.document === source) ??
                        (await vscode.window.showTextDocument(source, vscode.ViewColumn.Beside, true));
                    const range = source.lineAt(request.line - 1).range;
                    editor.selection = new vscode.Selection(range.start, range.end);
                    editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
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
                            signal: lifetime.signal,
                            log: (text) => this.output.append(text),
                        });
                    } catch (error) {
                        await post({
                            type: 'nativeError',
                            id: request.id,
                            message: message(error),
                        });
                    }
                } else if (request.type === 'kinematicsProfiles' && document.format === 'nc') {
                    if (loadingKinematics) return;
                    loadingKinematics = true;
                    try {
                        kinematicsProfiles ??= await listEgpKinematics(document.settings, {
                            signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(30000)]),
                            log: (text) => this.output.append(text),
                        });
                    } catch (error) {
                        if (!closed) this.output.appendLine(message(error));
                    } finally {
                        loadingKinematics = false;
                    }
                    await post({ type: 'kinematicsProfiles', profiles: kinematicsProfiles });
                } else if (request.type === 'load') {
                    selection.loadId = request.id;
                    selection.ready = undefined;
                    const kinematics =
                        typeof request.kinematics === 'string' && kinematicsProfiles?.includes(request.kinematics)
                            ? request.kinematics
                            : undefined;
                    const language = kinematics ? 'fanuc_mill' : requestedLanguage(request.language);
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
                        const source = vscode.workspace.textDocuments.find(
                            (doc) => doc.uri.toString() === document.uri.toString(),
                        );
                        const version = source?.version;
                        const content = await loadPreview(
                            document,
                            language,
                            {
                                signal: active.signal,
                                log: (text) => this.output.append(text),
                            },
                            {
                                arcType: request.arcType,
                                buffer: source?.isDirty ? source.getText() : undefined,
                                kinematics,
                            },
                        );
                        if (!active.signal.aborted) {
                            if (source && (source.isClosed || source.version !== version))
                                throw new Error(t('The program changed during analysis. Run again.'));
                            tracedVersion = version;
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
        const fontUrls = document.format === 'drawing' ? await drawingFontUrls(webview, fonts) : '';
        if (closed || token.isCancellationRequested) return;
        if (owner?.expired) {
            panel.dispose();
            return;
        }
        this.#selectionStates.set(panel, selection);
        const panels = this.#panels.get(key) ?? new Set();
        panels.add(panel);
        this.#panels.set(key, panels);
        webview.html = previewHtml(webview, assets, pdf, document, nativeApp, fontUrls);
        owner?.resolve(panel);
    }
}
