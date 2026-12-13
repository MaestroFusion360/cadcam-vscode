// Applies a transformation about the centre of the selected bodies.
export function createGroupTransform({ state, L, model, history, status }) {
    return function applyGroupTransform(transform) {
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
        const view = state.view3d;
        const bounds = view && new view.THREE.Box3();
        if (bounds) {
            const names = model.groupBodyNames(selection);
            for (const mesh of view.group.children) {
                if (names.has(mesh.name)) bounds.expandByObject(mesh, true);
            }
        }
        if (!bounds || bounds.isEmpty()) {
            status(L('The selected bodies are not available in the 3D view.'), 'error');
            return;
        }
        const pivot = bounds.getCenter(new view.THREE.Vector3()).toArray();
        const action = {
            op: 'group_transform',
            selection,
            pivot,
            transform: { ...transform, rotate: rotate.map(([axis, angle]) => [axis, angle % 360]) },
        };
        history.commit(() => state.actions.push(action), state.selected, null, indices);
        status(L('Group transformed.'), 'ok');
    };
}
