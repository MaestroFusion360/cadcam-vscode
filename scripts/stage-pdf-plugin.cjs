const { execFileSync } = require('node:child_process');
const { copyFileSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');

const fork = path.resolve(process.argv[2] ?? '');
const plugin = path.join(fork, 'packages', 'cad-pdf-plugin');
const source = path.join(plugin, 'src');
const { version, repository } = JSON.parse(readFileSync(path.join(plugin, 'package.json'), 'utf8'));
const commit = execFileSync('git', ['-C', fork, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const stage = path.resolve(__dirname, '..', 'tmp', 'mlightcad-pdf-headless');
mkdirSync(stage, { recursive: true });

buildSync({
    absWorkingDir: fork,
    stdin: {
        contents: [
            "export { extractPdfImportSubpaths, PDF_PT_TO_MM } from './pdfVectorImport.ts';",
            "export { mergePdfTextRuns } from './recognition/pdfTextRunMerge.ts';",
            "export { recognizePdfCurves } from './recognition/pdfCurveRecognition.ts';",
            "export { recognizePdfDimensions } from './recognition/pdfDimensionPattern.ts';",
            "export { buildPdfImportShapes } from './pdfImportShapes.ts';",
            "export { resolveAcApPdfImportOptions } from './AcApPdfImportOptions.ts';",
        ].join('\n'),
        resolveDir: source,
        loader: 'ts',
    },
    outfile: path.join(stage, 'index.mjs'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
});

copyFileSync(path.join(fork, 'LICENSE'), path.join(stage, 'LICENSE'));
writeFileSync(
    path.join(stage, 'package.json'),
    JSON.stringify(
        {
            name: '@mlightcad/cad-pdf-plugin-headless',
            version,
            description: 'Headless PDF vector and recognition routines from the MLightCAD PDF plugin',
            license: 'MIT',
            repository,
            upstreamCommit: commit,
            exports: './index.mjs',
            files: ['index.mjs', 'LICENSE'],
        },
        null,
        2,
    ) + '\n',
);
