import { createWebviewBridge } from '../core/webview.js';

const start = {
    drawing: async (bridge) =>
        (await import('../../drawing-editor/vscode/editor-adapter.js')).startDrawingEditor(bridge),
    scene: async (bridge) => (await import('../../scene-editor/app.js')).startSceneEditor(bridge),
};

const bridge = createWebviewBridge();
await start[document.body.dataset.editor](bridge);
bridge.post({ type: 'ready' });
