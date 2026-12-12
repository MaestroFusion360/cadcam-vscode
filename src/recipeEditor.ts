import type { Uri } from 'vscode';
import type { RunResult } from './model';
import { EditDrawingOptions, InspectDrawingOptions, openDrawingEditor } from './recipeEditor/drawing';
import { openSceneEditor, SceneEditorHost, SceneEditorResult } from './recipeEditor/scene';

type SceneOptions = { mode: 'scene' };

export interface RecipeEditor {
    (options: SceneOptions): Promise<SceneEditorResult | null>;
    (options: InspectDrawingOptions): Promise<undefined>;
    (options: EditDrawingOptions): Promise<RunResult | undefined>;
}

export function createRecipeEditor(extension: Uri, host: SceneEditorHost): RecipeEditor {
    function openRecipeEditor(options: SceneOptions): Promise<SceneEditorResult | null>;
    function openRecipeEditor(options: InspectDrawingOptions): Promise<undefined>;
    function openRecipeEditor(options: EditDrawingOptions): Promise<RunResult | undefined>;
    async function openRecipeEditor(options: SceneOptions | InspectDrawingOptions | EditDrawingOptions) {
        if (options.mode === 'scene') return openSceneEditor(extension, host);
        if (options.mode === 'inspect') {
            await openDrawingEditor(extension, options);
            return undefined;
        }
        return openDrawingEditor(extension, options);
    }
    return openRecipeEditor;
}
