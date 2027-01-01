const { readFileSync } = require('node:fs');
const { register, registerHooks } = require('node:module');
const { fileURLToPath, pathToFileURL } = require('node:url');
const path = require('node:path');

if (typeof registerHooks === 'function') {
    registerHooks({
        resolve(specifier, context, nextResolve) {
            try {
                return nextResolve(specifier, context);
            } catch (error) {
                if (!specifier.endsWith('.js')) throw error;
                try {
                    return nextResolve(specifier.slice(0, -3) + '.ts', context);
                } catch {
                    throw error;
                }
            }
        },
        load(url, context, nextLoad) {
            if (url.startsWith('file:') && url.endsWith('.ts')) {
                const { transformSync } = require('esbuild');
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
        },
    });
} else {
    register(pathToFileURL(path.join(__dirname, 'ts-source-loader.mjs')).href);
}
