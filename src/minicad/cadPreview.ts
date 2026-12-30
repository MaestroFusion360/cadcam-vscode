import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { record } from '../core/model';
import { normalizeCad, validateCad, validateCadStep } from '../catalog/opCatalog';
import { t } from '../core/localization';

/**
 * Evaluate the visible prefix. Keep the last valid drawing when a draft step
 * is incomplete or MiniCAD reports an indexed operation error.
 */
export async function nativeCadStage(
    inspect: (args: string[]) => Promise<unknown>,
    document: unknown,
    mode: 'create' | 'edit',
    source?: string,
): Promise<{ completed: number; bytes?: string; error?: string }> {
    const native = normalizeCad(document);
    if (
        !record(native) ||
        native.version !== 1 ||
        !Array.isArray(native.actions) ||
        Object.keys(native).some((key) => key !== 'version' && key !== 'actions')
    ) {
        return { completed: 0, error: validateCad(native).join('\n') };
    }
    const actions = native.actions;
    const preview = (count: number) =>
        nativeCadPreview(inspect, { ...native, actions: actions.slice(0, count) }, mode, source);
    let completed = 0;
    let error: string | undefined;
    for (const action of actions) {
        const issues = validateCadStep(action, completed);
        if (issues.length) {
            error = issues.join('\n');
            break;
        }
        completed += 1;
    }
    if (!completed) return { completed, error };
    try {
        const bytes = await preview(completed);
        return { completed, error, bytes: bytes.toString('base64') };
    } catch (failure) {
        error = failure instanceof Error ? failure.message : String(failure);
        const step = /\bCAD action (\d+) \(/.exec(error);
        completed = step ? Number(step[1]) - 1 : 0;
        if (completed > 0 && completed < actions.length) {
            try {
                const bytes = await preview(completed);
                return { completed, error, bytes: bytes.toString('base64') };
            } catch {
                completed = 0;
            }
        }
        return { completed: 0, error };
    }
}

/** Evaluate a recipe in MiniCAD, using a fresh temporary output only. */
export async function nativeCadPreview(
    inspect: (args: string[]) => Promise<unknown>,
    document: unknown,
    mode: 'create' | 'edit',
    source?: string,
) {
    return withNativeCadPreview(inspect, document, mode, source, readFile);
}

export async function withNativeCadPreview<T>(
    inspect: (args: string[]) => Promise<unknown>,
    document: unknown,
    mode: 'create' | 'edit',
    source: string | undefined,
    use: (output: string) => Promise<T>,
) {
    const native = normalizeCad(document);
    const errors = validateCad(native);
    if (errors.length) throw new Error(errors.join('\n'));
    if (mode === 'edit' && !source) throw new Error(t('A source drawing is required.'));
    const directory = await mkdtemp(path.join(os.tmpdir(), 'cadcam-preview-'));
    try {
        const recipe = path.join(directory, 'recipe.json');
        const output = path.join(directory, 'preview.dxf');
        await writeFile(recipe, JSON.stringify(native), { flag: 'wx' });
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
        return await use(output);
    } finally {
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
}
