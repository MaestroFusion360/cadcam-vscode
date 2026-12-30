import * as path from 'node:path';
import * as vscode from 'vscode';
import { Preset } from '../core/model';
import { t } from '../core/localization';
import { RecipeSource, readUserPresetDefinition, saveUserPresetDefinition } from './recipeStore';

const scheme = 'cadcam-scenario';

export async function savePendingScenario(folder: string, id: string) {
    const query = (
        vscode.workspace.workspaceFolders?.find(({ uri }) => path.relative(uri.fsPath, folder) === '')?.uri ??
        vscode.Uri.file(folder)
    ).toString();
    const documents = vscode.workspace.textDocuments.filter(
        (document) =>
            document.isDirty &&
            document.uri.scheme === scheme &&
            document.uri.query === query &&
            document.uri.path.startsWith(`/${id}/`),
    );
    for (const document of documents) {
        if (!(await document.save())) {
            throw new Error(t('Save the scenario before running it.'));
        }
    }
    return documents.length > 0;
}

// A virtual file system lets VS Code use its normal JSON editor, dirty state,
// Save and Revert without creating individual files on disk.
export class ScenarioEditor implements vscode.FileSystemProvider, vscode.Disposable {
    private readonly changes = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    private readonly modified = new Map<string, number>();
    readonly onDidChangeFile = this.changes.event;

    constructor(
        private readonly sourceFor: (folder: string) => RecipeSource,
        private readonly requireTrust: () => void,
        private readonly refresh: () => void,
    ) {}

    async open(folder: vscode.Uri, preset: Preset) {
        const query = folder.toString();
        const name = preset.name.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100);
        const uri =
            vscode.workspace.textDocuments.find(
                (document) =>
                    document.uri.scheme === scheme &&
                    document.uri.query === query &&
                    this.id(document.uri) === preset.id,
            )?.uri ?? vscode.Uri.from({ scheme, path: `/${preset.id}/${name}.json`, query });
        const document = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(document, { preview: false });
    }

    private id(uri: vscode.Uri) {
        return /^\/([a-z0-9][a-z0-9-]*)\/[^/]+\.json$/.exec(uri.path)?.[1];
    }

    private target(uri: vscode.Uri) {
        const id = this.id(uri);
        if (!id) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }
        return { id, source: this.sourceFor(uri.query) };
    }

    async readFile(uri: vscode.Uri): Promise<Uint8Array> {
        const { id, source } = this.target(uri);
        const definition = await readUserPresetDefinition(source, id);
        if (definition === undefined) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }
        return Buffer.from(definition, 'utf8');
    }

    async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
        if (uri.path === '/' || /^\/[a-z0-9][a-z0-9-]*$/.test(uri.path)) {
            return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
        }
        const content = await this.readFile(uri);
        return {
            type: vscode.FileType.File,
            ctime: 0,
            mtime: this.modified.get(uri.toString()) ?? 0,
            size: content.byteLength,
        };
    }

    async writeFile(uri: vscode.Uri, content: Uint8Array, options: { create: boolean; overwrite: boolean }) {
        this.requireTrust();
        const { id, source } = this.target(uri);
        const key = uri.toString();
        if ((await readUserPresetDefinition(source, id)) === undefined) {
            throw vscode.FileSystemError.FileNotFound(uri);
        }
        if (!options.overwrite) {
            throw vscode.FileSystemError.FileExists(uri);
        }
        // Validate and commit before reporting success. Invalid JSON leaves the
        // previous SQLite row untouched and VS Code keeps the document dirty.
        await saveUserPresetDefinition(source, id, Buffer.from(content).toString('utf8'), true);
        this.modified.set(key, Math.max(Date.now(), (this.modified.get(key) ?? 0) + 1));
        this.changes.fire([{ type: vscode.FileChangeType.Changed, uri }]);
        this.refresh();
    }

    // Only the sidebar can create or delete scenarios. In particular, a stale
    // editor cannot recreate a scenario deleted from the sidebar.
    deleted(folder: vscode.Uri, id?: string) {
        const events: vscode.FileChangeEvent[] = [];
        for (const document of vscode.workspace.textDocuments) {
            const uri = document.uri;
            if (uri.scheme === scheme && uri.query === folder.toString() && (id === undefined || this.id(uri) === id)) {
                this.modified.delete(uri.toString());
                events.push({ type: vscode.FileChangeType.Deleted, uri });
            }
        }
        if (events.length) {
            this.changes.fire(events);
        }
    }

    watch(): vscode.Disposable {
        return new vscode.Disposable(() => undefined);
    }

    readDirectory(): [string, vscode.FileType][] {
        return [];
    }

    createDirectory(uri: vscode.Uri): void {
        throw vscode.FileSystemError.NoPermissions(uri);
    }

    delete(uri: vscode.Uri): void {
        throw vscode.FileSystemError.NoPermissions(uri);
    }

    rename(oldUri: vscode.Uri): void {
        throw vscode.FileSystemError.NoPermissions(oldUri);
    }

    closed(document: vscode.TextDocument) {
        if (document.uri.scheme === scheme) {
            this.modified.delete(document.uri.toString());
        }
    }

    dispose() {
        this.changes.dispose();
        this.modified.clear();
    }
}

export function registerScenarioEditor(
    context: vscode.ExtensionContext,
    sourceFor: (folder: string) => RecipeSource,
    requireTrust: () => void,
    refresh: () => void,
) {
    const editor = new ScenarioEditor(sourceFor, requireTrust, refresh);
    context.subscriptions.push(
        editor,
        vscode.workspace.registerFileSystemProvider(scheme, editor, { isCaseSensitive: true }),
        vscode.workspace.onDidCloseTextDocument((document) => editor.closed(document)),
    );
    return editor;
}
