import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

/**
 * Development/test loader for the webview TypeScript sources.
 *
 * The webview modules keep `.js` specifiers because esbuild resolves them to
 * the corresponding `.ts` source file at build time. Node's ESM resolver does
 * not do that, so tests and developer scripts use this hook to map a missing
 * `.js` module to its `.ts` sibling and transpile it with esbuild.
 */
export async function resolve(specifier, context, nextResolve) {
    try {
        return await nextResolve(specifier, context);
    } catch (error) {
        if (!specifier.endsWith('.js')) throw error;
        try {
            return await nextResolve(specifier.slice(0, -3) + '.ts', context);
        } catch {
            throw error;
        }
    }
}

export async function load(url, context, nextLoad) {
    if (url.startsWith('file:') && url.endsWith('.ts')) {
        const source = readFileSync(fileURLToPath(url), 'utf8');
        const result = transformSync(source, {
            format: 'esm',
            loader: 'ts',
            target: 'node22',
            sourcefile: url,
            sourcemap: 'inline',
        });
        return { format: 'module', source: result.code, shortCircuit: true };
    }
    return nextLoad(url, context);
}
