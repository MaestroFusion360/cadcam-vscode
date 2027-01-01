// Exercise the app-server binary shipped with the Codex extension. No model or account needed.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

function codexConfiguration(name, url) {
    return ['[mcp_servers.' + name + ']', 'url = "' + url + '"', 'tool_timeout_sec = 300', ''].join('\n');
}

exports.connect = async function (exe, cwd, url) {
    const config = codexConfiguration('cadcam_test', url);
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'cadcam-codex-home-'));
    await fs.writeFile(path.join(home, 'config.toml'), config, { mode: 0o600 });
    const child = spawn(exe, ['app-server'], {
        cwd,
        env: { ...process.env, CODEX_HOME: home },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
    });
    const pending = new Map();
    let next = 0;
    function send(data) {
        child.stdin.write(JSON.stringify(data) + '\n');
    }
    function rpc(method, params) {
        return new Promise((resolve, reject) => {
            const id = ++next;
            const timer = setTimeout(() => {
                pending.delete(id);
                reject(Error(method + ' timed out'));
            }, 120000);
            pending.set(id, (msg) => {
                clearTimeout(timer);
                if (msg.error) reject(Error(method + ': ' + msg.error.message));
                else resolve(msg.result);
            });
            send({ id, method, params });
        });
    }
    createInterface({ input: child.stdout }).on('line', (line) => {
        const msg = JSON.parse(line);
        if (msg.method || !pending.has(msg.id)) return;
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
    });
    const fail = () => {
        for (const callback of pending.values()) callback({ error: { message: 'Codex stopped' } });
        pending.clear();
    };
    child.on('exit', fail);
    child.on('error', fail);
    async function close() {
        child.stdin.end();
        child.kill();
        await fs.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    try {
        await rpc('initialize', {
            clientInfo: { name: 'cadcam_verification', version: '1.0.0' },
            capabilities: { experimentalApi: true },
        });
        send({ method: 'initialized' });
        const { thread } = await rpc('thread/start', { cwd, ephemeral: true });
        const server = 'cadcam_test';
        const threadId = thread.id;
        const { data } = await rpc('mcpServerStatus/list', { threadId, serverName: server });
        const item = data.find((t) => t.name === server);
        if (!item || item.toolsError) throw Error(item?.toolsError ?? 'No CAD/CAM registration in Codex');
        return {
            tools: item.tools,
            callTool: ({ name, arguments: args }) =>
                rpc('mcpServer/tool/call', { threadId, server, tool: name, arguments: args }),
            close,
        };
    } catch (error) {
        await close();
        throw error;
    }
};
