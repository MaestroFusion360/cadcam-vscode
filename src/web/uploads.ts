import { type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { root, devDir } from './configuration';
import { randomUUID } from 'node:crypto';
import { insideRoot } from './security';
import * as path from 'node:path';
export function upload(request: IncomingMessage, response: ServerResponse, url: URL) {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
        try {
            const name = path.basename(url.searchParams.get('name') || 'file');
            const directory = path.join(devDir, 'uploads', randomUUID());
            const destination = path.join(directory, name);
            if (!insideRoot(destination)) {
                response.writeHead(403, { 'content-type': 'text/plain' });
                response.end('Outside repository');
                return;
            }
            mkdirSync(directory, { recursive: true });
            writeFileSync(destination, Buffer.concat(chunks));
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end(JSON.stringify({ file: path.relative(root, destination).replaceAll('\\', '/') }));
        } catch (error) {
            response.writeHead(500, { 'content-type': 'text/plain' });
            response.end(String(error instanceof Error ? error.message : error));
        }
    });
    return;
}
