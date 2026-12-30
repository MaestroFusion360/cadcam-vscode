import { record } from '../core/model';

import type { CommandViewRequest, PointPickerPoint, PointPickerRequest } from '../../types/protocol/webview';
export type * from '../../types/protocol/webview';

export function commandViewRequest(value: unknown): value is CommandViewRequest {
    if (!record(value)) return false;
    if (value.ready === true) return true;
    return typeof value.command === 'string' && value.command.length > 0;
}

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
    switch (value.type) {
        case 'cancel':
            return true;
        case 'done':
            return Array.isArray(value.points) && value.points.every(pointPickerPoint);
        default:
            return false;
    }
}
