/** Messages posted by the Commands sidebar webview. */
export type CommandViewRequest = { ready: true } | { command: string };

/** Messages posted by the extension host to the Commands sidebar webview. */
export type CommandViewMessage = { type: 'activeKind'; kind?: string; extension?: string };

export interface PointPickerPoint {
    x: number;
    y: number;
}

/** Messages posted by the point picker webview. */
export type PointPickerRequest = { type: 'cancel' } | { type: 'done'; points: PointPickerPoint[] };
