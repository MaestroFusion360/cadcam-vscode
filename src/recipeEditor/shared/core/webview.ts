/**
 * @template {{ type: string }} Inbound
 * @template {{ type: string }} Outbound
 * @template State
 * @returns {import('./messages.js').WebviewBridge<Inbound, Outbound, State>}
 */
export function createWebviewBridge<
    Inbound extends { type: string },
    Outbound extends { type: string },
    State,
>(): import('./messages.js').WebviewBridge<Inbound, Outbound, State> {
    /** @type {ReturnType<typeof acquireVsCodeApi<State>>} */
    const vscode: ReturnType<typeof acquireVsCodeApi<State>> = acquireVsCodeApi();
    return {
        post: (value) => vscode.postMessage(value),
        getState: () => vscode.getState(),
        setState: (value) => vscode.setState(value),
        onMessage(receive) {
            window.addEventListener(
                'message',
                (/** @type {MessageEvent<Inbound>} */ { data }: MessageEvent<Inbound>) => {
                    if (typeof data?.type === 'string') receive(data);
                },
            );
        },
    };
}
