declare function acquireVsCodeApi<State = unknown>(): {
    postMessage(message: object): void;
    getState(): State | undefined;
    setState(state: State): State;
};
