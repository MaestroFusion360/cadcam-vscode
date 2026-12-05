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
    writeFileSync,
} = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const preview = path.join(root, 'out', 'preview');
const source = path.join(root, 'resources', 'preview');
const webview = path.join(preview, 'webview');
const dependency = (name, ...parts) => path.join(root, 'node_modules', name, ...parts);

async function cadAssets() {
    const output = path.join(webview, 'cad-assets');
    let mtextFixed = false;
    const { outputFiles, metafile } = await build({
        absWorkingDir: root,
        entryPoints: { 'cad/cad': path.join(__dirname, 'cad-preview.mjs') },
        outdir: output,
        chunkNames: 'cad/chunks/[name]-[hash]',
        platform: 'browser',
        format: 'esm',
        target: 'chrome132',
        bundle: true,
        splitting: true,
        minify: true,
        write: false,
        metafile: true,
        alias: { 'three/examples/jsm/libs/stats.module': 'three/examples/jsm/libs/stats.module.js' },
        plugins: [
            {
                name: 'dxf-mtext-direction',
                setup(builder) {
                    builder.onLoad({ filter: /[/\\]entity[/\\]AcDbMText\.js$/ }, ({ path: file }) => {
                        if (file !== dependency('@mlightcad/data-model', 'lib', 'entity', 'AcDbMText.js')) return;
                        const input = readFileSync(file, 'utf8');
                        // Group 50 sets the rotation, but the renderer prefers the default X direction.
                        const original =
                            'this.normal.copy(normal.normalize());\n        }\n    };\n    /** The entity type name */';
                        const patched = `this.normal.copy(normal.normalize());
        }
        if (!hasDirection && this.rotation !== 0) {
            const { xAxis, yAxis } = acdbGetOcsAxes(this.normal);
            this.direction = xAxis.clone().multiplyScalar(Math.cos(this.rotation))
                .addScaledVector(yAxis, Math.sin(this.rotation));
        }
    };
    /** The entity type name */`;
                        if (!input.includes(original)) throw new Error('Review the MLightCAD MTEXT direction fix.');
                        mtextFixed = true;
                        return { contents: input.replace(original, patched), loader: 'js' };
                    });
                },
            },
        ],
    });
    if (!mtextFixed) throw new Error('Review the MLightCAD MTEXT module path.');
    const assets = new Map(outputFiles.map((file) => [path.relative(output, file.path), file.contents]));
    assets.set(path.join('cad', 'fonts', 'fonts.json'), Buffer.from('[]'));
    for (const script of ['mtext-renderer-worker.js']) {
        assets.set(path.join('cad', script), readFileSync(dependency('@mlightcad/cad-simple-viewer', 'dist', script)));
    }
    for (const font of ['arimo-latin-400-normal.woff', 'arimo-cyrillic-400-normal.woff']) {
        assets.set(path.join('cad', font), readFileSync(dependency('@fontsource/arimo', 'files', font)));
    }
    const packages = new Set([
        '@fontsource/arimo',
        '@mlightcad/cad-simple-viewer',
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

async function prepare() {
    const assets = await cadAssets();
    const hash = createHash('sha256');
    for (const name of readdirSync(source, { recursive: true }).sort()) {
        const file = path.join(source, name);
        if (statSync(file).isFile()) {
            hash.update(name).update('\0').update(readFileSync(file)).update('\0');
        }
    }
    for (const [file, contents] of assets) hash.update(file).update('\0').update(contents).update('\0');
    const revision = hash.digest('hex').slice(0, 16);
    const builtAssets = path.join(webview, revision);
    mkdirSync(webview, { recursive: true });
    cpSync(source, builtAssets, { recursive: true });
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
    for (const name of ['cmaps', 'iccs', 'standard_fonts', 'wasm']) {
        cpSync(path.join(pdfjs, name), path.join(target, name), { recursive: true });
    }
}

prepare().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
