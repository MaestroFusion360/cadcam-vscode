import { runtime, open, managed, option, initialView, preferPort } from './configuration';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { handle } from './routes';
import { setLaunchers } from './launchers';
import './hotReload';
function openBrowser(url: string) {
    if (!open || process.env.CADCAM_DEV_WEB_RESTART === '1') return;
    let command;
    let commandArgs;
    if (process.platform === 'win32') {
        command = process.env.ComSpec || 'cmd.exe';
        commandArgs = ['/d', '/s', '/c', 'start', '', url];
    } else if (process.platform === 'darwin') {
        command = 'open';
        commandArgs = [url];
    } else {
        command = 'xdg-open';
        commandArgs = [url];
    }
    const child = spawn(command, commandArgs, { detached: true, stdio: 'ignore' });
    child.unref();
}

function start(port: number, attempt = 0) {
    const server = createServer((request, response) => {
        handle(request, response).catch((error) => {
            console.error('[dev:web]', error);
            if (!response.headersSent) response.writeHead(500, { 'content-type': 'text/plain' });
            response.end(String(error instanceof Error ? error.message : error));
        });
    });
    server.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EADDRINUSE' && attempt < 10) {
            start(port + 1, attempt + 1);
            return;
        }
        console.error(error);
        if (managed) process.exit(1);
        process.exitCode = 1;
    });
    server.listen(port, '127.0.0.1', () => {
        runtime.server = server;
        const actual = (server.address() as import('node:net').AddressInfo).port;
        const base = `http://127.0.0.1:${actual}`;
        runtime.base = base;
        if (managed) process.send!(actual);
        const target = initialView
            ? `${base}/view/${encodeURIComponent(initialView)}${option('file', '') ? `?file=${encodeURIComponent(option('file', ''))}` : ''}`
            : base;
        console.log(`[dev:web] ${base}`);
        console.log(`[dev:web] chooser: ${base}`);
        console.log(`[dev:web] view: ${target}`);
        openBrowser(target);
    });
}
export function startWebServer() {
    if (managed) {
        process.on('message', ({ launchers, databases }) => {
            if (setLaunchers(launchers, databases)) start(preferPort);
            else process.send!('updated');
        });
    } else start(preferPort);
}
