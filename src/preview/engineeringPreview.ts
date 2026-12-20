import { SelectionController, type PreviewSelection, type PreviewSelectionOptions } from './previewSelection';
import { previewWebviewRequest, type PreviewHostMessage } from './previewMessages';
import { drawingFontDirectories, drawingFontPaths, drawingFontUrls } from '../drawingFonts';
import { loadPreviewData, requestedLanguage, type PreviewDocument as Document } from './previewLoader';
import { TraceNavigation } from './traceNavigation';

import * as path from 'node:path';
import * as vscode from 'vscode';
import { settingsFor } from '../configuration';
import { listEgpKinematics } from '../egp';
import { t } from '../localization';
import { findMiniCadInstallationAsync } from '../minicadInstallation';
import { Settings, message } from '../model';
import { requireNew } from '../destinations';
import { convertPdfToDxf } from './pdfInspection';
import { resolvePreviewAssets } from './previewAssets';
import { savePreview } from './previewExport';
import { isOptionalPreview, isPreviewExtension, previewFormat } from './previewFormats';
import { launchPreview, resolvePreviewLaunch } from './previewLaunch';
import { previewHtml } from './previewHtml';

const viewType = 'cadcam.engineeringPreview';
const ncViewType = 'cadcam.engineeringNcPreview';
export function supportsEngineeringPreview(uri: vscode.Uri) {
    return uri.scheme === 'file' && isPreviewExtension(uri.fsPath);
}

function viewTypeFor(uri: vscode.Uri) {
    return isOptionalPreview(uri.fsPath) ? ncViewType : viewType;
}

function nativeApplication(document: Document) {
    if (document.format === 'nc') return 'egp' as const;
    if (document.format === 'drawing') return 'minicad' as const;
    return undefined;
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

export type {
    PreviewSelection,
    PreviewSelectionOptions,
    PreviewSelectionPoint,
    PreviewSelectionPick,
} from './previewSelection';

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
    readonly #selectionStates = new WeakMap<vscode.WebviewPanel, SelectionController>();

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
                if (item.visible) await item.webview.postMessage({ type: 'reload' } satisfies PreviewHostMessage);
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
        return state.select(options);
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
        const selection = new SelectionController(panel);
        panel.onDidDispose(() => {
            closed = true;
            controller?.abort();
            lifetime.abort();
            const panels = this.#panels.get(key);
            panels?.delete(panel);
            if (!panels?.size) this.#panels.delete(key);
            this.#selectionStates.delete(panel);
            selection.dispose();
        });
        const webview = panel.webview;
        const post = (data: PreviewHostMessage) => (closed ? undefined : webview.postMessage(data));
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
        const navigation =
            document.format === 'nc'
                ? new TraceNavigation(document.uri, (id, line) => {
                      void post({ type: 'highlightLine', id, line });
                  })
                : undefined;
        if (navigation) panel.onDidDispose(() => navigation.dispose());
        const listener = webview.onDidReceiveMessage(async (request: unknown) => {
            if (closed || !previewWebviewRequest(request)) return;
            try {
                this.requireTrust();
                switch (request.type) {
                    case 'ready':
                    case 'selection':
                        selection.receive(request);
                        return;
                    case 'exportPdfDxf':
                        if (document.format !== 'pdf' || request.id !== selection.loadId || !controller) return;
                        {
                            const { signal } = controller;
                            try {
                                await savePdfPageAsDxf(
                                    this.extension.fsPath,
                                    document.uri.fsPath,
                                    request.page,
                                    signal,
                                );
                            } catch (error) {
                                if (!signal.aborted) {
                                    void vscode.window.showErrorMessage(
                                        t('Could not export the preview: {0}', message(error)),
                                    );
                                }
                            } finally {
                                await post({ type: 'exportDxfDone', id: request.id });
                            }
                        }
                        return;
                    case 'export':
                        if (
                            request.id !== selection.loadId ||
                            (document.format === 'pdf' ? request.format !== 'txt' : request.format === 'txt')
                        )
                            return;
                        try {
                            await savePreview(document, request, request.format);
                        } catch (error) {
                            void vscode.window.showErrorMessage(t('Could not export the preview: {0}', message(error)));
                        } finally {
                            await post({ type: 'exportDone', id: request.id });
                        }
                        return;
                    case 'sourceText': {
                        if (document.format !== 'nc' || request.id === undefined) return;
                        let text: string | undefined;
                        try {
                            text = (await vscode.workspace.openTextDocument(document.uri)).getText();
                        } catch (error) {
                            this.output.appendLine(message(error));
                        }
                        await post({
                            type: 'sourceText',
                            id: request.id,
                            text,
                            diagnostic: request.diagnostic === true,
                        });
                        return;
                    }
                    case 'previewError':
                        this.output.appendLine(
                            `[${document.format}] ${document.uri.fsPath}\n${request.detail.slice(0, 4096)}`,
                        );
                        return;
                    case 'revealTraceLine':
                    case 'pickLine':
                        await navigation?.navigate(request.type, request.id, request.line);
                        return;
                    case 'source': {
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
                            throw new Error(
                                t('Could not open {0} with the system file association.', document.uri.fsPath),
                            );
                        }
                        return;
                    }
                    case 'nativeState': {
                        if (!nativeApp) return;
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
                        return;
                    }
                    case 'openNative': {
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
                        return;
                    }
                    case 'kinematicsProfiles': {
                        if (document.format !== 'nc') return;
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
                        return;
                    }
                    case 'load': {
                        navigation?.reset();
                        selection.load(request.id);
                        controller?.abort();
                        const active = new AbortController();
                        controller = active;
                        try {
                            const result = await loadPreviewData(document, webview, request, kinematicsProfiles, {
                                signal: active.signal,
                                log: (text) => this.output.append(text),
                            });
                            if (active.signal.aborted) return;
                            navigation?.activate(request.id, result.source);
                            await post({ type: 'data', id: request.id, ...result.data });
                        } catch (error) {
                            if (!active.signal.aborted) {
                                this.output.appendLine(message(error));
                                await post({ type: 'error', id: request.id, message: message(error) });
                            }
                        }
                        return;
                    }
                    default: {
                        const exhaustive: never = request;
                        return exhaustive;
                    }
                }
            } catch (error) {
                if (!closed) void vscode.window.showErrorMessage(message(error));
            }
        });
        panel.onDidChangeViewState(({ webviewPanel }) => {
            if (!webviewPanel.visible) {
                controller?.abort();
                selection.dismiss();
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
