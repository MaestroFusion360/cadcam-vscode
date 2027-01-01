import type { DrawingRequest, RecipeLifecycleRequest, SceneRequest } from '../../types/protocol/requests';
import { record } from '../core/model';

export function recipeLifecycleRequest(value: unknown): value is RecipeLifecycleRequest {
    if (!record(value)) return false;
    switch (value.type) {
        case 'ready':
            return true;
        case 'cancel':
            return value.dirty === undefined || typeof value.dirty === 'boolean';
        case 'live-rendered':
            return typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0;
        default:
            return false;
    }
}

type DocumentFields = Record<string, unknown>;
export function drawingRequest(value: unknown): value is DrawingRequest<DocumentFields> {
    if (!record(value)) return false;
    switch (value.type) {
        case 'ready':
        case 'cancel':
            return recipeLifecycleRequest(value);
        case 'agent-built':
            return typeof value.error === 'string' || (typeof value.dxf === 'string' && record(value.report));
        case 'opened':
            return typeof value.documentSource === 'string';
        case 'new':
        case 'open':
            return typeof value.dirty === 'boolean';
        case 'apply':
            return typeof value.dxf === 'string';
        case 'save':
            return record(value.document);
        case 'save-dxf':
            return typeof value.dxf === 'string';
        case 'paste-properties':
            return typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0;
        case 'copy-properties': {
            const p = value.properties;
            return (
                record(p) &&
                typeof p.layer === 'string' &&
                p.layer.length <= 255 &&
                !/[<>/\\":;?*|=]/.test(p.layer) &&
                record(p.layerStyle) &&
                typeof p.layerStyle.color === 'string' &&
                /^#[0-9a-f]{6}$/i.test(p.layerStyle.color) &&
                typeof p.layerStyle.visible === 'boolean' &&
                typeof p.layerStyle.locked === 'boolean' &&
                Array.isArray(p.tags) &&
                p.tags.length <= 9 &&
                p.tags.every(
                    (tag) =>
                        Array.isArray(tag) &&
                        tag.length === 2 &&
                        [6, 39, 48, 60, 62, 370, 420, 430, 440].includes(tag[0]) &&
                        typeof tag[1] === 'string' &&
                        tag[1].length <= 255 &&
                        !/[\r\n]/.test(tag[1]),
                ) &&
                (p.linetype === undefined ||
                    (Array.isArray(p.linetype) &&
                        p.linetype.length <= 2048 &&
                        p.linetype.every(
                            (tag) =>
                                Array.isArray(tag) &&
                                tag.length === 2 &&
                                [2, 3, 40, 44, 45, 46, 49, 50, 70, 72, 73, 74, 75, 9].includes(tag[0]) &&
                                typeof tag[1] === 'string' &&
                                !/[\r\n]/.test(tag[1]),
                        )))
            );
        }
        default:
            return false;
    }
}

// Detailed geometry and picking validation happens inside the corresponding command.
export function sceneRequest(value: unknown): value is SceneRequest<DocumentFields, unknown> {
    if (!record(value)) return false;
    const validId = typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0;
    switch (value.type) {
        case 'ready':
        case 'cancel':
            return recipeLifecycleRequest(value);
        case 'save':
            return (
                (value.id === undefined || validId) &&
                (value.base === undefined || typeof value.base === 'string') &&
                (value.document === undefined || record(value.document))
            );
        default:
            if (!validId) return false;
    }
    switch (value.type) {
        case 'open':
        case 'import-model':
        case 'confirm-apply':
        case 'reject-apply':
            return true;
        case 'topology':
            return (
                record(value.document) &&
                typeof value.base === 'string' &&
                typeof value.object === 'string' &&
                ['vertex', 'edge', 'face'].some((kind) => kind === value.kind)
            );
        case 'apply':
        case 'export-step':
        case 'native-preview':
            return (
                record(value.document) &&
                typeof value.base === 'string' &&
                (value.worldPivot === undefined || typeof value.worldPivot === 'boolean')
            );
        default:
            return false;
    }
}
