const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const vscode = require('vscode');
const path = require('node:path');

exports.run = async function () {
    const extension = vscode.extensions.getExtension('MaestroFusion360.cadcam-vscode');
    if (!extension) throw new Error('extension missing');
    await extension.activate();
    const uri = vscode.Uri.file(path.join(process.env.CADCAM_TEST_SAMPLES, 'sample.dwg'));
    process.stdout.write('OPEN sample.dwg\n');
    await vscode.commands.executeCommand('vscode.open', uri, { preview: true });
    await delay(12000);
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    process.stdout.write(`TAB ${tab?.input?.constructor?.name} ${tab?.input?.viewType ?? ''}\n`);
    process.stdout.write('DONE\n');
};
