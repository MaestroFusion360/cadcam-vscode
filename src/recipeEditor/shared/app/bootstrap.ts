import { createWebviewBridge } from '../core/webview.js';
import { bindFocusTooltips } from '../ui/focus-tooltips.js';

const start = {
    drawing: async () => {
        const { defaultDrawingFont } = await import('../../drawing-editor/geometry/font-programs.js');
        const { loadFonts } = await import('../../drawing-editor/rendering/fonts.js');
        if (defaultDrawingFont()) await loadFonts(defaultDrawingFont());
        const { startDrawingEditor } = await import('../../drawing-editor/vscode/editor-adapter.js');
        /** @type {import('../../../../types/protocol/recipe.js').DrawingBridge} */
        const bridge: import('../../../../types/protocol/recipe.js').DrawingBridge = createWebviewBridge();
        // Process load and open-finished in order while fetching only the requested faces.
        let pending = Promise.resolve();
        startDrawingEditor({
            ...bridge,
            onMessage(receive) {
                bridge.onMessage((message) => {
                    pending = pending
                        .then(async () => {
                            if (message.type === 'loaded')
                                await loadFonts(message.drawing ?? JSON.stringify(message.document));
                            receive(message);
                        })
                        .catch((error) => console.error(error));
                });
            },
        });
        bridge.post({ type: 'ready' });
    },
    scene: async () => {
        const { startSceneEditor } = await import('../../scene-editor/app.js');
        /** @type {import('../../../../types/protocol/recipe.js').SceneBridge} */
        const bridge: import('../../../../types/protocol/recipe.js').SceneBridge = createWebviewBridge();
        startSceneEditor(bridge);
        bridge.post({ type: 'ready' });
    },
};

const editor = document.body.dataset.editor;
if (editor === 'drawing' || editor === 'scene') {
    bindFocusTooltips();
    await start[editor]();
}
