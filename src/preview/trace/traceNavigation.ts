import * as vscode from 'vscode';

interface Trace {
    id: number;
    source?: vscode.TextDocument;
    version?: number;
}

export class TraceNavigation {
    private trace?: Trace;
    private readonly cursor: vscode.Disposable;

    constructor(
        private readonly uri: vscode.Uri,
        highlight: (id: number, line: number) => void,
    ) {
        this.cursor = vscode.window.onDidChangeTextEditorSelection(({ textEditor }) => {
            const trace = this.trace;
            if (trace && this.matches(trace, textEditor.document))
                highlight(trace.id, textEditor.selection.active.line + 1);
        });
    }

    reset() {
        this.trace = undefined;
    }

    activate(id: number, source?: vscode.TextDocument) {
        this.trace = { id, source, version: source?.version };
    }

    private matches(trace: Trace, source: vscode.TextDocument) {
        if (this.trace !== trace || source.isClosed || source.uri.toString() !== this.uri.toString()) return false;
        // A disk trace may be created before the first text editor opens.
        if (!trace.source) {
            if (source.isDirty) return false;
            trace.source = source;
            trace.version = source.version;
        }
        return trace.source === source && trace.version === source.version;
    }

    async navigate(type: 'pickLine' | 'revealTraceLine', id: number, line: unknown) {
        const trace = this.trace;
        if (!trace || trace.id !== id || typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1) return;
        const valid = (doc: vscode.TextDocument) => this.matches(trace, doc) && line <= doc.lineCount;
        if (type === 'revealTraceLine') {
            for (const editor of vscode.window.visibleTextEditors) {
                if (valid(editor.document))
                    editor.revealRange(editor.document.lineAt(line - 1).range, vscode.TextEditorRevealType.InCenter);
            }
            return;
        }
        const source = await vscode.workspace.openTextDocument(this.uri);
        if (!valid(source)) return;
        const editor =
            vscode.window.visibleTextEditors.find((e) => e.document === source) ??
            (await vscode.window.showTextDocument(source, vscode.ViewColumn.Beside, true));
        if (editor.document !== source || !valid(source)) return;
        const range = source.lineAt(line - 1).range;
        editor.selection = new vscode.Selection(range.start, range.end);
        editor.revealRange(range, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
    }

    dispose() {
        this.reset();
        this.cursor.dispose();
    }
}
