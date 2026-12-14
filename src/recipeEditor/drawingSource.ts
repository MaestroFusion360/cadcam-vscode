import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { Worker } from 'node:worker_threads';
import { t } from '../localization';
import { readCncDrawing } from '../minicad/zip';

const binarySignature = Buffer.from('AutoCAD Binary DXF\r\n\x1a\0', 'ascii');
const legacyPages: Record<string, string> = {
    '874': 'windows-874',
    '932': 'shift_jis',
    '936': 'gbk',
    '949': 'euc-kr',
    '950': 'big5',
};

function drawingEncoding(header: string, version: string) {
    if (version >= 'AC1021') return 'utf-8';
    const page = /ANSI_(\d+)/i.exec(header)?.[1] ?? '1252';
    if (/^125[0-8]$/.test(page)) return `windows-${page}`;
    return legacyPages[page] ?? 'windows-1252';
}

function readBinaryDxf(bytes: Buffer) {
    // R12 uses single-byte group codes with a 0xff escape. Later DXFs use uint16.
    const start = binarySignature.length;
    const r12 = bytes[start + 1] !== 0;
    const header = bytes.subarray(start, start + 4096).toString('latin1');
    const decoder = new TextDecoder(drawingEncoding(header, /AC10\d{2}/.exec(header)?.[0] ?? 'AC1009'));
    let offset = start;
    const lines: (string | number | bigint)[] = [];
    const between = (code: number, low: number, high: number) => code >= low && code <= high;
    while (offset < bytes.length) {
        let code: number;
        if (r12) {
            code = bytes.readUInt8(offset++);
            if (code === 255) {
                code = bytes.readUInt16LE(offset);
                offset += 2;
            }
        } else {
            code = bytes.readUInt16LE(offset);
            offset += 2;
        }
        let value: string | number | bigint;
        if (between(code, 290, 299)) value = bytes.readUInt8(offset++);
        else if (between(code, 310, 319) || code === 1004) {
            const length = bytes.readUInt8(offset++);
            if (offset + length > bytes.length) throw new Error(t('Incomplete binary DXF group.'));
            value = bytes.toString('hex', offset, offset + length).toUpperCase();
            offset += length;
        } else if (
            between(code, 60, 79) ||
            between(code, 170, 179) ||
            between(code, 270, 289) ||
            between(code, 370, 389) ||
            between(code, 400, 409) ||
            between(code, 1060, 1070)
        ) {
            value = bytes.readInt16LE(offset);
            offset += 2;
        } else if (between(code, 90, 99) || between(code, 420, 429) || between(code, 440, 459) || code === 1071) {
            value = bytes.readInt32LE(offset);
            offset += 4;
        } else if (between(code, 160, 169)) {
            value = bytes.readBigInt64LE(offset);
            offset += 8;
        } else if (
            between(code, 10, 59) ||
            between(code, 110, 149) ||
            between(code, 210, 239) ||
            between(code, 460, 469) ||
            between(code, 1010, 1059)
        ) {
            value = bytes.readDoubleLE(offset);
            offset += 8;
        } else {
            const end = bytes.indexOf(0, offset);
            if (end < 0) throw new Error(t('Incomplete binary DXF group.'));
            value = decoder.decode(bytes.subarray(offset, end));
            offset = end + 1;
        }
        lines.push(code, value);
        if (code === 0 && value === 'EOF') break;
    }
    return lines.join('\n') + '\n';
}

export function decodeDxf(bytes: Buffer) {
    if (bytes.subarray(0, binarySignature.length).equals(binarySignature)) return readBinaryDxf(bytes);
    const header = bytes.subarray(0, 4096).toString('latin1');
    const version = /\$ACADVER\s+1\s+(AC10\d{2})/.exec(header)?.[1] ?? 'AC1009';
    const codepage = /\$DWGCODEPAGE\s+3\s+(\S+)/.exec(header)?.[1] ?? '';
    return new TextDecoder(drawingEncoding(codepage, version)).decode(bytes);
}

async function convertDwg(extensionRoot: string, bytes: Buffer, signal?: AbortSignal) {
    const preview = path.join(extensionRoot, 'out', 'preview');
    const revision = (await readFile(path.join(preview, 'webview-revision'), 'utf8')).trim();
    if (!/^[\da-f]{16}$/.test(revision)) throw new Error(t('The DWG decoder is unavailable.'));
    const filename = path.join(preview, 'webview', revision, 'cad', 'dwg-to-dxf.mjs');
    signal?.throwIfAborted();
    return new Promise<Buffer>((resolve, reject) => {
        const worker = new Worker(filename, { workerData: Uint8Array.from(bytes).buffer });
        let settled = false;
        const finish = (error?: unknown, result?: Buffer) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', abort);
            // Wait for worker termination before releasing the file transaction.
            void worker.terminate().then(() => {
                if (error) reject(error);
                else resolve(result!);
            }, reject);
        };
        const abort = () =>
            finish(signal?.reason ?? new Error(t('The DWG decoder stopped before returning a drawing.')));
        const timer = setTimeout(() => finish(new Error(t('DWG decoding timed out.'))), 5 * 60 * 1000);
        worker.once('message', (result: Uint8Array) => finish(undefined, Buffer.from(result)));
        worker.once('error', finish);
        worker.once('exit', () => finish(new Error(t('The DWG decoder stopped before returning a drawing.'))));
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
    });
}

export async function readDrawingSource(extensionRoot: string, source: string, signal?: AbortSignal) {
    const bytes = await readFile(source, { signal });
    switch (path.extname(source).toLowerCase()) {
        case '.dxf':
            return decodeDxf(bytes);
        case '.dwg':
            return decodeDxf(await convertDwg(extensionRoot, bytes, signal));
        case '.cnc':
            return decodeDxf(readCncDrawing(bytes));
        default:
            throw new Error(t('Choose a DXF, DWG, or CNC drawing.'));
    }
}
