import { open } from 'node:fs/promises';
import { t } from '../core/localization';

export async function readBoundedFile(filename: string, maxBytes: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const handle = await open(filename, 'r');
    try {
        const before = await handle.stat({ bigint: true });
        if (!before.isFile() || before.size < 1n || before.size > BigInt(maxBytes)) {
            throw new Error(t('Choose a non-empty drawing no larger than {0} MiB.', maxBytes / 1024 / 1024));
        }
        const buffer = Buffer.alloc(Number(before.size));
        let offset = 0;
        while (offset < buffer.length) {
            signal?.throwIfAborted();
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
        }
        const after = await handle.stat({ bigint: true });
        signal?.throwIfAborted();
        if (
            offset !== buffer.length ||
            after.size !== before.size ||
            after.mtimeNs !== before.mtimeNs ||
            after.ctimeNs !== before.ctimeNs
        ) {
            throw new Error(t('The drawing changed while it was being read. Try again.'));
        }
        return buffer;
    } finally {
        await handle.close();
    }
}
