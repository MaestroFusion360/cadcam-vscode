import { root, realRoot, runtime } from './configuration';
import { realpathSync } from 'node:fs';
import { type IncomingMessage } from 'node:http';
import * as path from 'node:path';
export function insideRoot(file: string) {
    const allowed = (rel: string) => rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
    if (!allowed(path.relative(root, file))) return false;

    // Resolve existing files and parent directories as well, so symlinks and
    // Windows junctions cannot redirect reads or uploads outside the repository.
    for (let candidate = file; ; candidate = path.dirname(candidate)) {
        try {
            return allowed(path.relative(realRoot, realpathSync(candidate)));
        } catch (error) {
            if (
                (error as NodeJS.ErrnoException).code !== 'ENOENT' &&
                (error as NodeJS.ErrnoException).code !== 'ENOTDIR'
            )
                return false;
            if (path.dirname(candidate) === candidate) return false;
        }
    }
}

export function webviewUri(uri: { fsPath: string }) {
    if (!insideRoot(uri.fsPath)) return '/__dev/fs-outside';
    const relative = path.relative(root, uri.fsPath);
    return (runtime.base || '') + '/__dev/fs/' + relative.split(path.sep).map(encodeURIComponent).join('/');
}

export function allowedRequest(request: IncomingMessage) {
    const port = request.socket.localPort;
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const origin = request.headers.origin;
    return (
        hosts.includes(request.headers.host ?? '') &&
        (request.method !== 'POST' || origin === undefined || hosts.some((host) => origin === 'http://' + host))
    );
}
