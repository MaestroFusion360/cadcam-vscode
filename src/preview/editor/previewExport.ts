import { realpath } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { t } from '../../core/localization';
import { record } from '../../core/model';
import type { PreviewFormat } from './previewFormats';
import type { PreviewExportRequest } from './previewMessages';

export function buildPdf(
    jpegBytes: Uint8Array,
    width: number,
    height: number,
    sheet?: { widthMm: number; heightMm: number },
): Uint8Array {
    if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
        throw new RangeError('PDF image dimensions must be positive integers.');
    }
    const w = sheet ? (sheet.widthMm * 72) / 25.4 : width * 0.75;
    const h = sheet ? (sheet.heightMm * 72) / 25.4 : height * 0.75;
    if (![w, h].every((value) => Number.isFinite(value) && value > 0)) throw new RangeError('Invalid PDF page size.');
    const scale = Math.min(1, 14400 / Math.max(w, h));
    const pageWidth = Math.max(1, w * scale).toFixed(3);
    const pageHeight = Math.max(1, h * scale).toFixed(3);
    const paint = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Image Do\nQ\n`;
    const chunks: Uint8Array[] = [];
    const offsets = [0];
    let length = 0;
    function append(value: string | Uint8Array) {
        const bytes = typeof value === 'string' ? Buffer.from(value, 'latin1') : value;
        chunks.push(bytes);
        length += bytes.length;
    }
    function object(...body: (string | Uint8Array)[]) {
        const id = offsets.length;
        offsets.push(length);
        append(`${id} 0 obj\n`);
        body.forEach(append);
        append('\nendobj\n');
    }

    append('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    object('<< /Type /Catalog /Pages 2 0 R >>');
    object('<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
    object(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Image 4 0 R >> >> /Contents 5 0 R >>`,
    );
    object(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.byteLength} >>\nstream\n`,
        jpegBytes,
        '\nendstream',
    );
    object(`<< /Length ${paint.length} >>\nstream\n${paint}endstream`);
    const xref = length;
    append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
    for (const offset of offsets.slice(1)) append(`${String(offset).padStart(10, '0')} 00000 n \n`);
    append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return Buffer.concat(chunks, length);
}

export function exportBytes(
    format: 'svg' | 'pdf' | 'txt',
    data: unknown,
    document: { uri: vscode.Uri; format: PreviewFormat },
) {
    if (format === 'txt') {
        if (!record(data) || data.kind !== 'text' || typeof data.text !== 'string') {
            throw new Error(t('Invalid preview export data.'));
        }
        return Buffer.from(data.text, 'utf8');
    }
    if (!record(data) || !(data.bytes instanceof ArrayBuffer) || !data.bytes.byteLength) {
        throw new Error(t('Invalid preview export data.'));
    }
    const bytes = Buffer.from(data.bytes);
    if (format === 'svg' && data.kind === 'svg' && document.format === 'drawing') return bytes;
    const { width, height } = data;
    if (
        data.kind !== 'jpeg' ||
        typeof width !== 'number' ||
        typeof height !== 'number' ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        bytes[0] !== 0xff ||
        bytes[1] !== 0xd8
    ) {
        throw new Error(t('Invalid preview export data.'));
    }
    if (format === 'pdf') {
        const { widthMm, heightMm } = data;
        if (document.format === 'drawing' && typeof widthMm === 'number' && typeof heightMm === 'number')
            return buildPdf(bytes, width, height, { widthMm, heightMm });
        return buildPdf(bytes, width, height);
    }
    return Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="data:image/jpeg;base64,${bytes.toString('base64')}"/></svg>`,
        'utf8',
    );
}

export async function savePreview(
    document: { uri: vscode.Uri; format: PreviewFormat },
    request: PreviewExportRequest,
    format: 'svg' | 'pdf' | 'txt',
) {
    const file = document.uri.fsPath;
    const name =
        typeof request.name === 'string' &&
        path.basename(request.name) === request.name &&
        path.extname(request.name) === `.${format}`
            ? request.name
            : `${path.parse(file).name}-preview.${format}`;
    const destination = await vscode.window.showSaveDialog({
        title: t('Save preview'),
        defaultUri: vscode.Uri.file(path.join(path.dirname(file), name)),
        filters: { [format.toUpperCase()]: [format] },
    });
    if (!destination) return;
    if (destination.scheme === 'file') {
        const [original, target] = await Promise.all([
            realpath(file),
            realpath(destination.fsPath).catch((error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error;
                return destination.fsPath;
            }),
        ]);
        if (path.relative(original, target) === '') throw new Error(t('Choose a different file for the export.'));
    }
    await vscode.workspace.fs.writeFile(destination, exportBytes(format, request.data, document));
    void vscode.window.showInformationMessage(t('Preview exported to {0}.', destination.fsPath));
}
