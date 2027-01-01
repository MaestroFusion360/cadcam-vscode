const { createHash } = require('node:crypto');
const { build } = require('esbuild');
const {
    copyFileSync,
    cpSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    rmSync,
    statSync,
    unlinkSync,
    writeFileSync,
} = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const preview = path.join(root, 'out', 'preview');
const source = path.join(root, 'src', 'preview', 'webview');
const uiStyles = path.join(root, 'src', 'shared', 'ui', 'styles');
const uiProfile = (name) => path.join(uiStyles, 'profiles', name + '.css');
const toolLibrarySource = path.join(root, 'src', 'toolLibrary');
const vendor = path.join(root, 'resources', 'preview', 'vendor');
const webview = path.join(preview, 'webview');
const dependency = (name, ...parts) => path.join(root, 'node_modules', name, ...parts);

async function browserAssets() {
    const output = path.join(webview, 'bundles');
    const { outputFiles, metafile } = await build({
        absWorkingDir: root,
        entryPoints: {
            viewer: uiProfile('preview'),
            'cam-panel': uiProfile('cam'),
            'cad/cad': path.join(source, 'drawing', 'cad-preview.ts'),
            'three-view': path.join(source, 'geometry', 'three-preview.ts'),
            'cutting/styles': uiProfile('cutting-data'),
            'tool-library/library': uiProfile('tool-library'),
        },
        outdir: output,
        chunkNames: 'chunks/[name]-[hash]',
        platform: 'browser',
        format: 'esm',
        target: 'chrome132',
        bundle: true,
        splitting: true,
        minify: true,
        write: false,
        metafile: true,
        alias: { 'three/examples/jsm/libs/stats.module': 'three/examples/jsm/libs/stats.module.js' },
    });
    const assets = new Map(outputFiles.map((file) => [path.relative(output, file.path), file.contents]));
    assets.set(path.join('cad', 'fonts', 'fonts.json'), Buffer.from('[]'));
    for (const font of ['arimo-latin-400-normal.woff', 'arimo-cyrillic-400-normal.woff']) {
        assets.set(path.join('cad', font), readFileSync(dependency('@fontsource/arimo', 'files', font)));
    }
    // VS Code requires a same-origin Blob worker. Inject the WASM Blob URL at runtime.
    const dwg = 'libredwg-parser-worker.js';
    const script = readFileSync(dependency('@mlightcad/libredwg-converter', 'dist', dwg), 'utf8');
    const worker = require('./dwg-worker.cjs').prepareDwgWorker(script);
    assets.set(path.join('cad', dwg), Buffer.from(worker));
    assets.set(
        path.join('cad', 'libredwg-web.wasm'),
        readFileSync(dependency('@mlightcad/libredwg-converter', 'dist', 'libredwg-web.wasm')),
    );
    const packages = new Set([
        '@fontsource/arimo',
        '@mlightcad/cad-simple-viewer',
        '@mlightcad/libredwg-converter',
        '@mlightcad/mtext-renderer',
        'three',
    ]);
    for (const input of Object.keys(metafile.inputs)) {
        const name = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(input.replaceAll('\\', '/'))?.[1];
        if (name) packages.add(name);
    }
    for (const name of packages) {
        for (const file of readdirSync(dependency(name))) {
            if (/^(licen[cs]e|notice|copying)(\.|$)/i.test(file) && statSync(dependency(name, file)).isFile()) {
                assets.set(path.join('cad', 'licenses', name, file), readFileSync(dependency(name, file)));
            }
        }
    }
    return assets;
}

async function prepareRecipeEditor() {
    const outdir = path.join(root, 'out', 'recipe-editor');
    const { metafile } = await build({
        entryPoints: {
            app: path.join(root, 'src', 'recipeEditor', 'shared', 'app', 'bootstrap.ts'),
            'drawing-editor': uiProfile('drawing-editor'),
            'scene-editor': uiProfile('scene-editor'),
        },
        loader: { '.svg': 'dataurl' },
        absWorkingDir: root,
        outdir,
        bundle: true,
        splitting: true,
        format: 'esm',
        platform: 'browser',
        target: 'chrome132',
        chunkNames: 'chunks/[name]-[hash]',
        metafile: true,
    });
    const chunks = path.join(outdir, 'chunks');
    const outputs = new Set(Object.keys(metafile.outputs).map((file) => path.resolve(root, file)));
    for (const file of readdirSync(chunks, { withFileTypes: true })) {
        const chunk = path.join(chunks, file.name);
        if (file.isFile() && /-[A-Z0-9]{8}\.js$/.test(file.name) && !outputs.has(chunk)) unlinkSync(chunk);
    }
}

