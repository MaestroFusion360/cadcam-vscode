import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { normalizeCad, validateCad } from '../opCatalog';
import { t } from '../localization';
import { parseDxf } from './dxf';

/** Evaluate a recipe in MiniCAD, using a fresh temporary output only. */
export async function nativeCadPreview(
    inspect: (args: string[]) => Promise<unknown>,
    document: unknown,
    mode: 'create' | 'edit',
    source?: string,
) {
    const errors = validateCad(document, mode);
    if (errors.length) throw new Error(errors.join('\n'));
    if (mode === 'edit' && !source) throw new Error(t('A source drawing is required.'));
    const directory = await mkdtemp(path.join(os.tmpdir(), 'cadcam-preview-'));
    try {
        const recipe = path.join(directory, 'recipe.json');
        const output = path.join(directory, 'preview.dxf');
        await writeFile(recipe, JSON.stringify(normalizeCad(document)), { flag: 'wx' });
        await inspect([
            'cad',
            'apply',
            ...(mode === 'create' ? ['--new'] : []),
            '--recipe',
            recipe,
            '-o',
            output,
            '--json',
            ...(mode === 'edit' && source ? ['--', source] : []),
        ]);
        return parseDxf(await readFile(output, 'utf8'));
    } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
}
