import { type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, statSync, readFileSync, createReadStream } from 'node:fs';
import { root, out } from './configuration';
import { insideRoot } from './security';
import * as path from 'node:path';
const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.wasm': 'application/wasm',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.pdf': 'application/pdf',
    '.txt': 'text/plain; charset=utf-8',
    '.dxf': 'application/octet-stream',
    '.dwg': 'application/octet-stream',
    '.step': 'application/octet-stream',
    '.stp': 'application/octet-stream',
    '.stl': 'application/octet-stream',
    '.cnc': 'application/octet-stream',
    '.nc': 'text/plain; charset=utf-8',
    '.zip': 'application/zip',
};

export function assetsFiles() {
    return {
        revision: readFileSync(path.join(out, 'preview', 'webview-revision'), 'utf8').trim(),
    };
}

function parseRange(header: string | undefined, size: number) {
    if (!header) return undefined;
    const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
    if (!match) return undefined;
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2] || 0));
    const end = match[2] && match[1] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) return undefined;
    return { start, end };
}

export function serveFile(request: IncomingMessage, response: ServerResponse, relative: string) {
    let decoded;
    try {
        decoded = decodeURIComponent(relative).replaceAll('\\', '/');
    } catch {
        response.writeHead(400, { 'content-type': 'text/plain' });
        response.end('Invalid URL encoding');
        return;
    }
    let file = path.resolve(root, decoded);
    const inRoot = insideRoot(file);
    const fallback = file + '.js';
    if (inRoot && !existsSync(file) && insideRoot(fallback) && existsSync(fallback) && statSync(fallback).isFile())
        file = fallback;
    if (!inRoot || !existsSync(file) || !statSync(file).isFile()) {
        response.writeHead(404, { 'content-type': 'text/plain' });
        response.end('Not found');
        return;
    }
    const stat = statSync(file);
    const range = parseRange(request.headers.range, stat.size);
    const headers = {
        'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'cache-control': 'no-store',
        'accept-ranges': 'bytes',
    };
    if (range) {
        response.writeHead(206, {
            ...headers,
            'content-range': `bytes ${range.start}-${range.end}/${stat.size}`,
            'content-length': range.end - range.start + 1,
        });
        createReadStream(file, { start: range.start, end: range.end }).pipe(response);
    } else {
        response.writeHead(200, { ...headers, 'content-length': stat.size });
        createReadStream(file).pipe(response);
    }
}

export function clientFile(name: string) {
    return readFileSync(path.join(__dirname, 'browser', name), 'utf8');
}
