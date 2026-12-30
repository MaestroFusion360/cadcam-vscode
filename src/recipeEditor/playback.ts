import type { WebviewPanel } from 'vscode';
import { message } from '../core/model';
import { recipeLifecycleRequest } from './requests';

/** A dedicated read-only panel: never overwrite the user's editor or undo history. */
export async function playFrames(
    panel: WebviewPanel,
    html: string,
    init: Record<string, unknown>,
    signal: AbortSignal,
    produce: (emit: (frame: Record<string, unknown>) => Promise<void>, signal: AbortSignal) => Promise<void>,
) {
    const controller = new AbortController();
    const abort = AbortSignal.any([signal, controller.signal]);
    let pending: { id: number; complete: () => void } | undefined;
    let sequence = 0;
    const subscription = panel.webview.onDidReceiveMessage((request: unknown) => {
        if (!recipeLifecycleRequest(request)) return;
        if (request.type === 'cancel') panel.dispose();
        if (request.type === 'ready' && pending?.id === 0) pending.complete();
        if (request.type === 'live-rendered' && pending && request.id === pending.id) pending.complete();
    });
    const closed = panel.onDidDispose(() => {
        controller.abort();
        subscription.dispose();
    });
    const wait = (id: number, send: () => void | PromiseLike<boolean>) =>
        new Promise<void>((resolve, reject) => {
            const finish = (error?: unknown) => {
                clearTimeout(timer);
                abort.removeEventListener('abort', cancel);
                pending = undefined;
                if (error) reject(error);
                else resolve();
            };
            const cancel = () => finish(abort.reason);
            const timer = setTimeout(() => finish(new Error('Recipe preview did not respond.')), 15000);
            pending = { id, complete: () => finish() };
            abort.addEventListener('abort', cancel, { once: true });
            if (abort.aborted) cancel();
            else {
                try {
                    void Promise.resolve(send()).then(
                        (sent) => {
                            if (sent === false && pending?.id === id)
                                finish(new Error('Recipe preview is unavailable.'));
                        },
                        (error) => {
                            if (pending?.id === id) finish(error);
                        },
                    );
                } catch (error) {
                    finish(error);
                }
            }
        });
    const emit = async (frame: Record<string, unknown>) => {
        abort.throwIfAborted();
        const id = ++sequence;
        await wait(id, () => panel.webview.postMessage({ ...frame, liveFrame: id }));
    };
    try {
        await wait(0, () => {
            panel.webview.html = html;
        });
        await emit({ ...init, live: true });
        await produce(emit, abort);
    } catch (error) {
        if (signal.aborted) {
            if (!controller.signal.aborted) panel.dispose();
            signal.throwIfAborted();
        }
        if (!controller.signal.aborted) {
            // Errors in optional visualization do not change the actual command result.
            void Promise.resolve(panel.webview.postMessage({ type: 'live-error', message: message(error) })).catch(
                () => undefined,
            );
            throw error;
        }
    } finally {
        // Keep Close working after playback. Dispose subscriptions when the panel closes.
        if (controller.signal.aborted) closed.dispose();
    }
}
