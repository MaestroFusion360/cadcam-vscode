import { crc32, inflateRawSync } from 'node:zlib';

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
        if (
            data.readUInt32LE(offset) === EOCD_SIGNATURE &&
            offset + 22 + data.readUInt16LE(offset + 20) === data.length
        ) {
            return offset;
        }
    }
    throw new Error('ZIP end of central directory not found');
}

function readUInt64LE(data: Buffer, offset: number): number {
    const value = data.readBigUInt64LE(offset);
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('ZIP entry is too large');
    return Number(value);
}

// A streamed member may use zero placeholders in the local header. ZIP64
// local sizes are stored in the extra field in uncompressed/compressed order.
function localSizes(data: Buffer, offset: number, extra: Buffer) {
    let compressed = data.readUInt32LE(offset + 18);
    let uncompressed = data.readUInt32LE(offset + 22);
    const zip64 = compressed === 0xffffffff || uncompressed === 0xffffffff;
    if (zip64) {
        let field = 0;
        while (field + 4 <= extra.length) {
            const id = extra.readUInt16LE(field);
            const end = field + 4 + extra.readUInt16LE(field + 2);
            if (end > extra.length) throw new Error('ZIP local extra field is truncated');
            if (id === 1) {
                let value = field + 4;
                if (uncompressed === 0xffffffff && value + 8 <= end) {
                    uncompressed = readUInt64LE(extra, value);
                    value += 8;
                }
                if (compressed === 0xffffffff && value + 8 <= end) compressed = readUInt64LE(extra, value);
                break;
            }
            field = end;
        }
        if (compressed === 0xffffffff || uncompressed === 0xffffffff) {
            throw new Error('Unresolved ZIP64 local entry');
        }
    }
    return { compressed, uncompressed, zip64 };
}

function checkDescriptor(
    data: Buffer,
    offset: number,
    limit: number,
    crc: number,
    compressed: number,
    uncompressed: number,
    zip64: boolean,
) {
    // APPNOTE permits descriptors with or without the optional signature.
    const size = zip64 ? 20 : 12;
    const matches = (start: number) => {
        if (start + size > limit || data.readUInt32LE(start) !== crc) return false;
        return zip64
            ? data.readBigUInt64LE(start + 4) === BigInt(compressed) &&
                  data.readBigUInt64LE(start + 12) === BigInt(uncompressed)
            : data.readUInt32LE(start + 4) === compressed && data.readUInt32LE(start + 8) === uncompressed;
    };
    if (matches(offset)) return;
    if (offset + 4 <= limit && data.readUInt32LE(offset) === 0x08074b50 && matches(offset + 4)) return;
    throw new Error('ZIP data descriptor disagrees with central directory');
}

