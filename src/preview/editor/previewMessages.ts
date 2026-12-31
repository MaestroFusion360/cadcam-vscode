import { nativeInsertFields, nativeMillingFields } from '../../technology/library';
import { record } from '../../core/model';
import type {
    PreviewSelectionPick,
    PreviewSelectionPoint,
    PreviewWebviewRequest,
    PreviewExportData,
} from '../../../types/protocol/preview';
export type * from '../../../types/protocol/preview';

function positiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function optionalString(value: unknown) {
    return value === undefined || typeof value === 'string';
}

function optionalBoolean(value: unknown) {
    return value === undefined || typeof value === 'boolean';
}

function camParameters(value: unknown) {
    return (
        record(value) &&
        Object.keys(value).length > 0 &&
        Object.entries(value).every(([key, item]) => /^[a-zA-Z][\w]*$/.test(key) && camValue(item))
    );
}

function camOperation(value: unknown) {
    return (
        record(value) && typeof value.id === 'string' && /^[\w-]+$/.test(value.id) && camParameters(value.parameters)
    );
}

// Bound recursion and reject values JSON cannot transport. MiniCAD owns domain validation.
function camValue(value: unknown, depth = 0): boolean {
    if (depth > 8) return false;
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (Array.isArray(value)) return value.length <= 10000 && value.every((item) => camValue(item, depth + 1));
    return (
        record(value) &&
        Object.entries(value).every(
            ([key, item]) =>
                /^[a-zA-Z][\w]*$/.test(key) &&
                key !== 'constructor' &&
                key !== 'prototype' &&
                camValue(item, depth + 1),
        )
    );
}

// A project draft replaces whole records. Unknown fields have already passed
// camValue's bounded JSON checks. Library writes retain their narrower contract.
const toolFields = new Set([...nativeMillingFields, 'z', 'fz']);
const setupStrings = new Set(['name', 'comment', 'wcs', 'lcs', 'machine', 'laser_material', 'laser_thickness']);
function camTools(value: unknown, project = false) {
    return (
        Array.isArray(value) &&
        value.every(
            (tool) =>
                record(tool) &&
                camValue(tool) &&
                Number.isSafeInteger(tool.number) &&
                typeof tool.name === 'string' &&
                (tool.insert === undefined ||
                    (record(tool.insert) &&
                        Object.entries(tool.insert).every(([key, item]) =>
                            ['shape', 'application'].includes(key)
                                ? typeof item === 'string'
                                : typeof item === 'number' || (project && !nativeInsertFields.includes(key)),
                        ))) &&
                Object.entries(tool).every(
                    ([key, item]) =>
                        key === 'insert' ||
                        (project && !toolFields.has(key)) ||
                        (['name', 'type', 'spindle_direction'].includes(key)
                            ? typeof item === 'string'
                            : item === null || typeof item === 'number'),
                ),
        ) &&
        new Set(value.map((tool) => tool.number)).size === value.length
    );
}

function camSetup(value: unknown) {
    if (!record(value) || !camValue(value)) return false;
    return Object.entries(value).every(([key, item]) => {
        if (['stock', 'milling_cylinder', 'turning_stock'].includes(key))
            return (
                (key !== 'stock' && item === null) ||
                (Array.isArray(item) &&
                    item.length === (key === 'stock' ? 6 : key === 'milling_cylinder' ? 5 : 4) &&
                    item.every((number) => typeof number === 'number' && Number.isFinite(number)))
            );
        if (key === 'post_formats') return Array.isArray(item);
        if (key === 'laser_wcs_x' || key === 'laser_wcs_y') return typeof item === 'number';
        if (key === 'postprocessor') return item === null || typeof item === 'string';
        return !setupStrings.has(key) || typeof item === 'string';
    });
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

const camIds = (value: unknown): value is string[] =>
    Array.isArray(value) &&
    value.every((id) => typeof id === 'string' && /^[\w-]+$/.test(id)) &&
    new Set(value).size === value.length;

const camDraft = (value: unknown) =>
    record(value) &&
    Array.isArray(value.operations) &&
    value.operations.every(camOperation) &&
    new Set(value.operations.map((operation) => operation.id)).size === value.operations.length &&
    (value.order === undefined || (camIds(value.order) && value.order.length > 0)) &&
    (value.setup === undefined || camSetup(value.setup)) &&
    (value.tools === undefined || camTools(value.tools, true)) &&
    (value.turning_tools === undefined || camTools(value.turning_tools, true));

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
        case 'camRefresh':
        case 'camPostprocess':
            return true;
        case 'camDraft':
            return camDraft(value.draft);
        case 'camExcel':
            return positiveInteger(value.id) && camDraft(value.draft);
        case 'traceTools':
        case 'camTools':
            return positiveInteger(value.id);
        case 'camLibraryTool':
            return positiveInteger(value.id) && (value.kind === 'milling' || value.kind === 'turning');
        case 'camLibrarySaveTool':
            return (
                positiveInteger(value.id) &&
                (value.kind === 'milling' || value.kind === 'turning') &&
                record(value.tool) &&
                camTools([value.tool])
            );
        case 'camStock':
            return positiveInteger(value.id) && camIds(value.ids) && camDraft(value.draft);
        case 'camCancel':
            return positiveInteger(value.id);
        case 'camSaveStock':
            return positiveInteger(value.id);
        case 'camAction':
            return (
                ['regenerate', 'save', 'discard'].includes(String(value.action)) &&
                camIds(value.ids) &&
                (value.action !== 'regenerate' || value.ids.length > 0) &&
                camDraft(value.draft)
            );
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
