import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

export function toolLibraryDatabase(): string | undefined {
    const value = vscode.workspace.getConfiguration('cadcam').get<string>('toolLibrary.database', '').trim();
    if (!value) return undefined;
    const filename = value.startsWith('~/') || value.startsWith('~\\') ? path.join(homedir(), value.slice(2)) : value;
    if (!path.isAbsolute(filename)) throw Error('Tool library database setting must be an absolute path.');
    return filename;
}