export function readZipEntry(data: Buffer, name: string, cnc = false): Buffer | undefined {
    const target = name;
    const eocd = findEndOfCentralDirectory(data);
    if (data.readUInt16LE(eocd + 4) || data.readUInt16LE(eocd + 6)) throw new Error('Multi-disk ZIP is not supported');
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
    if (directoryOffset + directorySize > eocd) throw new Error('ZIP central directory is truncated');
    let cursor = directoryOffset;
    let result: Buffer | undefined;
    const names = new Set<string>();
    let total = 0;
    for (let index = 0; index < count; index += 1) {
        if (cursor + 46 > directoryOffset + directorySize || data.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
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
        const zip64Sizes = compressed === 0xffffffff || uncompressed === 0xffffffff;
        const entryName = data.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
        const next = cursor + 46 + nameLength + extraLength + commentLength;
        if (next > directoryOffset + directorySize) throw new Error('ZIP directory entry is truncated');
        if (names.has(entryName)) throw new Error(`Duplicate ZIP entry: ${entryName}`);
        names.add(entryName);
        const extra = data.subarray(cursor + 46 + nameLength, cursor + 46 + nameLength + extraLength);
        if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) {
            let field = 0;
            while (field + 4 <= extra.length) {
                const id = extra.readUInt16LE(field);
                const size = extra.readUInt16LE(field + 2);
                if (field + 4 + size > extra.length) throw new Error('ZIP extra field is truncated');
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
        if (compressed === 0xffffffff || uncompressed === 0xffffffff || localOffset === 0xffffffff) {
            throw new Error('Unresolved ZIP64 entry');
        }
        if (flags & 1) throw new Error('Encrypted ZIP entries are not supported');
        if (method !== 0 && method !== 8) throw new Error(`Unsupported ZIP compression method ${method}`);
        if (((data.readUInt32LE(cursor + 38) >>> 16) & 0xf000) === 0xa000) {
            throw new Error('ZIP symbolic links are not supported');
        }
        total += uncompressed;
        if (total > MAX_ENTRY_SIZE) throw new Error('ZIP contents exceed the size limit');
        if (entryName === target) {
            if (cnc && target === 'manifest.json' && uncompressed > 4096) {
                throw new Error('Invalid CNC manifest size');
            }
            if (uncompressed > MAX_ENTRY_SIZE) throw new Error('ZIP entry is too large');
            if (localOffset + 30 > directoryOffset || data.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
                throw new Error('ZIP local header is invalid');
            }
            const localNameLength = data.readUInt16LE(localOffset + 26);
            const localExtraLength = data.readUInt16LE(localOffset + 28);
            const start = localOffset + 30 + localNameLength + localExtraLength;
            if (
                data.subarray(localOffset + 30, localOffset + 30 + localNameLength).toString('utf8') !== entryName ||
                data.readUInt16LE(localOffset + 8) !== method ||
                data.readUInt16LE(localOffset + 6) !== flags
            ) {
                throw new Error('ZIP local header disagrees with central directory');
            }
            if (start + compressed > directoryOffset) throw new Error('ZIP entry is truncated');
            const local = localSizes(data, localOffset, data.subarray(localOffset + 30 + localNameLength, start));
            const localCrc = data.readUInt32LE(localOffset + 14);
            const crc = data.readUInt32LE(cursor + 16);
            const streamed = Boolean(flags & 8);
            const agrees = (value: number, expected: number) => value === expected || (streamed && value === 0);
            if (
                !agrees(localCrc, crc) ||
                !agrees(local.compressed, compressed) ||
                !agrees(local.uncompressed, uncompressed)
            ) {
                throw new Error('ZIP local header disagrees with central directory');
            }
            if (streamed) {
                checkDescriptor(
                    data,
                    start + compressed,
                    directoryOffset,
                    crc,
                    compressed,
                    uncompressed,
                    local.zip64 || zip64Sizes,
                );
            }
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
                      ? inflateRawSync(raw, { maxOutputLength: Math.max(1, uncompressed) })
                      : undefined;
            if (!output) throw new Error(`Unsupported ZIP compression method ${method}`);
            if (output.length > MAX_ENTRY_SIZE) throw new Error('ZIP entry is too large');
            if (uncompressed !== 0xffffffff && output.length !== uncompressed) {
                throw new Error('ZIP entry size does not match its directory record');
            }
            if (crc32(output) !== data.readUInt32LE(cursor + 16)) throw new Error(`ZIP CRC mismatch: ${entryName}`);
            result = output;
        }
        cursor = next;
    }
    if (cnc && (names.size !== 3 || !['manifest.json', 'drawing.dxf', 'cam.json'].every((name) => names.has(name)))) {
        throw new Error('Invalid CNC project members');
    }
    if (cursor !== directoryOffset + directorySize) throw new Error('ZIP directory size mismatch');
    return result;
}

// Native CNC projects require exactly these three root members. Validate the
// manifest and drawing independently of the optional-to-display CAM cache.
export function readCncProject(data: Buffer): { drawing: Buffer; cam: Buffer } {
    const manifest = readZipEntry(data, 'manifest.json', true);
    if (!manifest || manifest.length > 4096) throw new Error('Invalid CNC manifest');
    const parsed: unknown = JSON.parse(manifest.toString('utf8').replace(/^\uFEFF/, ''));
    if (
        !parsed ||
        typeof parsed !== 'object' ||
        !('schema' in parsed) ||
        parsed.schema !== 'minicad.cnc' ||
        !('version' in parsed) ||
        parsed.version !== 1 ||
        !('units' in parsed) ||
        parsed.units !== 'mm'
    ) {
        throw new Error('Unsupported CNC manifest');
    }
    const drawing = readZipEntry(data, 'drawing.dxf');
    if (!drawing?.length) throw new Error('Missing drawing.dxf');
    const cam = readZipEntry(data, 'cam.json', true);
    if (!cam) throw new Error('Missing cam.json');
    return { drawing, cam };
}

export function readCncDrawing(data: Buffer): Buffer {
    return readCncProject(data).drawing;
}
