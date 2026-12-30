import * as vscode from 'vscode';
import * as path from 'node:path';
import type { CamSession } from '../cam/camSession';
import type { Settings } from '../../core/model';
import type { PreviewLanguage } from './previewLaunch';
import type { PreviewFormat } from './previewFormats';
import type { RunContext } from '../../runtime/processRunner';
import { readBoundedFile } from '../../runtime/readBoundedFile';
import { readCncProject } from '../../minicad/zip';
import { loadNcTrace } from '../trace/loadNcTrace';
import { t } from '../../core/localization';
import type { PreviewLoadRequest } from './previewMessages';

type Format = PreviewFormat;
type Language = PreviewLanguage;
export type PreviewDocument = vscode.CustomDocument &
    ({ format: Exclude<Format, 'nc'>; settings?: Settings } | { format: 'nc'; settings: Settings });
export function requestedLanguage(value: unknown): Language {
    return value === 'fanuc_mill' || value === 'fanuc_turn' ? value : 'auto';
}

export async function loadPreviewData(
    document: PreviewDocument,
    webview: vscode.Webview,
    request: PreviewLoadRequest,
    profiles: readonly string[] | undefined,
    context: RunContext,
    session?: CamSession,
) {
    const { uri } = document;
    if (document.format === 'drawing' && path.extname(uri.fsPath).toLowerCase() === '.cnc') {
        const data = session?.working ?? (await readBoundedFile(uri.fsPath, 64 * 1024 * 1024, context.signal));
        const { drawing, cam } = readCncProject(data);
        context.signal.throwIfAborted();
        session?.loaded(data);
        return { data: { project: { drawing: Uint8Array.from(drawing).buffer, cam: Uint8Array.from(cam).buffer } } };
    }
    if (document.format !== 'nc') {
        const url = webview
            .asWebviewUri(uri)
            .with({ query: 'v=' + Date.now() })
            .toString();
        return { data: { url } };
    }
    const kinematics =
        typeof request.kinematics === 'string' && profiles?.includes(request.kinematics)
            ? request.kinematics
            : undefined;
    const language = kinematics ? 'fanuc_mill' : requestedLanguage(request.language);
    const findSource = () => vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString());
    const source = findSource();
    const version = source?.version;
    const data = await loadNcTrace(uri.fsPath, document.settings, language, context, {
        arcType: request.arcType,
        buffer: source?.isDirty ? source.getText() : undefined,
        kinematics,
    });
    context.signal.throwIfAborted();
    if (source ? source.isClosed || source.version !== version : findSource()?.isDirty)
        throw Error(t('The program changed during analysis. Run again.'));
    return { data, source };
}
