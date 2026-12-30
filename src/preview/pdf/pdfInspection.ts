import { rename, mkdtemp, open, rmdir, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { oneShotWorker } from '../../runtime/oneShotWorker';
import { t } from '../../core/localization';
import { record } from '../../core/model';

const maxPdfBytes = 32 * 1024 * 1024;

export async function inspectPdf(
    extensionRoot: string,
    file: string,
    page: number,
    signal: AbortSignal,
    scale?: number,
    gostStrokes = false,
    fontDirectories: readonly string[] = [],
) {
    signal.throwIfAborted();
    const handle = await open(file, 'r');
    let data: Uint8Array<ArrayBuffer>;
    try {
        const stat = await handle.stat();
        const { size, mtimeMs } = stat;
        if (!stat.isFile() || size < 1 || size > maxPdfBytes) {
            throw new Error(t('Choose a non-empty PDF file no larger than 32 MiB.'));
        }
        data = new Uint8Array(size);
        let offset = 0;
        while (offset < size) {
            signal.throwIfAborted();
            const { bytesRead } = await handle.read(data, offset, size - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        const final = await handle.stat();
        if (offset !== size || final.size !== size || final.mtimeMs !== mtimeMs) {
            throw new Error(t('The PDF changed while it was being read. Try again.'));
        }
    } finally {
        await handle.close();
    }

    signal.throwIfAborted();
    return oneShotWorker<unknown>(
        path.join(extensionRoot, 'out', 'preview', 'pdfjs', 'inspect.mjs'),
        {
            workerData: { data: data.buffer, page, scale, gostStrokes, fontDirectories },
            transferList: [data.buffer],
            resourceLimits: { maxOldGenerationSizeMb: 256 },
        },
        30000,
        { timeout: t('PDF inspection timed out.'), exit: t('PDF inspection stopped before returning a result.') },
        signal,
    );
}

export async function convertPdfToDxf(
    extensionRoot: string,
    file: string,
    output: string,
    page: number,
    scale: number,
    signal: AbortSignal,
    gostStrokes = false,
    fontDirectories: readonly string[] = [],
) {
    const result = await inspectPdf(extensionRoot, file, page, signal, scale, gostStrokes, fontDirectories);
    if (record(result) && typeof result.pageCount === 'number' && page > result.pageCount) {
        throw new Error(t('PDF page {0} is outside the document, which has {1} pages.', page, result.pageCount));
    }
    if (!record(result) || !record(result.conversion) || typeof result.conversion.dxf !== 'string') {
        throw new Error(t('This PDF page has no convertible vector geometry.'));
    }
    const { dxf, ...summary } = result.conversion;
    signal.throwIfAborted();
    const temporary = await mkdtemp(path.join(path.dirname(output), '.cadcam-pdf-'));
    const staging = path.join(temporary, 'page.dxf');
    try {
        await writeFile(staging, dxf, { signal });
        signal.throwIfAborted();
        await rename(staging, output);
    } finally {
        await unlink(staging).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        await rmdir(temporary);
    }
    return { file, output, page, pageCount: result.pageCount, scale, ...summary };
}
