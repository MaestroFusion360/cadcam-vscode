const assert = require('node:assert/strict');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async function () {
    const extension = vscode.extensions.getExtension('MaestroFusion360.cadcam-vscode');
    assert.ok(extension);
    await extension.activate();
    const commands = await vscode.commands.getCommands(true);
    for (const { command } of extension.packageJSON.contributes.commands) {
        assert.ok(commands.includes(command), `Missing command ${command}`);
    }

    const folder = vscode.workspace.workspaceFolders[0].uri;
    const config = vscode.workspace.getConfiguration('cadcam', folder);
    const target = vscode.ConfigurationTarget.Workspace;
    const script = path.join(folder.fsPath, 'cli with spaces.cjs');
    await writeFile(
        script,
        'process.stdout.write(JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }));',
    );
    const launcher = { path: process.env.CADCAM_TEST_NODE, args: [script] };
    await config.update('minicad.executable', launcher, target);
    await config.update('egp.executable', launcher, target);
    await config.update('presetsPath', 'custom/my-presets.json', target);

    const drawing = path.join(folder.fsPath, 'drawing.dxf');
    await writeFile(drawing, 'input retained');
    const inspected = await vscode.commands.executeCommand('cadcam.inspectDrawing', { inputs: { source: drawing } });
    assert.equal(inspected.status, 'ok', inspected.error);
    assert.equal(await readFile(drawing, 'utf8'), 'input retained');
    assert.deepEqual(inspected.steps[0].report.args, ['inspect', drawing, '--json']);
    assert.equal(JSON.parse(await readFile(inspected.files[0], 'utf8')).args[0], 'inspect');
    assert.deepEqual(
        (
            await vscode.commands.executeCommand('cadcam.runEgpCommand', {
                args: ['--help'],
            })
        ).steps[0].report.args,
        ['--help'],
    );

    await mkdir(path.join(folder.fsPath, 'custom'));
    await writeFile(
        path.join(folder.fsPath, 'custom/my-presets.json'),
        JSON.stringify({
            version: 1,
            presets: [
                {
                    id: 'local-custom',
                    name: 'Local custom',
                    cwd: '${workspaceFolder}/custom',
                    steps: [
                        { app: 'minicad', command: ['inspect'] },
                        { app: 'egp', command: ['analyze'] },
                    ],
                },
            ],
        }),
    );
    const custom = await vscode.commands.executeCommand('cadcam.runPreset', {
        preset: 'local-custom',
    });
    assert.equal(custom.status, 'ok', custom.error);
    assert.deepEqual(
        custom.steps.map((step) => step.report.args[0]),
        ['inspect', 'analyze'],
    );
    assert.equal(custom.steps[1].report.cwd, path.join(folder.fsPath, 'custom'));
    console.log('CAD/CAM VS Code extension host smoke test passed.');
};
