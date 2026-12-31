import { CamSession, runCamStep, runCamExcel, runCamStock, type CamStep } from '../cam/camSession';
import { exportCam, camError } from '../cam/camExport';
import { readFile } from 'node:fs/promises';
import { readCncProject } from '../../minicad/zip';
import type { SceneWorkers } from '../../minicad/sceneWorkers';
import { SelectionController, type PreviewSelection, type PreviewSelectionOptions } from './previewSelection';
import { previewWebviewRequest, type PreviewHostMessage } from './previewMessages';
import { drawingFontDirectories, drawingFontPaths, drawingFontUrls } from './drawingFonts';
import { loadPreviewData, requestedLanguage, type PreviewDocument as Document } from './previewLoader';
import { TraceNavigation } from '../trace/traceNavigation';

import * as path from 'node:path';
import * as vscode from 'vscode';
import { settingsFor } from '../../config/configuration';
import { listEgpKinematics } from '../../egp/egp';
import { t } from '../../core/localization';
import { findMiniCadInstallationAsync } from '../../minicad/minicadInstallation';
import { Settings, message, record } from '../../core/model';
import { convertPdfToDxf } from '../pdf/pdfInspection';
import { resolvePreviewAssets } from './previewAssets';
import { savePreview } from './previewExport';
import { isOptionalPreview, isPreviewExtension, previewFormat } from './previewFormats';
import { launchPreview, resolvePreviewLaunch } from './previewLaunch';
import { previewHtml } from './previewHtml';
import { execute, rawJob } from '../../workflow/workflow';
import { ToolLibrary } from '../../technology/library';
import { toolLibraryDatabase } from '../../technology/toolLibraryDatabase';
import type { CamLibraryTool } from '../../../types/protocol/preview';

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
    readonly #cam = new Map<string, CamSession>();
    readonly #selectionStates = new WeakMap<vscode.WebviewPanel, SelectionController>();

    constructor(
        private readonly extension: vscode.Uri,
        private readonly requireTrust: () => void,
        private readonly output: vscode.OutputChannel,
        private readonly workers?: SceneWorkers,
    ) {}

    register() {
        const options = { supportsMultipleEditorsPerDocument: true };
        return vscode.Disposable.from(
            vscode.window.registerCustomEditorProvider(viewType, this, options),
            vscode.window.registerCustomEditorProvider(ncViewType, this, options),
        );
    }

    async #runMiniCad(args: string[], settings: Settings, signal: AbortSignal) {
        const result = await execute([rawJob('minicad', args, settings)], settings, {
            signal,
            log: (text) => this.output.append(text),
        });
        if (result.status === 'cancelled') throw new Error(t('Operation cancelled.'));
        if (result.status !== 'ok') throw new Error(result.error ?? 'MiniCAD command failed.');
        return result.steps.at(-1)?.report;
    }

    #camSession(uri: vscode.Uri, settings: () => Promise<Settings | undefined>) {
        const key = uri.toString();
        let session = this.#cam.get(key);
        if (!session) {
            const configured = async () => {
                const current = await settings();
                if (!current) throw new Error(t('Configure the MiniCAD desktop executable in CAD/CAM settings.'));
                return current;
            };
            const run = async (step: CamStep, signal: AbortSignal) => {
                const current = await configured();
                await runCamStep(
                    step,
                    async (query, abort) => this.workers?.get(current).request({ method: 'cam', ...query }, abort),
                    (args, abort) => this.#runMiniCad(args, current, abort),
                    signal,
                );
            };
            session = new CamSession(uri.fsPath, run, (data) => vscode.workspace.fs.writeFile(uri, data), {
                inspect: async (source, signal) => {
                    const current = await configured();
                    const report = await this.#runMiniCad(
                        ['cam', 'list', source, '--summary', '--json'],
                        current,
                        signal,
                    );
                    if (!record(report)) throw new Error(t('Invalid MiniCAD worker response.'));
                    return report;
                },
                excel: async (step, signal) => {
                    const current = await configured();
                    return runCamExcel(
                        step,
                        async (query, abort) =>
                            this.workers?.get(current).request({ method: 'cam-excel', ...query }, abort),
                        (args, abort) => this.#runMiniCad(args, current, abort),
                        signal,
                    );
                },
                stock: async (step, signal) => {
                    const { cam } = readCncProject(await readFile(step.source));
                    const project: unknown = JSON.parse(cam.toString('utf8'));
                    if (!record(project) || !record(project.setup) || project.setup.machine !== 'milling')
                        throw new Error(t('Stock removal requires a Milling Setup'));
                    const current = await configured();
                    return runCamStock(
                        step,
                        async (query, abort) =>
                            this.workers?.get(current).request({ method: 'cam-stock', ...query }, abort),
                        (args, abort) => this.#runMiniCad(args, current, abort),
                        signal,
                    );
                },
            });
            this.#cam.set(key, session);
        }
        return session;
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

    private async releaseCam(document: Document) {
        const key = document.uri.toString();
        const session = this.#cam.get(key);
        if (!session) return;
        if (session.state.unsaved) {
            const discard = t('Discard CAM changes');
            const answer = await vscode.window.showWarningMessage(
                t(
                    'Discard unsaved CAM changes to {0}? Cancel to reopen the project.',
                    path.basename(document.uri.fsPath),
                ),
                { modal: true },
                discard,
            );
            if (this.#panels.has(key) || this.#cam.get(key) !== session) return;
            if (answer !== discard) {
                await this.open(document.uri, document.settings);
                return;
            }
        }
        this.#cam.delete(key);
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
        const camRequests = new Map<number, AbortController>();
        // Last successfully displayed STL remainder of this panel, saved without recalculation.
        let lastStock: Uint8Array | undefined;
        panel.onDidDispose(() => {
            closed = true;
            controller?.abort();
            lifetime.abort();
            for (const operation of camRequests.values()) operation.abort();
            camRequests.clear();
            const panels = this.#panels.get(key);
            panels?.delete(panel);
            if (!panels?.size) {
                this.#panels.delete(key);
                void this.releaseCam(document).catch((error: unknown) =>
                    vscode.window.showErrorMessage(message(error)),
                );
            }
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
            if (closed) return;
            if (!previewWebviewRequest(request)) {
                if (record(request) && ['camAction', 'camExcel', 'camStock'].includes(String(request.type))) {
                    await post({
                        type: 'camIdle',
                        message: t('Invalid CAM request. Check the tool numbers and operation parameters.'),
                    });
                }
                return;
            }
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
                    case 'camRefresh':
                    case 'camPostprocess': {
                        if (path.extname(document.uri.fsPath).toLowerCase() !== '.cnc') return;
                        if (request.type === 'camRefresh') {
                            await post({ type: 'reload' });
                            return;
                        }
                        const session = this.#camSession(document.uri, getNativeSettings);
                        if (session.state.unsaved) {
                            await post({ type: 'camIdle', message: t('Save CAM changes before postprocessing.') });
                            return;
                        }
                        try {
                            await vscode.commands.executeCommand('cadcam.postprocess', document.uri);
                        } finally {
                            await post({ type: 'camIdle' });
                        }
                        return;
                    }
                    case 'camDraft':
                    case 'camAction': {
                        if (path.extname(document.uri.fsPath).toLowerCase() !== '.cnc') return;
                        const session = this.#camSession(document.uri, getNativeSettings);
                        session.setDraft(request.draft);
                        if (request.type === 'camDraft') return;
                        try {
                            await session.perform(request.action, request.ids, lifetime.signal);
                            await post({ type: 'reload' });
                        } catch (error) {
                            // Keep the draft and the panel as they are so the input can be corrected.
                            await post({ type: 'camIdle' });
                            throw new Error(camError(error));
                        }
                        return;
                    }
                    case 'camCancel':
                        camRequests.get(request.id)?.abort();
                        return;
                    case 'camSaveStock': {
                        if (path.extname(document.uri.fsPath).toLowerCase() !== '.cnc') return;
                        const base = { type: 'camSaveStockDone' as const, id: request.id };
                        try {
                            if (!lastStock?.byteLength)
                                throw new Error(t('Calculate stock again to save the STL model.'));
                            const destination = await vscode.window.showSaveDialog({
                                title: t('Save stock as STL'),
                                defaultUri: vscode.Uri.file(
                                    path.join(
                                        path.dirname(document.uri.fsPath),
                                        path.parse(document.uri.fsPath).name + '-stock.stl',
                                    ),
                                ),
                                filters: { STL: ['stl'] },
                            });
                            if (!destination) {
                                await post({ ...base, status: 'cancelled' });
                                return;
                            }
                            if (!destination.path.toLowerCase().endsWith('.stl'))
                                throw new Error(t('Choose an STL file.'));
                            await vscode.workspace.fs.writeFile(destination, lastStock);
                            await post({
                                ...base,
                                status: 'ok',
                                message: t('Remaining stock saved as STL.'),
                            });
                        } catch (error) {
                            await post({ ...base, status: 'error', message: message(error) });
                        }
                        return;
                    }
                    case 'camExcel':
                    case 'camStock': {
                        if (path.extname(document.uri.fsPath).toLowerCase() !== '.cnc') return;
                        const session = this.#camSession(document.uri, getNativeSettings);
                        session.setDraft(request.draft);
                        const camController = new AbortController();
                        camRequests.set(request.id, camController);
                        const signal = AbortSignal.any([lifetime.signal, camController.signal]);
                        const base = {
                            type: 'camResult' as const,
                            id: request.id,
                            action: request.type === 'camExcel' ? ('excel' as const) : ('stock' as const),
                        };
                        try {
                            const result = await session.exportDraft((copy) =>
                                exportCam(copy, document.uri, request, signal),
                            );
                            if (result.stock) lastStock = Uint8Array.from(new Uint8Array(result.stock.bytes));
                            await post({ ...base, ...result, camState: session.state });
                        } catch (error) {
                            const cancelled = signal.aborted;
                            await post({
                                ...base,
                                status: cancelled ? 'cancelled' : 'error',
                                message: cancelled ? t('Operation cancelled.') : camError(error),
                                camState: session.state,
                            });
                        } finally {
                            camRequests.delete(request.id);
                        }
                        return;
                    }
                    case 'traceTools': {
                        if (document.format !== 'nc') return;
                        try {
                            const settings = document.settings;
                            const library = new ToolLibrary(
                                (args) =>
                                    this.#runMiniCad(args, { ...settings, allowedRoots: undefined }, lifetime.signal),
                                toolLibraryDatabase(),
                            );
                            const { tools } = await library.list();
                            await post({ type: 'traceToolsResult', id: request.id, tools: tools as CamLibraryTool[] });
                        } catch (error) {
                            await post({ type: 'traceToolsResult', id: request.id, message: camError(error) });
                        }
                        return;
                    }
                    case 'camTools': {
                        if (path.extname(document.uri.fsPath).toLowerCase() !== '.cnc') return;
                        try {
                            const report = await this.#camSession(document.uri, getNativeSettings).inspect(
                                lifetime.signal,
                            );
                            const tools = [
                                ...(Array.isArray(report.tools) ? report.tools : []),
                                ...(Array.isArray(report.turning_tool_table) ? report.turning_tool_table : []),
                            ];
                            // Validate native records before reusing them as editable protocol data.
                            if (
                                !previewWebviewRequest({
                                    type: 'camDraft',
                                    draft: {
                                        operations: [],
                                        tools: tools.filter((tool) => !record(tool) || !tool.insert),
                                        turning_tools: tools.filter((tool) => record(tool) && tool.insert),
                                    },
                                })
                            )
                                throw new Error(t('Invalid MiniCAD worker response.'));
                            await post({ type: 'camToolsResult', id: request.id, tools });
                        } catch (error) {
                            await post({ type: 'camToolsResult', id: request.id, message: camError(error) });
                        }
                        return;
                    }
                    case 'camLibraryTool': {
                        if (path.extname(document.uri.fsPath).toLowerCase() !== '.cnc') return;
                        try {
                            const settings = await getNativeSettings();
                            if (!settings)
                                throw new Error(t('Configure the MiniCAD desktop executable in CAD/CAM settings.'));
                            const library = new ToolLibrary(
                                (args) => this.#runMiniCad(args, settings, lifetime.signal),
                                toolLibraryDatabase(),
                            );
                            const snapshot = await library.list();
                            const entries = snapshot.tools.filter((entry) => entry.kind === request.kind);
                            if (!entries.length) throw new Error(t('The tool library is empty'));
                            const items = entries.map((entry) => {
                                const tool = entry.tool;
                                const insert = record(tool.insert) ? tool.insert : undefined;
                                const name = typeof tool.name === 'string' ? tool.name : '';
                                const type = insert ? String(insert.shape ?? '') : String(tool.type ?? '');
                                const detail = insert
                                    ? `${type} · P${String(insert.orientation ?? '')}`
                                    : `Ø${String(tool.diameter ?? '')} · L${String(tool.length ?? '')}`;
                                return {
                                    label: `T${String(tool.number)} — ${name}`,
                                    description: type,
                                    detail,
                                    entry,
                                };
                            });
                            const picked = await vscode.window.showQuickPick(items, {
                                title: t('Tool Library'),
                                placeHolder: t('Select a tool from the library'),
                                matchOnDescription: true,
                                matchOnDetail: true,
                            });
                            if (!picked) {
                                await post({ type: 'camLibraryToolResult', id: request.id });
                                return;
                            }
                            const selected: CamLibraryTool = {
                                kind: picked.entry.kind,
                                key: picked.entry.key,
                                tool: picked.entry.tool as unknown as CamLibraryTool['tool'],
                            };
                            await post({ type: 'camLibraryToolResult', id: request.id, tool: selected });
                        } catch (error) {
                            await post({ type: 'camLibraryToolResult', id: request.id, message: camError(error) });
                        }
                        return;
                    }
                    case 'camLibrarySaveTool': {
                        if (path.extname(document.uri.fsPath).toLowerCase() !== '.cnc') return;
                        try {
                            const settings = await getNativeSettings();
                            if (!settings)
                                throw new Error(t('Configure the MiniCAD desktop executable in CAD/CAM settings.'));
                            const library = new ToolLibrary(
                                (args) => this.#runMiniCad(args, settings, lifetime.signal),
                                toolLibraryDatabase(),
                            );
                            await library.save(request.kind, request.tool);
                            await post({
                                type: 'camLibrarySaveToolResult',
                                id: request.id,
                                message: t('Saved to the tool library.'),
                            });
                        } catch (error) {
                            await post({ type: 'camLibrarySaveToolResult', id: request.id, message: camError(error) });
                        }
                        return;
                    }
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
                            const cam =
                                document.format === 'drawing' &&
                                path.extname(document.uri.fsPath).toLowerCase() === '.cnc'
                                    ? this.#camSession(document.uri, getNativeSettings)
                                    : undefined;
                            const camState = cam?.state;
                            const result = await loadPreviewData(
                                document,
                                webview,
                                request,
                                kinematicsProfiles,
                                {
                                    signal: active.signal,
                                    log: (text) => this.output.append(text),
                                },
                                cam,
                            );
                            if (active.signal.aborted) return;
                            navigation?.activate(request.id, result.source);
                            await post({ type: 'data', id: request.id, camState, ...result.data });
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