async function browserModules() {
    const outdir = path.join(webview, 'modules');
    const bundled = new Set([
        'cad-preview.ts',
        'three-preview.ts',
        'preview-worker.ts',
        'dwg-to-dxf.ts',
        'cnc-toolpath.ts',
    ]);
    const entryPoints = readdirSync(source, { recursive: true })
        .filter((name) => name.endsWith('.ts') && !name.endsWith('.d.ts') && !bundled.has(path.basename(name)))
        .map((name) => path.join(source, name));
    const { outputFiles } = await build({
        entryPoints,
        outbase: source,
        outdir,
        platform: 'browser',
        format: 'esm',
        target: 'chrome132',
        write: false,
    });
    return new Map(outputFiles.map((file) => [path.relative(outdir, file.path), file.contents]));
}

async function prepare() {
    const [assets, modules, worker, dwgDecoder, toolLibrary, cuttingEditor] = await Promise.all([
        browserAssets(),
        browserModules(),
        build({
            entryPoints: [path.join(source, 'workers', 'preview-worker.ts')],
            bundle: true,
            minify: true,
            platform: 'browser',
            format: 'iife',
            external: ['fs', 'path', 'node:*'],
            // Emscripten constructs a URL even with wasmBinary supplied. A blob:
            // worker has no hierarchical base. This URL is never fetched.
            define: { 'import.meta.url': JSON.stringify('file:///occt-wasm.js') },
            write: false,
        }),
        build({
            entryPoints: [path.join(source, 'workers', 'dwg-to-dxf.ts')],
            bundle: true,
            minify: true,
            platform: 'node',
            format: 'esm',
            target: 'node22',
            write: false,
        }),
        build({
            entryPoints: [path.join(toolLibrarySource, 'library.ts')],
            bundle: true,
            minify: true,
            platform: 'browser',
            format: 'esm',
            target: 'chrome132',
            write: false,
        }),
        build({
            entryPoints: [path.join(root, 'src', 'cuttingData', 'editor.ts')],
            bundle: true,
            minify: true,
            platform: 'browser',
            format: 'esm',
            target: 'chrome132',
            write: false,
        }),
    ]);
    for (const [file, contents] of modules) assets.set(file, contents);
    assets.set(path.join('workers', 'preview-worker.js'), worker.outputFiles[0].contents);
    assets.set(path.join('cad', 'dwg-to-dxf.mjs'), dwgDecoder.outputFiles[0].contents);
    assets.set(path.join('cutting', 'editor.js'), cuttingEditor.outputFiles[0].contents);
    assets.set(path.join('tool-library', 'library.js'), toolLibrary.outputFiles[0].contents);
    const hash = createHash('sha256');
    for (const directory of [source, toolLibrarySource, uiStyles, vendor]) {
        for (const name of readdirSync(directory, { recursive: true }).sort()) {
            const file = path.join(directory, name);
            if (statSync(file).isFile()) {
                hash.update(name).update('\0').update(readFileSync(file)).update('\0');
            }
        }
    }
    for (const [file, contents] of assets) hash.update(file).update('\0').update(contents).update('\0');
    const revision = hash.digest('hex').slice(0, 16);
    const builtAssets = path.join(webview, revision);
    mkdirSync(webview, { recursive: true });
    cpSync(vendor, path.join(builtAssets, 'vendor'), {
        recursive: true,
        filter: (file) => !file.endsWith('.d.ts') && !['occt', 'unzip.min.js'].includes(path.basename(file)),
    });
    for (const [file, contents] of assets) {
        const destination = path.join(builtAssets, file);
        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, contents);
    }
    // Node imports these browser ESM modules directly in tests.
    writeFileSync(path.join(builtAssets, 'package.json'), '{"type":"module"}\n');
    writeFileSync(path.join(preview, 'webview-revision'), revision);
    for (const entry of readdirSync(webview, { withFileTypes: true })) {
        if (entry.isDirectory() && /^[a-f0-9]{16}$/.test(entry.name) && entry.name !== revision) {
            const obsolete = path.resolve(webview, entry.name);
            if (path.dirname(obsolete) === webview) rmSync(obsolete, { recursive: true, force: true });
        }
    }

    const pdfjs = path.join(root, 'node_modules', 'pdfjs-dist');
    const target = path.join(preview, 'pdfjs');
    mkdirSync(target, { recursive: true });
    for (const name of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
        copyFileSync(path.join(pdfjs, 'legacy', 'build', name), path.join(target, name));
    }
    for (const name of ['pdf_viewer.mjs', 'pdf_viewer.css', 'images']) {
        cpSync(path.join(pdfjs, 'legacy', 'web', name), path.join(target, name), { recursive: true });
    }
    copyFileSync(path.join(pdfjs, 'LICENSE'), path.join(target, 'LICENSE'));
    copyFileSync(dependency('@mlightcad/cad-pdf-plugin-headless', 'LICENSE'), path.join(target, 'LICENSE-MLightCAD'));
    copyFileSync(dependency('opentype.js', 'LICENSE'), path.join(target, 'LICENSE-OpenType'));
    copyFileSync(dependency('@fontsource/arimo', 'LICENSE'), path.join(target, 'LICENSE-Arimo'));
    for (const subset of ['latin', 'cyrillic']) {
        const font = `arimo-${subset}-400-normal.woff`;
        copyFileSync(dependency('@fontsource/arimo', 'files', font), path.join(target, font));
    }
    for (const name of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
        cpSync(path.join(pdfjs, name), path.join(target, name), { recursive: true });
    }
    const pdfSource = path.join(root, 'src', 'preview', 'pdf');
    await build({
        entryPoints: {
            inspect: path.join(pdfSource, 'pdf-inspection.ts'),
            'pdf-dxf-layers': path.join(pdfSource, 'pdf-dxf-layers.ts'),
            'pdf-gost': path.join(pdfSource, 'pdf-gost.ts'),
        },
        outdir: target,
        outExtension: { '.js': '.mjs' },
        splitting: true,
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
    });
}

