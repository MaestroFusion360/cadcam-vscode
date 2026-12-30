import { record } from '../core/model';

/** Replay native recipe prefixes, never mutate the original or the requested output. */
export function* recipeFrames(recipe: Record<string, unknown>, scene: boolean) {
    if (recipe.version !== 1) return;
    const actions = Array.isArray(recipe.actions) ? recipe.actions : [];
    const objects = scene && Array.isArray(recipe.objects) ? recipe.objects : [];
    const total = objects.length + actions.length;
    let index = 0;
    for (let count = 1; count <= objects.length; count++) {
        const body = objects[count - 1];
        yield {
            value: { ...recipe, objects: objects.slice(0, count), actions: [] },
            label: `${++index}/${total} ${record(body) ? String(body.name ?? '') : ''}`,
        };
    }
    for (let count = 1; count <= actions.length; count++) {
        const action = actions[count - 1];
        yield {
            value: { ...recipe, actions: actions.slice(0, count) },
            label: `${++index}/${total} ${record(action) ? String(action.op ?? '') : ''}`,
        };
    }
}
