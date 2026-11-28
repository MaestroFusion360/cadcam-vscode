const { mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

async function main() {
    // A terminal launched by VS Code can inherit the Electron CLI environment.
    delete process.env.ELECTRON_RUN_AS_NODE;
    delete process.env.VSCODE_IPC_HOOK_CLI;
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'cadcam-vscode-'));
    try {
        await runTests({
            vscodeExecutablePath: process.env.CADCAM_VSCODE_EXECUTABLE,
            extensionDevelopmentPath: path.resolve(__dirname, '..'),
            extensionTestsPath: path.join(__dirname, 'vscode.cjs'),
            extensionTestsEnv: { CADCAM_TEST_NODE: process.execPath },
            launchArgs: [
                workspace,
                '--disable-extensions',
                '--disable-gpu',
                `--user-data-dir=${path.join(workspace, 'profile')}`,
                `--extensions-dir=${path.join(workspace, 'extensions')}`,
            ],
        });
    } finally {
        await rm(workspace, {
            recursive: true,
            force: true,
            maxRetries: 5,
            retryDelay: 200,
        });
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
