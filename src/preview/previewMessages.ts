import { record } from '../model';
import type { PreviewSelectionOptions, PreviewSelectionPick, PreviewSelectionPoint } from './previewSelection';

/** Binary trajectory buffers and tabular metadata produced for the NC viewer. */
export interface PreviewTrace {
    cutting: ArrayBuffer;
    rapid: ArrayBuffer;
    progress: ArrayBuffer;
    lines: ArrayBuffer;
    toolIndices: ArrayBuffer;
    motionValues: ArrayBuffer;
    tools: string[];
    turningAxes: boolean;
    diagnostics: string[];
    diagnosticEntries: { line?: number; message: string }[];
    complete: boolean;
    controller?: string;
    language?: string;
}

/** Data sent from the host in answer to a `load` request. */
export type PreviewLoadData =
    { url: string } | { project: { drawing: ArrayBuffer; cam: ArrayBuffer } } | { trace: PreviewTrace };

export type PreviewExportData =
    | { kind: 'text'; text: string }
    | { kind: 'svg'; bytes: ArrayBuffer }
    | { kind: 'jpeg'; bytes: ArrayBuffer; width: number; height: number; widthMm?: number; heightMm?: number };

/**
 * Messages posted by the preview webview to the extension host.
 * Keep this the single source of truth for both sides of the channel.
 */
export type PreviewWebviewRequest =
    | {
          type: 'load';
          id: number;
          language?: string;
          arcType?: string;
          kinematics?: string;
      }
    | { type: 'ready'; id: number; canSelect?: boolean; error?: string }
    | {
          type: 'selection';
          id: number;
          cancelled?: boolean;
          unavailable?: boolean;
          points?: PreviewSelectionPoint[];
          picks?: PreviewSelectionPick[];
      }
    | { type: 'previewError'; detail: string }
    | { type: 'sourceText'; id?: number; diagnostic?: boolean }
    | { type: 'kinematicsProfiles' }
    | { type: 'nativeState'; id: number; language?: string }
    | {
          type: 'export';
          id: number;
          format: 'svg' | 'pdf' | 'txt';
          name: string;
          data: PreviewExportData;
      }
    | { type: 'source' }
    | { type: 'openNative'; id: number; language?: string }
    | { type: 'exportPdfDxf'; id: number; page: number }
    | { type: 'pickLine' | 'revealTraceLine'; id: number; line: number };

/** Messages posted by the extension host to the preview webview. */
export type PreviewHostMessage =
    | { type: 'reload' }
    | { type: 'highlightLine'; id: number; line: number }
    | ({ type: 'select'; id: number } & PreviewSelectionOptions)
    | { type: 'selectionClear'; id: number }
    | { type: 'exportDone'; id: number }
    | { type: 'exportDxfDone'; id: number }
    | { type: 'kinematicsProfiles'; profiles?: string[] }
    | { type: 'nativeState'; id: number; available: boolean; message?: string }
    | { type: 'nativeError'; id: number; message: string }
    | { type: 'sourceText'; id?: number; text?: string; diagnostic?: boolean }
    | { type: 'error'; id: number; message: string }
    | ({ type: 'data'; id: number } & PreviewLoadData);

export type PreviewLoadRequest = Extract<PreviewWebviewRequest, { type: 'load' }>;
export type PreviewExportRequest = Extract<PreviewWebviewRequest, { type: 'export' }>;
export type PreviewSelectionMessage = Extract<PreviewWebviewRequest, { type: 'ready' | 'selection' }>;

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
