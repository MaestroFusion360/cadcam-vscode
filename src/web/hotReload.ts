import { root, runtime, managed } from './configuration';
import { sessions, sendSse } from './sessions';
import { refreshOut } from './vscodeShim';
import { spawn } from 'node:child_process';
import { existsSync, watch, type FSWatcher } from 'node:fs';
import * as path from 'node:path';
// Host modules stay loaded until a restart. Client assets use the ordinary SSE reload.
let hostChanged = false;
let building = false;
let queuedBuild = false;
function rebuild() {
    if (building) {
        queuedBuild = true;
        return;
    }
    building = true;
    const command = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : 'npm';
    const commandArgs = process.platform === 'win32' ? ['/d', '/s', '/c', 'npm', 'run', 'compile'] : ['run', 'compile'];
    const child = spawn(command, commandArgs, { cwd: root, stdio: 'inherit' });
    child.on('exit', (code) => {
        building = false;
        if (code === 0) {
            if (hostChanged && !queuedBuild) return restartSelf();
            refreshOut();
            for (const item of sessions.values()) sendSse(item, { type: '__reload' });
        } else {
            console.error('[dev:web] compile failed; reload skipped');
        }
        if (queuedBuild) {
            queuedBuild = false;
            rebuild();
        }
    });
}
const watchers: FSWatcher[] = [];
let restarting = false;
function restartSelf() {
    if (restarting) return;
    restarting = true;
    const finish = () => {
        const child = spawn(process.execPath, [path.join(root, 'scripts', 'dev-web.cjs'), ...process.argv.slice(2)], {
            detached: true,
            stdio: 'ignore',
            env: { ...process.env, CADCAM_DEV_WEB_RESTART: '1' },
        });
        child.unref();
        process.exit(0);
    };
    for (const item of sessions.values()) item.sse?.end();
    if (runtime.server) {
        runtime.server.close(() => setTimeout(finish, 100));
        runtime.server.closeAllConnections?.();
    } else finish();
}
if (!managed)
    try {
        watch(path.join(root, 'scripts', 'dev-web.cjs'), () => setTimeout(restartSelf, 250));
    } catch {
        /* self-restart is optional */
    }
for (const directory of managed ? [] : ['src', 'resources', 'types']) {
    const absolute = path.join(root, directory);
    if (!existsSync(absolute)) continue;
    try {
        const watcher = watch(absolute, { recursive: true }, (_event, file) => {
            if (!file) return;
            const name = String(file);
            if (
                directory === 'src' &&
                name.startsWith('web' + path.sep) &&
                !name.startsWith('web' + path.sep + 'client' + path.sep) &&
                name.endsWith('.ts')
            )
                hostChanged = true;
            if (/\.(ts|js|mjs|css|html|json|d\.ts)$/i.test(name)) rebuild();
        });
        watchers.push(watcher);
    } catch (error) {
        console.error(
            '[dev:web] watch failed for ' + directory + ': ' + String(error instanceof Error ? error.message : error),
        );
    }
}
