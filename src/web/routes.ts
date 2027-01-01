import { buffer } from 'node:stream/consumers';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { allowedRequest } from './security';
import { clientFile, serveFile } from './assets';
import { type Session, acceptsMessage, session, sessions, createSession, prepareHtml, reviveJson } from './sessions';
import { createDrawing } from './views/drawing';
import { createScene } from './views/scene';
import { createPreview } from './views/preview';
import { createToolLibrary } from './views/toolLibrary';
import { createCutting } from './views/cuttingData';
import { chooser } from './views/home';
import { upload } from './uploads';

const views = new Map<string, (item: Session, url: URL) => Promise<string>>([
    ['cutting', createCutting],
    ['tool-library', createToolLibrary],
    ['drawing', createDrawing],
    ['scene', createScene],
    ['preview', (item, url) => createPreview(item, url.searchParams.get('file') || 'examples/plate.dxf')],
]);

export async function handle(request: IncomingMessage, response: ServerResponse) {
    if (!allowedRequest(request)) {
        response.writeHead(403, { 'content-type': 'text/plain' });
        response.end('Forbidden');
        return;
    }
    const url = new URL(request.url!, 'http://localhost');
    if (url.pathname === '/__dev/adapter.js') {
        response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        response.end(clientFile('adapter.js'));
        return;
    }
    if (url.pathname === '/__dev/fs-outside') {
        response.writeHead(403);
        response.end('Outside repository');
        return;
    }
    if (url.pathname.startsWith('/__dev/fs/')) {
        serveFile(request, response, url.pathname.slice('/__dev/fs/'.length));
        return;
    }
    if (url.pathname === '/__dev/events') {
        const item = session(url.searchParams.get('session'));
        if (!item) {
            response.writeHead(404);
            response.end();
            return;
        }
        response.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-store',
            connection: 'keep-alive',
        });
        item.sse = response;
        for (const data of item.queue.splice(0)) response.write(data);
        const heartbeat = setInterval(() => response.write(': ping\n\n'), 20000);
        request.on('close', () => {
            clearInterval(heartbeat);
            if (item.sse === response) item.sse = undefined;
        });
        return;
    }
    if (url.pathname === '/__dev/message' && request.method === 'POST') {
        const item = session(url.searchParams.get('session'));
        if (!item) {
            response.writeHead(404);
            response.end();
            return;
        }
        const body = await buffer(request);
        let message: unknown;
        try {
            message = reviveJson(JSON.parse(body.toString('utf8')));
        } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            response.writeHead(400);
            response.end('Invalid JSON');
            return;
        }
        if (!acceptsMessage(item.view, message)) {
            response.writeHead(400);
            response.end('Invalid message');
            return;
        }
        await item.onMessage(message);
        response.writeHead(200, { 'content-type': 'text/plain' });
        response.end('ok');
        return;
    }
    if (url.pathname === '/__dev/upload' && request.method === 'POST') {
        upload(request, response, url);
        return;
    }
    if (url.pathname === '/') {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        response.end(chooser());
        return;
    }
    if (url.pathname.startsWith('/view/')) {
        const view = url.pathname.slice('/view/'.length);
        const render = views.get(view);
        if (!render) {
            response.writeHead(404);
            response.end('Unknown view');
            return;
        }
        const item = createSession(view);
        try {
            const html = await render(item, url);
            const page = prepareHtml(html, item.id);
            response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
            response.end(page);
        } catch (error) {
            sessions.delete(item.id);
            if ((error as NodeJS.ErrnoException)?.code === 'OUTSIDE_REPOSITORY') {
                response.writeHead(403, { 'content-type': 'text/plain' });
                response.end('Outside repository');
                return;
            }
            console.error('[dev:web] view error', error);
            response.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
            response.end(String(error instanceof Error ? error.stack : error));
        }
        return;
    }
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('Not found');
}
