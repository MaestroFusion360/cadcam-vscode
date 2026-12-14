// @ts-check
/**
 * @template {{ type: string }} Inbound
 * @template {{ type: string }} Outbound
 * @template State
 * @returns {import('./messages.js').WebviewBridge<Inbound, Outbound, State>}
 */
export function createWebviewBridge() {
    /** @type {ReturnType<typeof acquireVsCodeApi<State>>} */
    const vscode = acquireVsCodeApi();
    return {
        post: (value) => vscode.postMessage(value),
        getState: () => vscode.getState(),
        setState: (value) => vscode.setState(value),
        onMessage(receive) {
            window.addEventListener('message', (/** @type {MessageEvent<Inbound>} */ { data }) => {
                if (typeof data?.type === 'string') receive(data);
            });
        },
    };
}
