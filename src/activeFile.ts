import { open } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

export type FileKind = 'minicad' | 'egp';

const minicadExtensions = new Set(['dxf', 'dwg', 'cnc', 'step', 'stp', 'stl']);
const egpExtensions = new Set(['nc', 'mpf', 'spf', 'ptp', 'tap', 'h', 'iso', 'gcode', 'txt']);

// The active tab can be a text editor or a custom preview editor, so read the tab input.
export function activeUri() {
    const input = vscode.window.tabGroups.activeTabGroup?.activeTab?.input;
    if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputText) {
        return input.uri.scheme === 'file' ? input.uri : undefined;
    }
    const uri = vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? uri : undefined;
}

export async function fileKind(uri: vscode.Uri): Promise<FileKind | undefined> {
    const extension = path.extname(uri.fsPath).slice(1).toLowerCase();
    // A .cnc file is a MiniCAD project archive (ZIP) or a plain NC program.
    if (extension === 'cnc') {
        try {
            const handle = await open(uri.fsPath);
            try {
                const signature = Buffer.alloc(4);
                await handle.read(signature);
                return signature.readUInt32LE() === 0x04034b50 ? 'minicad' : 'egp';
            } finally {
                await handle.close();
            }
        } catch {
            return 'minicad';
        }
    }
    if (minicadExtensions.has(extension)) return 'minicad';
    if (egpExtensions.has(extension)) return 'egp';
    return undefined;
}

export async function activeFileKind() {
    const uri = activeUri();
    return uri ? fileKind(uri) : undefined;
}
