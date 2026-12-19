import { readdir } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

// Only serve font files from configured folders, never paths provided by a drawing.
export function drawingFontDirectories(extension: vscode.Uri, resource?: vscode.Uri) {
    const bundled = vscode.Uri.joinPath(extension, 'resources', 'fonts');
    const configured = vscode.workspace.getConfiguration('cadcam', resource).get<string>('fontsPath')?.trim();
    if (!configured) return [bundled];
    const workspaceFolder =
        (resource ? vscode.workspace.getWorkspaceFolder(resource)?.uri.fsPath : undefined) ??
        (resource
            ? path.dirname(resource.fsPath)
            : (vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd()));
    const directory = vscode.Uri.file(
        path.resolve(
            workspaceFolder,
            configured.replaceAll('${workspaceFolder}', () => workspaceFolder),
        ),
    );
    return directory.fsPath === bundled.fsPath ? [bundled] : [directory, bundled];
}

export function drawingFontPaths(extension: vscode.Uri, resource?: vscode.Uri) {
    return drawingFontDirectories(extension, resource).map((directory) => directory.fsPath);
}

export async function drawingFontUrls(webview: vscode.Webview, directories: readonly vscode.Uri[]) {
    const names = new Set<string>();
    const urls: [string, string][] = [];
    for (const directory of directories) {
        let files;
        try {
            files = await readdir(directory.fsPath, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const file of files) {
            if (!file.isFile() || !/^(?:GOST_[AB]U\.shx|.+\.lff)$/i.test(file.name)) continue;
            const key = file.name.toLowerCase();
            if (names.has(key)) continue;
            names.add(key);
            urls.push([file.name, webview.asWebviewUri(vscode.Uri.joinPath(directory, file.name)).toString()]);
        }
    }
    return encodeURIComponent(JSON.stringify(urls));
}