async function prepareAfr() {
    const dir = path.join(root, 'out', 'afr');
    await build({
        entryPoints: [path.join(root, 'src', 'recipeEditor', 'drawing-editor', 'document', 'dxf-document.ts')],
        outfile: path.join(root, 'out', 'technology', 'dxf-document.cjs'),
        platform: 'node',
        bundle: true,
    });
    await build({
        entryPoints: [path.join(root, 'src', 'afr', 'index.mts')],
        outfile: path.join(dir, 'index.mjs'),
        platform: 'neutral',
        external: ['node:*'],
        format: 'esm',
        target: 'es2022',
        bundle: true,
    });
    copyFileSync(path.join(root, 'src/recipeEditor/shared/data/threads.json'), path.join(dir, 'threads.json'));
    const occt = dependency('occt-wasm');
    copyFileSync(path.join(occt, 'dist', 'occt-wasm.wasm'), path.join(dir, 'occt-wasm.wasm'));
    for (const file of readdirSync(occt)) {
        if (/^(LICENSE|OCCT_LGPL|SOURCE)/.test(file)) copyFileSync(path.join(occt, file), path.join(dir, file));
    }
}

async function prepareTemplateGeometry() {
    await build({
        entryPoints: [path.join(root, 'src', 'recipeEditor', 'drawing-editor', 'geometry', 'template-arrays.ts')],
        outfile: path.join(root, 'out', 'templates', 'drawing-geometry.cjs'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
    });
}

async function prepareWebClient() {
    const source = path.join(root, 'src', 'web', 'client');
    const outdir = path.join(root, 'out', 'web', 'browser');
    await build({
        define: { adapterCss: JSON.stringify(readFileSync(path.join(source, 'adapter.css'), 'utf8')) },
        entryPoints: ['adapter.ts', 'home.ts'].map((name) => path.join(source, name)),
        outdir,
        platform: 'browser',
        format: 'iife',
        target: 'chrome132',
    });
    for (const file of ['home.css', 'home.html']) copyFileSync(path.join(source, file), path.join(outdir, file));
}
Promise.all([
    build({
        entryPoints: [path.join(root, 'src', 'mcp.mts')],
        outfile: path.join(root, 'out', 'mcp.bundle.js'),
        platform: 'node',
        bundle: true,
        external: ['vscode'],
        legalComments: 'eof',
    }),
    prepareAfr(),
    prepareWebClient(),
    prepare(),
    prepareRecipeEditor(),
    prepareTemplateGeometry(),
]).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
