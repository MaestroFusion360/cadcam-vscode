import type { DrawingRequest, RecipeLifecycleRequest, SceneRequest } from '../../types/protocol/requests';
import { record } from '../model';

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
