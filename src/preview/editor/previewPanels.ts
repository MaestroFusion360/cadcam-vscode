import * as vscode from 'vscode';
import { settingsFor } from '../../config/configuration';
import { t } from '../../core/localization';
import { previewViewType, isPreviewExtension, previewFormat } from './previewFormats';
import type { Settings } from '../../core/model';
import type { PreviewDocument as Document } from './previewLoader';
import type { PreviewHostMessage } from './previewMessages';
import type { SelectionController, PreviewSelectionOptions, PreviewSelection } from './previewSelection';

export function supportsEngineeringPreview(uri: vscode.Uri) {
    return uri.scheme === 'file' && isPreviewExtension(uri.fsPath);
}

type Opening = {
    panel: Promise<vscode.WebviewPanel>;
    resolve: (panel: vscode.WebviewPanel) => void;
    expired: boolean;
};

export class PreviewPanels {
    constructor(private readonly requireTrust: () => void) {}
    readonly #queues = new Map<string, Promise<void>>();
    readonly #active = new Map<string, { settings?: Settings; opening?: Opening }>();
    readonly #panels = new Map<string, Set<vscode.WebviewPanel>>();
    readonly #opening = new Map<string, Opening>();
    readonly #owners = new WeakMap<Document, Opening>();
    readonly #selectionStates = new WeakMap<vscode.WebviewPanel, SelectionController>();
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
        await vscode.commands.executeCommand('vscode.openWith', uri, previewViewType(uri.fsPath), {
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

    has(key: string) {
        return this.#panels.has(key);
    }

    takeOwner(document: Document) {
        // Bind before the first await. A later selection may already have replaced this one.
        const owner = this.#owners.get(document);
        this.#owners.delete(document);
        return owner;
    }

    attach(key: string, panel: vscode.WebviewPanel, selection: SelectionController) {
        this.#selectionStates.set(panel, selection);
        const panels = this.#panels.get(key) ?? new Set();
        panels.add(panel);
        this.#panels.set(key, panels);
    }

    detach(key: string, panel: vscode.WebviewPanel) {
        this.#selectionStates.delete(panel);
        const panels = this.#panels.get(key);
        panels?.delete(panel);
        if (panels?.size) return false;
        this.#panels.delete(key);
        return true;
    }
}
