import { inflateRawSync } from 'node:zlib';

/**
 * Minimal ZIP reader for MiniCAD CNC projects. A .cnc file is a ZIP archive
 * that stores the working drawing as `drawing.dxf`; the editor only needs that
 * member. The implementation follows the central directory (so data descriptors
 * and streamed entries are handled) and supports stored/deflate entries plus
 * the ZIP64 sizes used by some writers.
 */

const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const MAX_ENTRY_SIZE = 512 * 1024 * 1024;

function findEndOfCentralDirectory(data: Buffer): number {
    const lowest = Math.max(0, data.length - 22 - 0xffff);
    for (let offset = data.length - 22; offset >= lowest; offset -= 1) {
        if (data.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
    }
    throw new Error('ZIP end of central directory not found');
}

function readUInt64LE(data: Buffer, offset: number): number {
    const value = data.readBigUInt64LE(offset);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP entry is too large');
    return Number(value);
}

export function readZipEntry(data: Buffer, name: string): Buffer | undefined {
    const target = name.toLowerCase();
    const eocd = findEndOfCentralDirectory(data);
    let count = data.readUInt16LE(eocd + 10);
    let directorySize = data.readUInt32LE(eocd + 12);
    let directoryOffset = data.readUInt32LE(eocd + 16);
    if (count === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
        const locator = eocd - 20;
        if (locator < 0 || data.readUInt32LE(locator) !== ZIP64_LOCATOR_SIGNATURE) {
            throw new Error('ZIP64 end of central directory is missing');
        }
        const record = readUInt64LE(data, locator + 8);
        if (record + 56 > data.length || data.readUInt32LE(record) !== ZIP64_EOCD_SIGNATURE) {
            throw new Error('ZIP64 end of central directory is invalid');
        }
        count = readUInt64LE(data, record + 32);
        directorySize = readUInt64LE(data, record + 40);
        directoryOffset = readUInt64LE(data, record + 48);
    }
    if (directoryOffset + directorySize > data.length) throw new Error('ZIP central directory is truncated');
    let cursor = directoryOffset;
    for (let index = 0; index < count; index += 1) {
        if (cursor + 46 > data.length || data.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
            throw new Error('ZIP central directory entry is invalid');
        }
        const flags = data.readUInt16LE(cursor + 8);
        const method = data.readUInt16LE(cursor + 10);
        let compressed = data.readUInt32LE(cursor + 20);
        let uncompressed = data.readUInt32LE(cursor + 24);
        const nameLength = data.readUInt16LE(cursor + 28);
        const extraLength = data.readUInt16LE(cursor + 30);
        const commentLength = data.readUInt16LE(cursor + 32);
        let localOffset = data.readUInt32LE(cursor + 42);
        const entryName = data.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
        const normalizedName = entryName.replace(/\\/g, '/').toLowerCase();
        const extra = data.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength);
        if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) {
            let field = 0;
            while (field + 4 <= extra.length) {
                const id = extra.readUInt16LE(field);
                const size = extra.readUInt16LE(field + 2);
                if (id === 0x0001) {
                    let value = field + 4;
                    if (uncompressed === 0xffffffff && value + 8 <= field + 4 + size) {
                        uncompressed = readUInt64LE(extra, value);
                        value += 8;
                    }
                    if (compressed === 0xffffffff && value + 8 <= field + 4 + size) {
                        compressed = readUInt64LE(extra, value);
                        value += 8;
                    }
                    if (localOffset === 0xffffffff && value + 8 <= field + 4 + size) {
                        localOffset = readUInt64LE(extra, value);
                    }
                    break;
                }
                field += 4 + size;
            }
        }
        if (normalizedName === target || normalizedName.endsWith(`/${target}`)) {
            if (flags & 1) throw new Error('Encrypted ZIP entries are not supported');
            if (uncompressed > MAX_ENTRY_SIZE) throw new Error('ZIP entry is too large');
            if (localOffset + 30 > data.length || data.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
                throw new Error('ZIP local header is invalid');
            }
            const localNameLength = data.readUInt16LE(localOffset + 26);
            const localExtraLength = data.readUInt16LE(localOffset + 28);
            const start = localOffset + 30 + localNameLength + localExtraLength;
            if (start + compressed > data.length) throw new Error('ZIP entry is truncated');
            if (method === 0) {
                if (compressed > MAX_ENTRY_SIZE) throw new Error('ZIP entry is too large');
                if (uncompressed !== 0xffffffff && uncompressed !== compressed) {
                    throw new Error('ZIP entry size does not match its directory record');
                }
            }
            const raw = data.subarray(start, start + compressed);
            const output =
                method === 0
                    ? Buffer.from(raw)
                    : method === 8
                      ? inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_SIZE })
                      : undefined;
            if (!output) throw new Error(`Unsupported ZIP compression method ${method}`);
            if (output.length > MAX_ENTRY_SIZE) throw new Error('ZIP entry is too large');
            if (uncompressed !== 0xffffffff && output.length !== uncompressed) {
                throw new Error('ZIP entry size does not match its directory record');
            }
            return output;
        }
        cursor += 46 + nameLength + extraLength + commentLength;
    }
    return undefined;
}
