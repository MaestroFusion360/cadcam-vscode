import { fork, ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import type { Settings } from '../core/model';

export interface WebDatabases {
    technology: { file: string; managed: boolean };
    library?: string;
    libraryError?: string;
}
export class WebServer {
    private configuration?: string;
    private child?: ChildProcess;
    private ready?: Promise<string>;

    constructor(private readonly root: string) {}

    start(language: string, launchers: Settings['launchers'], databases: WebDatabases): Promise<string> {
        const payload = { launchers, databases };
        const key = JSON.stringify(payload);
        if (this.ready && this.child?.connected) {
            if (this.configuration === key) return this.ready;
            this.configuration = key;
            const child = this.child;
            this.ready = this.ready.then(
                (url) =>
                    new Promise<string>((resolve, reject) => {
                        const done = () => {
                            clearTimeout(timer);
                            child.off('message', updated);
                            child.off('close', closed);
                        };
                        const updated = () => {
                            done();
                            resolve(url);
                        };
                        const closed = () => {
                            done();
                            reject(Error('Web server disconnected'));
                        };
                        const timer = setTimeout(() => {
                            child.kill();
                            closed();
                        }, 15000);
                        child.once('message', updated);
                        child.once('close', closed);
                        if (child.connected) child.send(payload);
                        else closed();
                    }),
            );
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
        this.configuration = key;
        child.send(payload);
        return this.ready;
    }

    dispose() {
        this.child?.kill();
    }
}
