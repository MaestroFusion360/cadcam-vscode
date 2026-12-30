import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../../core/localization';
import { message } from '../../core/model';
import type { CamSession } from './camSession';
import type { PreviewWebviewRequest, PreviewHostMessage } from '../editor/previewMessages';

type Request = Extract<PreviewWebviewRequest, { type: 'camExcel' | 'camStock' }>;
type Result = Omit<Extract<PreviewHostMessage, { type: 'camResult' }>, 'type' | 'id' | 'action' | 'camState'>;

export function camError(error: unknown) {
    const detail = message(error);
    if (/Regenerate this operation/.test(detail))
        return t('Recalculate the affected operations before stock removal.') + '\n' + detail;
    if (/tool is used by operations/i.test(detail))
        return t('Choose another tool in the affected operations before removing this tool.') + '\n' + detail;
    if (/invalid choice[^\n]*(?:export-excel|stock-removal)/i.test(detail))
        return t('Update the configured MiniCAD launcher to 0.9.40 or later.') + '\n' + detail;
    return t('CAM action failed: {0}', detail);
}

/** Native output is staged locally; only a completed workbook reaches the selected URI. */
export async function exportCam(
    session: CamSession,
    uri: vscode.Uri,
    request: Request,
    signal: AbortSignal,
): Promise<Result> {
    signal.throwIfAborted();
    const destination =
        request.type === 'camExcel'
            ? await vscode.window.showSaveDialog({
                  title: t('Export CAM Excel'),
                  defaultUri: vscode.Uri.file(
                      path.join(path.dirname(uri.fsPath), path.parse(uri.fsPath).name + '.xlsx'),
                  ),
                  filters: { Excel: ['xlsx'] },
              })
            : undefined;
    signal.throwIfAborted();
    if (request.type === 'camExcel' && !destination) return { status: 'cancelled' };
    if (destination && !destination.path.toLowerCase().endsWith('.xlsx')) throw new Error(t('Choose an XLSX file.'));
    const directory = await mkdtemp(path.join(tmpdir(), 'cadcam-export-'));
    try {
        if (request.type === 'camExcel') {
            const output = path.join(directory, 'report.xlsx');
            await session.exportExcel(output, signal);
            const bytes = await readFile(output);
            signal.throwIfAborted();
            await vscode.workspace.fs.writeFile(destination!, bytes);
            return { status: 'ok', message: t('CAM Excel exported.') };
        }
        const output = path.join(directory, 'remaining.stl');
        const report = await session.stock(request.ids, output, signal);
        const bytes = Uint8Array.from(await readFile(output)).buffer;
        signal.throwIfAborted();
        return { status: 'ok', stock: { bytes, report } };
    } finally {
        await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
}
