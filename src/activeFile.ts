import * as path from 'node:path';
import * as vscode from 'vscode';
import { previewExtensions, previewFormat } from './previewFormats';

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
    const extension = path.extname(uri.fsPath).slice(1).toLowerCase();
    // A .cnc file is always a MiniCAD project. NC programs use the NC extensions.
    if (extension === 'cnc' || extension === 'dwg') return 'minicad';
    if (extension === 'txt') return 'egp';
    return previewExtensions.includes(extension) ? (previewFormat(uri.fsPath) === 'nc' ? 'egp' : 'minicad') : undefined;
}

export function activeFileKind() {
    const uri = activeUri();
    return uri ? fileKind(uri) : undefined;
}
