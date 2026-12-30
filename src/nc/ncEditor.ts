import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { settingsForCommand } from '../config/configuration';
import { record } from '../core/model';
import { runProcess, checkCancelled } from '../runtime/processRunner';
import { isPreviewExtension, previewFormat } from '../preview/editor/previewFormats';
import { ncTokens } from './ncSyntax';
import { t } from '../core/localization';

function ncFile(doc: vscode.TextDocument) {
    return doc.uri.scheme === 'file' && isPreviewExtension(doc.fileName) && previewFormat(doc.fileName) === 'nc';
}

export function registerNcEditor(context: vscode.ExtensionContext, trust: () => void, output: vscode.OutputChannel) {
    const styles = [
        ['#ff0000', '#f48771'],
        ['#2ecc71', '#89d185'],
        ['#0000ff', '#569cd6'],
        ['#727272', '#b0b0b0'],
        ['#875300', '#dcdcaa'],
        ['#7c2890', '#c586c0'],
        ['#005f88', '#9cdcfe'],
        ['#864300', '#ce9178'],
    ].map(([light, dark]) =>
        vscode.window.createTextEditorDecorationType({ light: { color: light }, dark: { color: dark } }),
    );
    const states = new WeakMap<vscode.TextDocument, number[]>();
    function decorate(editor: vscode.TextEditor) {
        const doc = editor.document;
        if (!ncFile(doc)) return;
        const dialect = path.extname(doc.fileName).slice(1).toLowerCase();
        const ranges = styles.map(() => [] as vscode.Range[]);
        if (
            dialect !== 'h' ||
            /^\s*(?:\d+\s+)?BEGIN\s+PGM\b/im.test(
                doc.getText(new vscode.Range(0, 0, Math.min(15, doc.lineCount - 1), 1000)),
            )
        ) {
            const modes = states.get(doc) ?? [0];
            states.set(doc, modes);
            for (const view of editor.visibleRanges) {
                for (let row = modes.length - 1; row < view.start.line; row++)
                    modes.push(ncTokens(doc.lineAt(row).text, dialect, modes[row]).motion);
                for (let row = view.start.line; row <= view.end.line && row < doc.lineCount; row++) {
                    const block = ncTokens(doc.lineAt(row).text, dialect, modes[row]);
                    modes[row + 1] = block.motion;
                    for (const [kind, start, end] of block.ranges)
                        ranges[kind].push(new vscode.Range(row, start, row, end));
                }
            }
        }
        styles.forEach((style, i) => editor.setDecorations(style, ranges[i]));
    }
    context.subscriptions.push(
        ...styles,
        vscode.window.onDidChangeTextEditorVisibleRanges((e) => decorate(e.textEditor)),
        vscode.window.onDidChangeVisibleTextEditors((editors) => editors.forEach(decorate)),
        vscode.workspace.onDidChangeTextDocument((e) => {
            if (!e.contentChanges.length || !ncFile(e.document)) return;
            const modes = states.get(e.document);
            if (modes)
                for (const change of e.contentChanges)
                    modes.length = Math.min(modes.length, change.range.start.line + 1);
            for (const editor of vscode.window.visibleTextEditors) if (editor.document === e.document) decorate(editor);
        }),
    );
    vscode.window.visibleTextEditors.forEach(decorate);
    const problems = vscode.languages.createDiagnosticCollection('EGP');
    const history = new WeakMap<
        vscode.TextDocument,
        { statistics: unknown; diagnostics: unknown[]; language: unknown }
    >();
    async function analyze(token?: vscode.CancellationToken) {
        trust();
        const doc = vscode.window.activeTextEditor?.document;
        if (!doc || !ncFile(doc)) throw new Error(t('Open an NC program in the text editor.'));
        const version = doc.version;
        const text = doc.getText();
        const settings = await settingsForCommand(doc.uri);
        const temporary = await mkdtemp(path.join(tmpdir(), 'cadcam-analysis-'));
        const cancel = new AbortController();
        const listener = token?.onCancellationRequested(() => cancel.abort());
        try {
            if (token?.isCancellationRequested) cancel.abort();
            const file = path.join(temporary, 'source' + path.extname(doc.fileName));
            const destination = path.join(temporary, 'report.json');
            await writeFile(file, text);
            const step = await runProcess(
                settings.launchers.egp,
                ['analyze', file, '-o', destination],
                settings.workingDirectory,
                { signal: cancel.signal, log: (value) => output.append(value) },
            );
            checkCancelled(cancel.signal);
            let report: unknown;
            try {
                report = JSON.parse(await readFile(destination, 'utf8'));
            } catch (error) {
                checkCancelled(cancel.signal);
                if (step.exitCode !== 0 || step.signal) {
                    throw new Error(
                        t(
                            'EGP analysis failed ({0}): {1}',
                            String(step.signal ?? step.exitCode),
                            (step.stderr.trim() || step.stdout.trim()).slice(-1000),
                        ),
                        { cause: error },
                    );
                }
                throw error;
            }
            checkCancelled(cancel.signal);
            if (doc.version !== version || doc.isClosed)
                throw new Error(t('The program changed during analysis. Run again.'));
            if (!record(report) || !Array.isArray(report.diagnostics))
                throw new Error(t('Invalid EGP analysis report.'));
            const entries: vscode.Diagnostic[] = [];
            const diagnostics = [...report.diagnostics, ...(Array.isArray(report.review) ? report.review : [])];
            for (const item of diagnostics) {
                if (!record(item) || typeof item.message !== 'string') continue;
                const line =
                    typeof item.line === 'number' &&
                    Number.isSafeInteger(item.line) &&
                    item.line > 0 &&
                    item.line <= doc.lineCount
                        ? item.line - 1
                        : 0;
                const severity =
                    item.severity === 'error'
                        ? vscode.DiagnosticSeverity.Error
                        : item.severity === 'warning'
                          ? vscode.DiagnosticSeverity.Warning
                          : vscode.DiagnosticSeverity.Information;
                const problem = new vscode.Diagnostic(doc.lineAt(line).range, item.message, severity);
                problem.source = 'EGP';
                if (typeof item.code === 'string') problem.code = item.code;
                entries.push(problem);
            }
            problems.set(doc.uri, entries);
            const current = {
                version,
                exitCode: step.exitCode,
                status: report.status,
                language: report.language,
                complete: report.complete,
                statistics: report.statistics,
                diagnostics,
            };
            const previous = history.get(doc);
            history.set(doc, current);
            const delta: Record<string, number> = {};
            if (
                previous &&
                previous.language === current.language &&
                record(previous.statistics) &&
                record(current.statistics)
            ) {
                for (const key of [
                    'total_length',
                    'rapid_length',
                    'feed_length',
                    'known_time_min',
                    'motion_count',
                    'unknown_time_motion_count',
                ]) {
                    const before = previous.statistics[key],
                        after = current.statistics[key];
                    if (typeof before === 'number' && typeof after === 'number') delta[key] = after - before;
                }
                delta.findings = diagnostics.length - previous.diagnostics.length;
            }
            return { file: doc.fileName, previous, current, delta };
        } finally {
            listener?.dispose();
            await rm(temporary, { recursive: true, force: true });
        }
    }
    context.subscriptions.push(
        problems,
        vscode.workspace.onDidChangeTextDocument((e) => {
            if (e.contentChanges.length) problems.delete(e.document.uri);
        }),
        vscode.workspace.onDidCloseTextDocument((doc) => problems.delete(doc.uri)),
        vscode.commands.registerCommand('cadcam.analyzeEditor', async () => {
            const result = await analyze();
            output.appendLine(JSON.stringify(result, null, 2));
            output.show(true);
            return result;
        }),
        vscode.lm.registerTool('cadcam_analyze_editor', {
            async invoke(_, token) {
                return new vscode.LanguageModelToolResult([
                    new vscode.LanguageModelTextPart(JSON.stringify(await analyze(token))),
                ]);
            },
        }),
    );
}
