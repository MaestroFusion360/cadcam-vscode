import type { NativePreviewController, SceneModel, SceneState } from '../types.js';
import type { Label, Status } from '../../types.js';
// Applies a transformation about the centre of the selected bodies.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {NativePreviewController} deps.nativePreview
 * @param {Status} deps.status
 */
export function createGroupTransform({
    state,
    L,
    model,
    nativePreview,
    status,
}: {
    state: SceneState;
    L: Label;
    model: SceneModel;
    nativePreview: NativePreviewController;
    status: Status;
}) {
    /**
     * @param {import("../types.js").SolidTransform} transform
     */
    return function applyGroupTransform(transform: import('../types.js').SolidTransform) {
        if (state.applyRequest || state.nativePreviewRequest) return;
        const { translate = [0, 0, 0], rotate = [], scale = 1, mirror } = transform;
        if (
            scale <= 0 ||
            !Number.isFinite(scale) ||
            rotate.some(([axis, angle]) => !['X', 'Y', 'Z'].includes(axis) || !Number.isFinite(angle))
        ) {
            status(L('Enter an axis and angle for every rotation and a positive scale.'), 'error');
            return;
        }
        if (!translate.some(Boolean) && !rotate.some(([, angle]) => angle % 360) && scale === 1 && !mirror) {
            status(L('Enter a group transformation.'), 'error');
            return;
        }
        const indices = model.selectedIndices();
        const selection = indices.map((index) => model.bodyName(state.objects[index]));
        if (selection.length < 2 || new Set(selection).size !== selection.length || selection.some((name) => !name)) {
            status(L('Select at least two bodies to transform.'), 'error');
            return;
        }
        // MiniCAD calculates the centre from actual bodies, not tessellated meshes.
        nativePreview.requestNativePreview({
            action: {
                op: 'group_transform',
                selection,
                transform: { ...transform, rotate: rotate.map(([axis, angle]) => [axis, angle % 360]) },
            },
        });
    };
}
