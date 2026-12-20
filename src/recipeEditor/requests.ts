import type {
    DrawingRequest,
    RecipeLifecycleRequest,
    SceneRequest,
} from '../../resources/recipe-editor/js/core/requests';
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
        default:
            return false;
    }
}

// Detailed geometry and picking validation happens inside the corresponding command.
export function sceneRequest(value: unknown): value is SceneRequest<DocumentFields, unknown> {
    if (!record(value)) return false;
    if (value.type === 'ready' || value.type === 'cancel') return recipeLifecycleRequest(value);
    if (value.type === 'save')
        return (
            (value.id === undefined ||
                (typeof value.id === 'number' && Number.isSafeInteger(value.id) && value.id > 0)) &&
            (value.base === undefined || typeof value.base === 'string') &&
            (value.document === undefined || record(value.document))
        );
    if (typeof value.id !== 'number' || !Number.isSafeInteger(value.id) || value.id <= 0) return false;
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
