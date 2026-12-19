import { link, mkdtemp, open, rmdir, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { t } from '../localization';
import { record } from '../model';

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
    return new Promise<unknown>((resolve, reject) => {
        const worker = new Worker(path.join(extensionRoot, 'out', 'preview', 'pdfjs', 'inspect.mjs'), {
            workerData: { data: data.buffer, page, scale, gostStrokes, fontDirectories },
            transferList: [data.buffer],
            resourceLimits: { maxOldGenerationSizeMb: 256 },
        });
        let settled = false;
        const finish = (error?: unknown, result?: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal.removeEventListener('abort', abort);
            void worker.terminate().then(() => (error ? reject(error) : resolve(result)), reject);
        };
        const abort = () => finish(signal.reason);
        const timer = setTimeout(() => finish(new Error(t('PDF inspection timed out.'))), 30000);
        worker.once('message', (result: unknown) => finish(undefined, result));
        worker.once('error', finish);
        worker.once('exit', () => finish(new Error(t('PDF inspection stopped before returning a result.'))));
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
    });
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
        await link(staging, output);
    } finally {
        await unlink(staging).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
        });
        await rmdir(temporary);
    }
    return { file, output, page, pageCount: result.pageCount, scale, ...summary };
}
