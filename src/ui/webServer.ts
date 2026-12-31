import { fork, ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import type { Settings } from '../core/model';

export class WebServer {
    private child?: ChildProcess;
    private ready?: Promise<string>;

    constructor(private readonly root: string) {}

    start(language: string, launchers: Settings['launchers']): Promise<string> {
        if (this.ready && this.child?.connected) {
            this.child.send({ launchers });
            return this.ready;
        }
        const child = fork(
            path.join(this.root, 'scripts', 'dev-web.cjs'),
            ['--managed', '--no-open', '--port=0', '--lang=' + language.split('-')[0]],
            {
                cwd: this.root,
                execArgv: [],
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            },
        );
        this.child = child;
        this.ready = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => child.kill(), 15000);
            child.once('message', (port) => {
                clearTimeout(timeout);
                if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
                    child.kill();
                    return;
                }
                resolve('http://127.0.0.1:' + port + '/');
            });
            child.once('error', reject);
            child.once('close', (code) => {
                clearTimeout(timeout);
                if (this.child === child) {
                    this.child = undefined;
                    this.ready = undefined;
                }
                reject(new Error('dev-web.cjs exited before startup (' + code + ')'));
            });
        });
        child.send({ launchers });
        return this.ready;
    }

    dispose() {
        this.child?.kill();
    }
}
