import { record } from '../model';
import type {
    PreviewSelectionPick,
    PreviewSelectionPoint,
    PreviewWebviewRequest,
    PreviewExportData,
} from '../../types/protocol/preview';
export type * from '../../types/protocol/preview';

function positiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function optionalString(value: unknown) {
    return value === undefined || typeof value === 'string';
}

function optionalBoolean(value: unknown) {
    return value === undefined || typeof value === 'boolean';
}

function selectionPoint(value: unknown): value is PreviewSelectionPoint {
    return (
        record(value) &&
        typeof value.x === 'number' &&
        Number.isFinite(value.x) &&
        typeof value.y === 'number' &&
        Number.isFinite(value.y)
    );
}

function selectionPick(value: unknown): value is PreviewSelectionPick {
    if (!record(value)) return false;
    if (
        typeof value.x !== 'number' ||
        !Number.isFinite(value.x) ||
        typeof value.y !== 'number' ||
        !Number.isFinite(value.y)
    )
        return false;
    if (typeof value.handle !== 'string' || !/^[\dA-F]+$/i.test(value.handle)) return false;
    return (
        value.segment === undefined ||
        (typeof value.segment === 'number' && Number.isSafeInteger(value.segment) && value.segment >= 0)
    );
}

export function isSelectionPoint(value: unknown): value is PreviewSelectionPoint {
    return selectionPoint(value);
}

export function isSelectionPick(value: unknown): value is PreviewSelectionPick {
    return selectionPick(value);
}

function arrayBuffer(value: unknown, nonEmpty = false): value is ArrayBuffer {
    return value instanceof ArrayBuffer && (!nonEmpty || value.byteLength > 0);
}

function exportData(value: unknown, format: 'svg' | 'pdf' | 'txt'): value is PreviewExportData {
    if (!record(value)) return false;
    if (format === 'txt') return value.kind === 'text' && typeof value.text === 'string';
    if (!arrayBuffer(value.bytes, true)) return false;
    if (value.kind === 'svg') return format === 'svg' && !('widthMm' in value);
    return (
        value.kind === 'jpeg' &&
        typeof value.width === 'number' &&
        Number.isSafeInteger(value.width) &&
        value.width > 0 &&
        typeof value.height === 'number' &&
        Number.isSafeInteger(value.height) &&
        value.height > 0 &&
        (value.widthMm === undefined || (typeof value.widthMm === 'number' && Number.isFinite(value.widthMm))) &&
        (value.heightMm === undefined || (typeof value.heightMm === 'number' && Number.isFinite(value.heightMm)))
    );
}

/**
 * Runtime boundary for messages arriving from a preview webview.
 * Unknown or malformed messages are ignored instead of being destructured.
 */
export function previewWebviewRequest(value: unknown): value is PreviewWebviewRequest {
    if (!record(value)) return false;
    switch (value.type) {
        case 'load':
            return (
                positiveInteger(value.id) &&
                optionalString(value.language) &&
                optionalString(value.arcType) &&
                optionalString(value.kinematics)
            );
        case 'ready':
            return positiveInteger(value.id) && optionalBoolean(value.canSelect) && optionalString(value.error);
        case 'selection':
            return (
                positiveInteger(value.id) &&
                optionalBoolean(value.cancelled) &&
                optionalBoolean(value.unavailable) &&
                (value.points === undefined || (Array.isArray(value.points) && value.points.every(selectionPoint))) &&
                (value.picks === undefined || (Array.isArray(value.picks) && value.picks.every(selectionPick)))
            );
        case 'previewError':
            return typeof value.detail === 'string';
        case 'sourceText':
            return (value.id === undefined || positiveInteger(value.id)) && optionalBoolean(value.diagnostic);
        case 'kinematicsProfiles':
        case 'source':
            return true;
        case 'nativeState':
        case 'openNative':
            return positiveInteger(value.id) && optionalString(value.language);
        case 'export':
            return (
                positiveInteger(value.id) &&
                (value.format === 'svg' || value.format === 'pdf' || value.format === 'txt') &&
                typeof value.name === 'string' &&
                exportData(value.data, value.format)
            );
        case 'exportPdfDxf':
            return positiveInteger(value.id) && positiveInteger(value.page);
        case 'pickLine':
        case 'revealTraceLine':
            return positiveInteger(value.id) && positiveInteger(value.line);
        default:
            return false;
    }
}
