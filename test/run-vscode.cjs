const { access, copyFile, mkdir, mkdtemp, rm } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

async function main() {
    // A terminal launched by VS Code can inherit the Electron CLI environment.
    delete process.env.ELECTRON_RUN_AS_NODE;
    delete process.env.VSCODE_IPC_HOOK_CLI;
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'cadcam-vscode-'));
    try {
        const profile = path.join(workspace, 'profile');
        const completed = path.join(workspace, 'tests-completed');
        await mkdir(profile);
        if (process.env.CADCAM_TEST_LANGUAGE_PACKS) {
            await copyFile(process.env.CADCAM_TEST_LANGUAGE_PACKS, path.join(profile, 'languagepacks.json'));
        }
        await runTests({
            vscodeExecutablePath: process.env.CADCAM_VSCODE_EXECUTABLE,
            extensionDevelopmentPath: path.resolve(__dirname, '..'),
            extensionTestsPath: path.join(__dirname, 'vscode.cjs'),
            extensionTestsEnv: {
                CADCAM_TEST_NODE: process.execPath,
                CADCAM_TEST_LOCALE: process.env.CADCAM_TEST_LOCALE ?? '',
                CADCAM_TEST_COMPLETION: completed,
                CADCAM_RECIPE_TEST: '1',
            },
            launchArgs: [
                workspace,
                '--disable-extensions',
                '--disable-gpu',
                `--user-data-dir=${profile}`,
                `--extensions-dir=${path.join(workspace, 'extensions')}`,
                ...(process.env.CADCAM_TEST_LOCALE ? [`--locale=${process.env.CADCAM_TEST_LOCALE}`] : []),
            ],
        });
        await access(completed).catch((error) => {
            throw new Error('VS Code exited before the CAD/CAM tests completed.', { cause: error });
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
