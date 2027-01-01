import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { activeUri } from '../../ui/activeFile';
import { forAgent } from '../../workflow/agentResult';
import { settingsForCommand } from '../../config/configuration';
import { assertWithinRoots } from '../../workflow/destinations';
import { drawingFontPaths } from '../editor/drawingFonts';
import { t } from '../../core/localization';
import { message } from '../../core/model';
import { runProcess } from '../../runtime/processRunner';
import { convertPdfToDxf, inspectPdf } from './pdfInspection';

type PdfInput = { file?: string; page?: number };
type DxfInput = PdfInput & { output: string; scale: number; inspectInMiniCAD?: boolean };

export function registerPdfTools(
    context: vscode.ExtensionContext,
    requireTrust: () => void,
    outputChannel: vscode.OutputChannel,
) {
    const result = (value: unknown) =>
        new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(JSON.stringify(value))]);
    async function resolveInput(input: PdfInput) {
        requireTrust();
        const roots = (vscode.workspace.workspaceFolders ?? []).map(({ uri }) => uri.fsPath);
        const active = activeUri();
        const root = (active && vscode.workspace.getWorkspaceFolder(active)?.uri.fsPath) || roots[0];
        if (!root) throw new Error(t('Open a workspace folder before running CAD/CAM noninteractively.'));
        const file = input?.file ? path.resolve(root, input.file) : active?.fsPath;
        if (!file || path.extname(file).toLowerCase() !== '.pdf') {
            throw new Error(t('Choose a PDF file in the workspace.'));
        }
        const page = input?.page ?? 1;
        if (!Number.isSafeInteger(page) || page < 1) throw new Error(t('Enter a positive PDF page number.'));
        await assertWithinRoots(roots, [file]);
        const source = await realpath(file);
        await assertWithinRoots(roots, [source]);
        return { roots, root, source, page };
    }

    async function cancellable<T>(token: vscode.CancellationToken, run: (signal: AbortSignal) => Promise<T>) {
        const controller = new AbortController();
        const listener = token.onCancellationRequested(() => controller.abort());
        if (token.isCancellationRequested) controller.abort();
        try {
            return await run(controller.signal);
        } finally {
            listener.dispose();
        }
    }

    context.subscriptions.push(
        vscode.lm.registerTool<PdfInput>('cadcam_inspect_pdf', {
            async invoke({ input }, token) {
                const { source, page } = await resolveInput(input);
                const inspection = await cancellable(token, (signal) =>
                    inspectPdf(context.extensionUri.fsPath, source, page, signal),
                );
                return result({ file: source, result: inspection });
            },
        }),
        vscode.lm.registerTool<DxfInput>('cadcam_convert_pdf_to_dxf', {
            prepareInvocation: ({ input }) => ({
                invocationMessage: t('Converting a PDF page to {0}', input.output),
                confirmationMessages: {
                    title: t('Convert PDF to DXF'),
                    message: t(
                        'Convert page {0} to {1} at scale {2}? An existing output will be replaced.',
                        String(input.page ?? 1),
                        input.output,
                        String(input.scale),
                    ),
                },
            }),
            async invoke({ input }, token) {
                const { roots, root, source, page } = await resolveInput(input);
                if (typeof input.output !== 'string' || path.extname(input.output).toLowerCase() !== '.dxf') {
                    throw new Error(t('Specify a DXF output path in the workspace.'));
                }
                if (!Number.isFinite(input.scale) || input.scale <= 0) {
                    throw new Error(t('Enter a positive PDF drawing scale.'));
                }
                const output = path.resolve(root, input.output);
                await assertWithinRoots(roots, [output]);
                const conversion = await cancellable(token, (signal) =>
                    convertPdfToDxf(
                        context.extensionUri.fsPath,
                        source,
                        output,
                        page,
                        input.scale,
                        signal,
                        vscode.workspace
                            .getConfiguration('cadcam.pdf', vscode.Uri.file(source))
                            .get<boolean>('gostStrokes', false),
                        drawingFontPaths(context.extensionUri, vscode.Uri.file(source)),
                    ),
                );
                if (input.inspectInMiniCAD === false || token.isCancellationRequested) return result(conversion);
                try {
                    const settings = await settingsForCommand(vscode.Uri.file(output));
                    const args = ['inspect', output, '--json'];
                    const step = await cancellable(token, (signal) =>
                        runProcess(settings.launchers.minicad, args, settings.workingDirectory, {
                            signal,
                            log: (text) => outputChannel.append(text),
                        }),
                    );
                    const inspection = forAgent({
                        status: token.isCancellationRequested ? 'cancelled' : step.exitCode === 0 ? 'ok' : 'error',
                        files: [],
                        steps: [{ ...step, app: 'minicad', args }],
                    });
                    return result({ ...conversion, miniCadInspection: inspection });
                } catch (error) {
                    return result({ ...conversion, miniCadInspection: { status: 'error', error: message(error) } });
                }
            },
        }),
    );
}
