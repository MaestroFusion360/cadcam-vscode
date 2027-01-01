import { root, language, translate } from '../configuration';
import { isWebMessage, type Session } from '../sessions';
import { Uri, shim, loadOut } from '../vscodeShim';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
export async function createDrawing(sessionState: Session) {
    const { createRecipeWebview } = loadOut('recipeEditor/webview.js');
    const drawingLabelKeys = loadOut('recipeEditor/drawingLabels.js').drawingLabelKeys as string[];
    shim.__pendingSession = sessionState;
    const { panel, html } = await createRecipeWebview(Uri.file(root), 'Drawing Editor', {
        editor: 'drawing',
        mode: 'edit',
    });
    shim.__pendingSession = undefined;
    sessionState.panel = panel;
    let copiedProperties: unknown;
    sessionState.onMessage = (message) => {
        if (!isWebMessage(message)) return;
        if (!message || typeof message !== 'object') return;
        if (message.type === 'ready') {
            const source = path.join(root, 'examples', 'plate.dxf');
            sessionState.send({
                type: 'init',
                mode: 'edit',
                title: 'Drawing Editor',
                locale: language,
                labels: Object.fromEntries(drawingLabelKeys.map((key) => [key, translate(key)])),
                documentSource: source,
            });
            sessionState.send({
                type: 'loaded',
                drawing: readFileSync(source, 'utf8'),
                source: 'plate.dxf',
                documentSource: source,
            });
            // The real host sends this after loading so the editor can leave its busy state.
            sessionState.send({ type: 'open-finished' });
        } else {
            switch (message.type) {
                case 'new':
                    sessionState.send({ type: 'new-approved' });
                    sessionState.send({ type: 'open-finished' });
                    break;
                case 'open':
                    sessionState.send({
                        type: 'open-finished',
                        error: 'Opening files is not available in the browser preview.',
                    });
                    break;
                case 'cancel':
                    sessionState.send({ type: 'cancel-finished' });
                    break;
                case 'copy-properties':
                    copiedProperties = message.properties;
                    break;
                case 'paste-properties':
                    sessionState.send({ type: 'graphic-properties', id: message.id, properties: copiedProperties });
                    break;
                case 'save':
                    sessionState.send({
                        type: 'save-finished',
                        error: 'Saving is not available in the browser preview.',
                    });
                    break;
                case 'save-dxf':
                    sessionState.send({
                        type: 'save-dxf-finished',
                        error: 'Saving DXF is not available in the browser preview.',
                    });
                    break;
                case 'apply':
                    sessionState.send({
                        type: 'apply-finished',
                        error: 'Applying is not available in the browser preview.',
                    });
                    break;
                default:
                    break;
            }
        }
    };
    return html;
}
