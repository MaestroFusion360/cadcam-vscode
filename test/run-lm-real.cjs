const { mkdtemp, mkdir, readFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTests } = require('@vscode/test-electron');

async function main() {
    delete process.env.ELECTRON_RUN_AS_NODE;
    delete process.env.VSCODE_IPC_HOOK_CLI;
    const miniCad = process.env.CADCAM_REAL_MINICAD;
    const egp = process.env.CADCAM_REAL_EGP;
    const executable = process.env.CADCAM_VSCODE_EXECUTABLE;
    if (!executable || !miniCad || !egp) {
        throw new Error(
            'Set CADCAM_VSCODE_EXECUTABLE, CADCAM_REAL_MINICAD and CADCAM_REAL_EGP to run the real LM tool integration test.',
        );
    }
    const workspace = await mkdtemp(path.join(os.tmpdir(), 'cadcam-lm-real-'));
    const profile = path.join(workspace, 'profile');
    await mkdir(profile);
    try {
        await runTests({
            vscodeExecutablePath: executable,
            extensionDevelopmentPath: path.resolve(__dirname, '..'),
            extensionTestsPath: path.join(__dirname, 'lm-tools-real.cjs'),
            extensionTestsEnv: {
                CADCAM_RECIPE_TEST: '1',
                CADCAM_TEST_MCP: process.env.CADCAM_TEST_MCP ?? '',
                CADCAM_CODEX_EXE: process.env.CADCAM_CODEX_EXE ?? '',
                CADCAM_REAL_MINICAD: miniCad,
                CADCAM_REAL_EGP: egp,
            },
            launchArgs: [
                workspace,
                '--disable-extensions',
                '--disable-gpu',
                '--user-data-dir=' + profile,
                '--extensions-dir=' + path.join(workspace, 'extensions'),
            ],
        });
        const logFile = path.join(workspace, 'lm-verify.jsonl');
        const text = await readFile(logFile, 'utf8');
        const summary = text
            .trim()
            .split(/\r?\n/)
            .map((line) => JSON.parse(line))
            .filter((entry) => entry.event === 'summary' || entry.event === 'failure');
        console.log('workspace=' + workspace);
        console.log(JSON.stringify(summary, null, 2));
    } finally {
        console.log('workspace=' + workspace);
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
