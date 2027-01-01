import { root } from '../configuration';
import { isWebMessage, type Session } from '../sessions';
import { Uri, shim, loadOut } from '../vscodeShim';
import { readFileSync } from 'node:fs';
import { minicadSettings } from '../launchers';
import * as path from 'node:path';
export async function createScene(sessionState: Session) {
    const { openSceneEditor } = loadOut('recipeEditor/scene.js');
    const { execute, rawJob } = loadOut('workflow/workflow.js');
    const { sceneQuery } = loadOut('afr/gateway.js');
    const host = {
        connect: (signal: AbortSignal) => (query: unknown) => sceneQuery(query, signal),
        inspect: async (args: string[], signal?: AbortSignal) => {
            const settings = minicadSettings();
            const job = rawJob('minicad', args, settings, root);
            const result = await execute([job], settings, {
                signal: signal ?? new AbortController().signal,
                log: () => {},
            });
            if (result.status !== 'ok') throw Error(result.error || 'MiniCAD inspection failed');
            return result.steps[0]?.report;
        },
        workingDirectory: root,
        workspaceFolder: root,
    };
    shim.__pendingSession = sessionState;
    const pending = openSceneEditor(Uri.file(root), host);
    pending.catch((error: unknown) => console.error('[dev:web] scene editor', error));
    const send = sessionState.send;
    sessionState.send = (value) => {
        if (value && typeof value === 'object' && 'type' in value && value.type === 'native-preview')
            console.log(
                '[dev:web] scene native-preview',
                'id=' + ('id' in value ? value.id : undefined),
                'error' in value && value.error
                    ? 'error: ' + value.error
                    : `meshes=${'meshes' in value && Array.isArray(value.meshes) ? value.meshes.length : 0}`,
            );
        send(value);
    };
    for (let i = 0; i < 250 && !sessionState.panel?.webview?.html; i++) await new Promise((r) => setTimeout(r, 20));
    shim.__pendingSession = undefined;
    if (!sessionState.panel?.webview?.html) throw Error('Scene editor did not start');
    const handler = sessionState.onMessage;
    sessionState.onMessage = async (message) => {
        if (!isWebMessage(message)) return;
        if (message?.type === 'native-preview')
            console.log('[dev:web] scene request', message.type, 'id=' + message.id);
        if (message?.type === 'ready') {
            await handler(message);
            sessionState.send({
                type: 'loaded',
                kind: 'scene',
                document: JSON.parse(readFileSync(path.join(root, 'examples', 'bearing-housing.json'), 'utf8')),
                base: path.join(root, 'examples'),
            });
        } else await handler(message);
    };
    return sessionState.panel.webview.html;
}
