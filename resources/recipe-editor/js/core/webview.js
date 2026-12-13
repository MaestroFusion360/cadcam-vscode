/* global acquireVsCodeApi */

export function createWebviewBridge() {
    const vscode = acquireVsCodeApi();
    return {
        post: (value) => vscode.postMessage(value),
        getState: () => vscode.getState(),
        setState: (value) => vscode.setState(value),
        onMessage(receive) {
            window.addEventListener('message', ({ data }) => {
                if (typeof data?.type === 'string') receive(data);
            });
        },
    };
}
