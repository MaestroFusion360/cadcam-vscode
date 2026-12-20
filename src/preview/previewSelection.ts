import type * as vscode from 'vscode';
import { t } from '../localization';
import { isSelectionPick, isSelectionPoint, type PreviewSelectionMessage } from './previewMessages';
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

export class SelectionController {
    private pending?: PendingSelection;
    private ready?: { canSelect: boolean; error?: string };
    private closed = false;
    private sequence = 0;
    loadId?: unknown;
    constructor(private readonly panel: vscode.WebviewPanel) {}
    load(id: unknown) {
        this.loadId = id;
        this.ready = undefined;
    }
    dispose() {
        this.closed = true;
        this.pending?.complete(null);
    }
    dismiss() {
        if (this.pending) this.#dismiss(this.pending);
    }
    select(options: PreviewSelectionOptions): Promise<PreviewSelection | null | undefined> {
        if (this.closed) return Promise.resolve(null);
        this.dismiss();
        return new Promise((resolve, reject) => {
            const id = ++this.sequence;
            let timer: ReturnType<typeof setTimeout> | undefined = undefined;
            const pending: PendingSelection = {
                id,
                options,
                complete: (value) => {
                    if (timer) clearTimeout(timer);
                    if (this.pending !== pending) return;
                    this.pending = undefined;
                    resolve(value);
                },
                fail: (error) => {
                    if (timer) clearTimeout(timer);
                    if (this.pending !== pending) return;
                    this.pending = undefined;
                    reject(error);
                },
            };
            this.pending = pending;
            timer = setTimeout(() => this.#dismiss(pending), 120000);
            this.#sendSelection();
        });
    }

    // Drop a pending or retained selection and make sure its overlay is removed.
    #dismiss(pending: PendingSelection) {
        pending.complete(null);
        void this.panel.webview
            .postMessage({ type: 'selectionClear', id: pending.id })
            .then(undefined, () => undefined);
    }

    #sendSelection() {
        const { ready, pending } = this;
        if (!ready || !pending) return;
        if (ready.error) {
            pending.fail(new Error(ready.error));
        } else if (!ready.canSelect) {
            pending.complete(undefined);
        } else {
            void this.panel.webview.postMessage({ type: 'select', id: pending.id, ...pending.options }).then(
                (sent) => {
                    if (!sent) pending.complete(null);
                },
                (error) => pending.fail(error),
            );
        }
    }

    receive(request: PreviewSelectionMessage) {
        if (request.type === 'ready') {
            if (request.id !== this.loadId) return;
            this.ready = {
                canSelect: request.canSelect === true,
                error: typeof request.error === 'string' ? request.error : undefined,
            };
            this.#sendSelection();
            return;
        }
        const { pending } = this;
        if (!pending || request.id !== pending.id) return;
        if (request.cancelled === true) {
            pending.complete(null);
            return;
        }
        if (request.unavailable === true) {
            // A hidden editor can be recreated between reveal and message delivery.
            // Its next ready message will retry the same request.
            this.ready = undefined;
            return;
        }
        const release = () => {
            if (this.closed) return;
            void this.panel.webview
                .postMessage({ type: 'selectionClear', id: pending.id })
                .then(undefined, () => undefined);
        };
        const selection = pending.options;
        const { count, min = count || 1 } = selection;
        const invalid = () => {
            release();
            pending.fail(new Error(t('Geometry selection is not available for this preview.')));
        };
        if (selection.mode === 'points') {
            const points = request.points;
            if (
                !Array.isArray(points) ||
                points.length < min ||
                (count > 0 && points.length > count) ||
                !points.every(isSelectionPoint)
            ) {
                invalid();
                return;
            }
            pending.complete({ points, picks: [], release });
            return;
        }
        const picks = request.picks;
        if (
            !Array.isArray(picks) ||
            picks.length < min ||
            (count > 0 && picks.length > count) ||
            !picks.every(isSelectionPick)
        ) {
            invalid();
            return;
        }
        pending.complete({ points: [], picks, release });
    }
}
