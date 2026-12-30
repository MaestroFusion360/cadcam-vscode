import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

export async function resolvePreviewAssets(extensionRoot: string) {
    const preview = path.join(extensionRoot, 'out', 'preview');
    const revision = (await readFile(path.join(preview, 'webview-revision'), 'utf8')).trim();
    if (!/^[a-f0-9]{16}$/.test(revision)) return undefined;
    return path.join(preview, 'webview', revision);
}
