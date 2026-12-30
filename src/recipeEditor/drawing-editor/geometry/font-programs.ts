import { libreCadFont } from './lff.js';

/** @param {string} filename @param {ReadonlySet<string>} available */
export function fontAliases(filename: string, available: ReadonlySet<string>) {
    const base = filename.replace(/\.(shx|lff)$/i, '').toLowerCase();
    const aliases = [base, filename.toLowerCase()];
    const type = /^(?:gost_([ab])u|lc_opengost-([ab])r)$/.exec(base);
    if (type) {
        const letter = type[1] || type[2];
        const gost = 'gost_' + letter + 'u';
        if (type[1] || !available.has(gost + '.shx'))
            aliases.push(gost, gost + '.shx', 'gost type ' + letter, 'gost type ' + letter + 'u');
    }
    return [...new Set(aliases)];
}

/** @returns {[string, string][]} */
export function drawingFontFiles(): [string, string][] {
    /** @type {unknown} */
    const files: unknown = JSON.parse(decodeURIComponent(globalThis.document?.body?.dataset?.drawingFonts || '[]'));
    if (!Array.isArray(files)) return [];
    return files.filter(
        (/** @type {unknown} */ file: unknown) =>
            Array.isArray(file) && file.length === 2 && typeof file[0] === 'string' && typeof file[1] === 'string',
    );
}

/**
 * @param {(bytes: ArrayBuffer, name: string, aliases: string[]) => unknown} register
 * @param {AbortSignal | undefined} signal
 * @param {string | undefined} drawing
 * @param {Set<string>} loaded
 */
export async function loadDrawingFonts(
    register: (bytes: ArrayBuffer, name: string, aliases: string[]) => unknown,
    signal: AbortSignal | undefined,
    drawing: string | undefined,
    loaded: Set<string> = new Set(),
) {
    const files = drawingFontFiles();
    const names = new Set(files.map(([name]) => name.toLowerCase()));
    for (const [file, url] of files) {
        if (loaded.has(file)) continue;
        const aliases = fontAliases(file, names);
        if (drawing && !aliases.some((name) => drawing.includes(name))) continue;
        try {
            const response = await fetch(url, { signal, cache: 'no-store' });
            if (!response.ok) throw new Error(response.statusText);
            const bytes = await response.arrayBuffer();
            const program = /\.lff$/i.test(file) ? libreCadFont(bytes) : bytes;
            await register(program, file.replace(/\.lff$/i, '.shx'), aliases);
            loaded.add(file);
        } catch (error) {
            if (signal?.aborted) throw error;
            console.warn('Cannot load drawing font', file, error);
        }
    }
}

export function defaultDrawingFont() {
    const files = drawingFontFiles().map(([file]) => file);
    return (
        files.find((file) => /^gost_au\.shx$/i.test(file)) ??
        files.find((file) => /^lc_opengost-ar\.lff$/i.test(file)) ??
        ''
    );
}
