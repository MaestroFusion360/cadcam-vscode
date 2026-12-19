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
const resources = path.join(root, 'resources', 'preview');
const webview = path.join(preview, 'webview');
const dependency = (name, ...parts) => path.join(root, 'node_modules', name, ...parts);

async function browserAssets() {
    const output = path.join(webview, 'bundles');
    const { outputFiles, metafile } = await build({
        absWorkingDir: root,
        entryPoints: {
            'cad/cad': path.join(source, 'cad-preview.mjs'),
            'three-view': path.join(source, 'three-preview.mjs'),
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
    const worker = script.replace(
        /new URL\("libredwg-web\.wasm",\s*import\.meta\.url\)\.href/,
        '"__CADCAM_DWG_WASM_URL__"',
    );
    if (worker === script) throw new Error('Unsupported LibreDWG worker build');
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
        entryPoints: { app: path.join(root, 'resources', 'recipe-editor', 'js', 'app', 'bootstrap.js') },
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

async function prepare() {
    const [assets, worker, dwgDecoder] = await Promise.all([
        browserAssets(),
        build({
            entryPoints: [path.join(source, 'preview-worker.mjs')],
            bundle: true,
            minify: true,
            platform: 'browser',
            format: 'iife',
            external: ['fs', 'path'],
            write: false,
        }),
        build({
            entryPoints: [path.join(source, 'dwg-to-dxf.mjs')],
            bundle: true,
            minify: true,
            platform: 'node',
            format: 'esm',
            target: 'node22',
            write: false,
        }),
    ]);
    assets.set('preview-worker.js', worker.outputFiles[0].contents);
    assets.set(path.join('cad', 'dwg-to-dxf.mjs'), dwgDecoder.outputFiles[0].contents);
    const hash = createHash('sha256');
    for (const directory of [source, resources]) {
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
    cpSync(source, builtAssets, {
        recursive: true,
        filter: (file) => !file.endsWith('.mjs') && !file.endsWith('cnc-toolpath.js'),
    });
    cpSync(resources, builtAssets, {
        recursive: true,
        filter: (file) => !['occt-import-js.js', 'unzip.min.js'].includes(path.basename(file)),
    });
    for (const [file, contents] of assets) {
        const destination = path.join(builtAssets, file);
        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, contents);
    }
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
    await build({
        entryPoints: [path.join(root, 'src', 'preview', 'pdf-inspection.mjs')],
        outfile: path.join(target, 'inspect.mjs'),
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node22',
    });
}

async function prepareTemplateGeometry() {
    await build({
        entryPoints: [
            path.join(root, 'resources', 'recipe-editor', 'drawing-editor', 'geometry', 'template-arrays.js'),
        ],
        outfile: path.join(root, 'out', 'templates', 'drawing-geometry.cjs'),
        bundle: true,
        platform: 'node',
        format: 'cjs',
        target: 'node22',
    });
}

Promise.all([prepare(), prepareRecipeEditor(), prepareTemplateGeometry()]).catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
