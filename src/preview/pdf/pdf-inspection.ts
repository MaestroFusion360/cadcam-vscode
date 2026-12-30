import type { Point } from '@mlightcad/cad-pdf-plugin-headless';
import type { PageVectors } from './pdf-dxf-layers.js';
import { parentPort, workerData } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import {
    extractPdfImportSubpaths,
    mergePdfTextRuns,
    PDF_PT_TO_MM,
    recognizePdfCurves,
    recognizePdfDimensions,
} from '@mlightcad/cad-pdf-plugin-headless';
import { splitPdfLayers } from './pdf-dxf-layers.js';

const resource = (name: string) => new URL(name, import.meta.url).href;
const directory = (name: string) => fileURLToPath(resource(name)).replaceAll('\\', '/');
const round = (value: number) => Number(value.toFixed(3));
const position = ({ x, y }: Point) => [round(x), round(y)];

function inspectVectors(content: PageVectors) {
    const labels = mergePdfTextRuns(content.texts);
    const pathLimit = 1500;
    const segmentLimit = 4000;
    const segments = [];
    const polygons = [];
    const curves = [];
    const arcs = [];
    const recovered = [];
    let vectorsLimited = content.subpaths.length > pathLimit;
    for (const [id, path] of content.subpaths.slice(0, pathLimit).entries()) {
        const exact = path.segments ?? [];
        if (exact.length > 200 || segments.length + exact.length > segmentLimit) {
            vectorsLimited = true;
            continue;
        }
        if (!path.filled || path.stroked) {
            for (const segment of exact) {
                if (segment.kind === 'line') segments.push({ id, p0: segment.p0, p1: segment.p1 });
            }
        }
        if (path.filled && path.points.length >= 3 && path.points.length <= 8) {
            const first = path.points[0];
            const last = path.points.at(-1);
            const vertices = last && first.x === last.x && first.y === last.y ? path.points.slice(0, -1) : path.points;
            if (vertices.length >= 3) polygons.push({ id, vertices });
        }
        for (const shape of recognizePdfCurves(exact)) {
            if (shape.kind !== 'circle' && shape.kind !== 'arc') continue;
            curves.push({ ...shape, id, filled: path.filled });
            if (shape.kind === 'arc') arcs.push({ ...shape, id });
            if (recovered.length < 24) {
                recovered.push({
                    kind: shape.kind,
                    centerMm: position(shape.center),
                    radiusMm: round(shape.radius),
                    ...(shape.kind === 'arc' && {
                        startAngleDeg: round((shape.startAngle * 180) / Math.PI),
                        endAngleDeg: round((shape.endAngle * 180) / Math.PI),
                    }),
                });
            }
        }
    }

    // Recognition on a partial drawing can pair the wrong geometry and labels.
    const dimensionsChecked = !vectorsLimited && segments.length <= 1200 && labels.length <= 350;
    const texts = dimensionsChecked
        ? labels.map(({ text, width, position, rotation, height }, id) => ({
              id: `text-${id}`,
              text,
              rotation,
              height,
              center: {
                  x: position.x + (Math.cos(rotation) * (width ?? 0) - Math.sin(rotation) * height) / 2,
                  y: position.y + (Math.sin(rotation) * (width ?? 0) + Math.cos(rotation) * height) / 2,
              },
          }))
        : [];
    const candidates = dimensionsChecked
        ? recognizePdfDimensions({ segments, polygons, curves, arcs, texts }, { profile: 'import' })
        : [];
    const report = {
        vectorPaths: content.subpaths.length,
        rasterImages: content.images?.length ?? 0,
        recoveredCurves: recovered,
        dimensionsChecked,
        dimensionCandidates: candidates.slice(0, 24).map((candidate) => ({
            kind: candidate.kind,
            printedLabel: candidate.text.text.slice(0, 160),
            positionMm: position(candidate.text.center),
            evidence: candidate.evidence,
        })),
        positionedText: labels.slice(0, 60).map((label) => ({
            text: label.text.slice(0, 180),
            baselineMm: position(label.position),
        })),
        truncated:
            !dimensionsChecked ||
            vectorsLimited ||
            labels.length > 60 ||
            curves.length > recovered.length ||
            candidates.length > 24,
    };
    return { report, labels, candidates };
}

