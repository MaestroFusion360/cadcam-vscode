import { record } from './model';

/** Messages posted by the Commands sidebar webview. */
export type CommandViewRequest = { ready: true } | { command: string };

/** Messages posted by the extension host to the Commands sidebar webview. */
export type CommandViewMessage = { type: 'activeKind'; kind?: string; extension?: string };

export function commandViewRequest(value: unknown): value is CommandViewRequest {
    if (!record(value)) return false;
    if (value.ready === true) return true;
    return typeof value.command === 'string' && value.command.length > 0;
}

export interface PointPickerPoint {
    x: number;
    y: number;
}

/** Messages posted by the point picker webview. */
export type PointPickerRequest = { type: 'cancel' } | { type: 'done'; points: PointPickerPoint[] };

export function pointPickerPoint(value: unknown): value is PointPickerPoint {
    return (
        record(value) &&
        typeof value.x === 'number' &&
        Number.isFinite(value.x) &&
        typeof value.y === 'number' &&
        Number.isFinite(value.y)
    );
}

export function pointPickerRequest(value: unknown): value is PointPickerRequest {
    if (!record(value)) return false;
    if (value.type === 'cancel') return true;
    return value.type === 'done' && Array.isArray(value.points) && value.points.every(pointPickerPoint);
}
