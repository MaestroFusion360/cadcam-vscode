import { root, out, translate } from '../configuration';
import { isWebMessage, type Session } from '../sessions';
import { Uri, shim, loadOut } from '../vscodeShim';
import { insideRoot, webviewUri } from '../security';
import { assetsFiles } from '../assets';
import { egpSettings } from '../launchers';
import { existsSync, readFileSync } from 'node:fs';
import { traceTools } from '../views/toolLibrary';
import * as path from 'node:path';
export async function createPreview(sessionState: Session, file: string) {
    const absolute = path.resolve(root, file);
    if (!insideRoot(absolute)) throw Object.assign(Error('Outside repository'), { code: 'OUTSIDE_REPOSITORY' });
    let traceController: AbortController | undefined;
    const { previewHtml } = loadOut('preview/editor/previewHtml.js');
    const { previewFormat } = loadOut('preview/editor/previewFormats.js');
    const { drawingFontUrls } = loadOut('preview/editor/drawingFonts.js');
    const { readCncProject } = loadOut('minicad/zip.js');
    if (!existsSync(absolute)) throw Error('File not found: ' + file);
    const assetsDir = path.join(out, 'preview', 'webview', assetsFiles().revision);
    const format = previewFormat(absolute);
    shim.__pendingSession = sessionState;
    const panel = shim.window.createWebviewPanel('cadcam.engineeringPreview', 'Preview');
    shim.__pendingSession = undefined;
    sessionState.panel = panel;
    const webview = panel.webview;
    const fonts =
        format === 'drawing' ? await drawingFontUrls(webview, [Uri.file(path.join(root, 'resources', 'fonts'))]) : '';
    const html = previewHtml(
        webview,
        Uri.file(assetsDir),
        Uri.file(path.join(out, 'preview', 'pdfjs')),
        {
            uri: Uri.file(absolute),
            format,
        },
        undefined,
        fonts,
    );
    sessionState.onMessage = async (message) => {
        if (!isWebMessage(message)) return;
        if (!message || typeof message !== 'object') return;
        if ((message.type === 'load' || message.type === 'sourceText') && !insideRoot(absolute)) {
            sessionState.send({ type: 'error', id: message.id, message: 'Outside repository' });
            return;
        }
        if (
            absolute.toLowerCase().endsWith('.cnc') &&
            [
                'camAction',
                'camExcel',
                'camStock',
                'camPostprocess',
                'camSaveStock',
                'camTools',
                'camLibraryTool',
                'camLibrarySaveTool',
            ].includes(message.type)
        ) {
            const reason = translate('Browser preview only');
            const finish = loadOut('runtime/diagnostics.js').monitor(
                sessionState.send,
                'Web · CAM · ' + (message.action || message.type),
            );
            finish(reason);
            if (['camTools', 'camLibraryTool', 'camLibrarySaveTool', 'camSaveStock'].includes(message.type)) {
                sessionState.send({
                    type: message.type === 'camSaveStock' ? 'camSaveStockDone' : message.type + 'Result',
                    id: message.id,
                    status: 'error',
                    message: reason,
                });
                return;
            }
            sessionState.send(
                ['camAction', 'camPostprocess'].includes(message.type)
                    ? { type: 'camIdle', message: reason }
                    : {
                          type: 'camResult',
                          id: message.id,
                          status: 'error',
                          action: message.type === 'camExcel' ? 'excel' : 'stock',
                          message: reason,
                      },
            );
            return;
        }
        if (message.type === 'load') {
            traceController?.abort();
            const active = new AbortController();
            traceController = active;
            const finish =
                format === 'nc'
                    ? loadOut('runtime/diagnostics.js').monitor(sessionState.send, 'EGP · trace', active.signal)
                    : undefined;
            try {
                if (format === 'nc') {
                    const { loadNcTrace } = loadOut('preview/trace/loadNcTrace.js');
                    const settings = egpSettings();
                    const language = ['fanuc_mill', 'fanuc_turn'].includes(message.language ?? '')
                        ? message.language
                        : 'auto';
                    const result = await loadNcTrace(
                        absolute,
                        settings,
                        language,
                        { signal: active.signal, log: () => {} },
                        { arcType: message.arcType },
                    );
                    sessionState.send({ type: 'data', id: message.id, ...result });
                } else if (absolute.toLowerCase().endsWith('.cnc')) {
                    const { drawing, cam } = readCncProject(readFileSync(absolute));
                    sessionState.send({
                        type: 'data',
                        id: message.id,
                        project: { drawing: Uint8Array.from(drawing).buffer, cam: Uint8Array.from(cam).buffer },
                    });
                } else {
                    sessionState.send({ type: 'data', id: message.id, url: webviewUri(Uri.file(absolute)) });
                }
            } catch (error) {
                finish?.(error);
                if (!active.signal.aborted)
                    sessionState.send({
                        type: 'error',
                        id: message.id,
                        message: String(error instanceof Error ? error.message : error),
                    });
            } finally {
                finish?.();
            }
        } else if (message.type === 'traceTools' && format === 'nc') {
            try {
                sessionState.send({ type: 'traceToolsResult', id: message.id, tools: await traceTools() });
            } catch (error) {
                sessionState.send({
                    type: 'traceToolsResult',
                    id: message.id,
                    message: error instanceof Error ? error.message : String(error),
                });
            }
        } else if (message.type === 'kinematicsProfiles') {
            sessionState.send({ type: 'kinematicsProfiles', profiles: [] });
        } else if (message.type === 'nativeState') {
            sessionState.send({
                type: 'nativeState',
                id: message.id,
                available: false,
                message: 'Not available in dev-web',
            });
        } else if (message.type === 'exportPdfDxf') {
            sessionState.send({ type: 'exportDxfDone', id: message.id });
        } else if (message.type === 'export') {
            sessionState.send({ type: 'exportDone', id: message.id });
        } else if (message.type === 'sourceText') {
            sessionState.send({
                type: 'sourceText',
                id: message.id,
                text: format === 'nc' ? readFileSync(absolute, 'utf8') : undefined,
                diagnostic: message.diagnostic === true,
            });
        }
    };
    return html;
}
