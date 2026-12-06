import * as path from 'node:path';
import * as vscode from 'vscode';
import { isPreviewExtension, previewFormat } from './preview/previewFormats';

export type FileKind = 'minicad' | 'egp';

// The active tab can be a text editor or a custom preview editor, so read the tab input.
export function activeUri() {
    const input = vscode.window.tabGroups.activeTabGroup?.activeTab?.input;
    if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) {
        return input.uri.scheme === 'file' ? input.uri : undefined;
    }
    const uri = vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? uri : undefined;
}

export function fileKind(uri: vscode.Uri): FileKind | undefined {
    if (path.extname(uri.fsPath).toLowerCase() === '.txt') return 'egp';
    if (!isPreviewExtension(uri.fsPath)) return undefined;
    const format = previewFormat(uri.fsPath);
    if (format === 'pdf') return undefined;
    return format === 'nc' ? 'egp' : 'minicad';
}

export function activeFileKind() {
    const uri = activeUri();
    return uri ? fileKind(uri) : undefined;
}
