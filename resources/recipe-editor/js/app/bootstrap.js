// @ts-check
import { createWebviewBridge } from '../core/webview.js';
import { bindFocusTooltips } from '../ui/focus-tooltips.js';

const start = {
    drawing: async () => {
        const { startDrawingEditor } = await import('../../drawing-editor/vscode/editor-adapter.js');
        /** @type {import('../core/messages.js').DrawingBridge} */
        const bridge = createWebviewBridge();
        startDrawingEditor(bridge);
        bridge.post({ type: 'ready' });
    },
    scene: async () => {
        const { startSceneEditor } = await import('../../scene-editor/app.js');
        /** @type {import('../core/messages.js').SceneBridge} */
        const bridge = createWebviewBridge();
        startSceneEditor(bridge);
        bridge.post({ type: 'ready' });
    },
};

const editor = document.body.dataset.editor;
if (editor === 'drawing' || editor === 'scene') {
    bindFocusTooltips();
    await start[editor]();
}