// Merged runs lose the shear of the PDF text matrix. Only restore it when
// the whole page agrees, since a run can span multiple matrices.
function uniformTextOblique(
    operators: { fnArray: number[]; argsArray: (number[] | [number[]])[] },
    ops: { setTextMatrix: number },
) {
    let angle;
    for (const [index, op] of operators.fnArray.entries()) {
        if (op !== ops.setTextMatrix) continue;
        const args = operators.argsArray[index];
        const [a, b, c, d] = Array.isArray(args[0]) ? args[0] : (args as number[]);
        const skew = Math.atan2(a * c + b * d, a * a + b * b);
        if (
            !Number.isFinite(skew) ||
            Math.abs(skew) > Math.PI / 3 ||
            (angle !== undefined && Math.abs(angle - skew) > 0.001)
        )
            return 0;
        angle = skew;
    }
    return angle;
}

async function inspectPdf(data: ArrayBuffer, number: number, scale?: number) {
    const pdfjs: typeof import('pdfjs-dist') = await import(resource('pdf.min.mjs'));
    pdfjs.GlobalWorkerOptions.workerSrc = resource('pdf.worker.min.mjs');
    const loading = pdfjs.getDocument({
        data: new Uint8Array(data),
        cMapUrl: directory('cmaps/'),
        cMapPacked: true,
        standardFontDataUrl: directory('standard_fonts/'),
        wasmUrl: directory('wasm/'),
        iccUrl: directory('iccs/'),
        useWorkerFetch: false,
        disableFontFace: true,
        fontExtraProperties: scale !== undefined,
        isOffscreenCanvasSupported: false,
        isImageDecoderSupported: false,
    });
    try {
        const pdf = await loading.promise;
        if (number > pdf.numPages) return { pageCount: pdf.numPages };
        const page = await pdf.getPage(number);
        const viewport = page.getViewport({ scale: 1 });
        const operators = await page.getOperatorList();
        const vectors: PageVectors = extractPdfImportSubpaths(operators, pdfjs.OPS, viewport, new Map(), undefined, {
            remapContrastInk: false,
        });
        const { report, labels, candidates } = inspectVectors(vectors);
        if (scale !== undefined) {
            const { pdfPageDxf } = await import('./pdf-to-dxf.js');
            vectors.gostStrokes = workerData.gostStrokes === true;
            vectors.textOblique = uniformTextOblique(operators, pdfjs.OPS);
            vectors.paperSize = { width: viewport.width * PDF_PT_TO_MM, height: viewport.height * PDF_PT_TO_MM };
            const layers = splitPdfLayers(vectors, labels, candidates);
            const conversion = await pdfPageDxf(vectors, layers, scale, page.commonObjs, workerData.fontDirectories);
            return { pageCount: pdf.numPages, page: number, conversion };
        }
        const text = (await page.getTextContent()).items
            .flatMap((item) => ('str' in item ? [item.str + (item.hasEOL ? '\n' : ' ')] : []))
            .join('')
            .trim();
        return {
            pageCount: pdf.numPages,
            page: number,
            paperSizeMm: [round(viewport.width * PDF_PT_TO_MM), round(viewport.height * PDF_PT_TO_MM)],
            text: text.slice(0, 8000),
            ...report,
            truncated: report.truncated || text.length > 8000,
        };
    } finally {
        await loading.destroy();
    }
}

if (!parentPort) throw new Error('PDF inspection requires a worker thread');
parentPort.postMessage(await inspectPdf(workerData.data, workerData.page, workerData.scale));
