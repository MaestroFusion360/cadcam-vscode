import type { Shape, Point } from '@mlightcad/cad-pdf-plugin-headless';
import type { PageVectors, splitPdfLayers } from './pdf-dxf-layers.js';
import type { FontObjects } from './pdf-text-metrics.js';
import { gostLayout, loadGostFont } from './pdf-gost.js';
import { buildPdfImportShapes, resolveAcApPdfImportOptions } from '@mlightcad/cad-pdf-plugin-headless';
import {
    AcDbArc,
    AcDbCircle,
    AcDbDatabase,
    AcDbEllipse,
    AcDbLayerTableRecord,
    AcDbLine,
    AcDbPolyline,
    AcDbSolid,
    AcDbSpline,
    AcDbText,
    AcDbTextStyleTableRecord,
    AcGePoint2d,
    AcGePoint3d,
    AcGeVector3d,
} from '@mlightcad/data-model';
import { pdfLayers } from './pdf-dxf-layers.js';
import { pdfTextMetrics } from './pdf-text-metrics.js';

const point = ({ x, y }: Point) => new AcGePoint3d(x, y, 0);

function drawingEntity(shape: Shape) {
    switch (shape.kind) {
        case 'line':
            return new AcDbLine(point(shape.start), point(shape.end));
        case 'circle':
            return new AcDbCircle(point(shape.center), shape.radius);
        case 'arc':
            return new AcDbArc(point(shape.center), shape.radius, shape.startAngle, shape.endAngle);
        case 'ellipse': {
            const { x, y } = shape.majorAxis;
            const major = Math.hypot(x, y);
            return new AcDbEllipse(
                point(shape.center),
                AcGeVector3d.Z_AXIS,
                new AcGeVector3d(x, y, 0),
                major,
                major * shape.radiusRatio,
                shape.startAngle,
                shape.endAngle,
            );
        }
        case 'polyline': {
            const polyline = new AcDbPolyline();
            shape.vertices.forEach(({ x, y, bulge }, index) =>
                polyline.addVertexAt(index, new AcGePoint2d(x, y), bulge),
            );
            polyline.closed = shape.closed;
            return polyline;
        }
        case 'spline':
            return new AcDbSpline(shape.controlPoints.map(point), shape.knots);
        default:
            throw new Error(`Unsupported PDF vector type: ${(shape as { kind: string }).kind}`);
    }
}

export async function pdfPageDxf(
    content: PageVectors,
    { subpaths, labels, arrows }: ReturnType<typeof splitPdfLayers>,
    scale: number,
    fontObjects: FontObjects,
    fontDirectories: string[] = [],
) {
    const options = resolveAcApPdfImportOptions({ scale });
    const { items, stats } = buildPdfImportShapes({ subpaths }, options);
    if (!items.length && !arrows.length) return undefined;
    const db = new AcDbDatabase();
    db.createDefaultData();
    db.insunits = 4;
    const styles = new Set<string>();
    const measure = labels.length ? await pdfTextMetrics(fontObjects, labels) : undefined;

    const layerCounts = Object.fromEntries(Object.values(pdfLayers).map((layer) => [layer, 0]));
    for (const name of Object.keys(layerCounts)) db.tables.layerTable.add(new AcDbLayerTableRecord({ name }));
    const geometry = items.map(({ shape, layerName }) => {
        const entity = drawingEntity(shape);
        entity.layer = layerName;
        return entity;
    });
    const fonts = new Map<string, Awaited<ReturnType<typeof loadGostFont>>>();
    const strokes = [];
    const text = [];
    for (const run of labels) {
        if (!measure || !(run.height > 0) || !run.text.trim()) continue;
        const label = new AcDbText();
        const { height, widthFactor } = measure(run, scale);
        label.textString = run.text;
        label.position = new AcGePoint3d(run.position.x * scale, run.position.y * scale, 0);
        label.height = height;
        if (widthFactor !== undefined && Number.isFinite(widthFactor) && widthFactor > 0)
            label.widthFactor = widthFactor;
        label.rotation = run.rotation;
        const source = run.fontId && fontObjects.has(run.fontId) ? fontObjects.get(run.fontId)?.name : '';
        const gost = /^(?:[A-Z]{6}\+)?GOSTT?ype([AB])U?$/i.exec(source?.replaceAll(' ', '') ?? '');
        const style = gost ? 'GOST_' + gost[1].toUpperCase() + 'U' : 'PDF_TEXT';
        if (gost) {
            // KOMPAS unifonts use U+2205 for the technical diameter sign.
            label.textString = run.text.replaceAll('\u2300', '\u2205');
            if (!fonts.has(style)) fonts.set(style, await loadGostFont(style, fontDirectories));
            if (content.gostStrokes && !fonts.get(style)) throw new Error('Missing local font: ' + style + '.shx');
            label.oblique = content.textOblique ?? 0;
            const layout = gostLayout(
                fonts.get(style),
                { ...run, text: label.textString },
                height,
                scale,
                label.oblique,
                content.gostStrokes,
            );
            if (layout?.lines?.length) {
                for (const vertices of layout.lines) {
                    const stroke = drawingEntity({ kind: 'polyline', vertices, closed: false });
                    stroke.layer = run.layerName;
                    strokes.push(stroke);
                }
                continue;
            }
            label.widthFactor = layout?.widthFactor ?? run.widthFactor ?? 1;
        }
        if (!styles.has(style)) {
            db.tables.textStyleTable.add(
                new AcDbTextStyleTableRecord({ name: style, font: gost ? style + '.shx' : 'Arial' }),
            );
            styles.add(style);
        }
        label.styleName = style;
        label.layer = run.layerName;
        text.push(label);
    }
    for (const font of fonts.values()) font?.release();
    // PDF draws one arrowhead as an outline plus two halves in many exporters.
    // MiniCAD understands one SOLID triangle, so the original paths are removed.
    const arrowEntities = arrows.map((arrow) => {
        const solid = new AcDbSolid();
        const [tip, left, right] = arrow.points.map(({ x, y }) => point({ x: x * scale, y: y * scale }));
        [tip, left, right, right].forEach((vertex, index) => solid.setPointAt(index, vertex));
        solid.layer = arrow.layerName;
        return solid;
    });
    const entities = [...geometry, ...strokes, ...text, ...arrowEntities];
    for (const entity of entities) {
        const opacity = entity.transparency;
        opacity.alpha = 255;
        entity.transparency = opacity;
        layerCounts[entity.layer]++;
    }
    db.tables.blockTable.modelSpace.appendEntity(entities);
    // MiniCAD's DXF reader expects each header variable to carry a value.
    const dxf = db.dxfOut(undefined, 12, 'AC1021', { format: 'ascii' });
    if (typeof dxf !== 'string') throw new Error('Expected ASCII DXF output');
    return {
        // The data model strips extensions from normal STYLE font names.
        dxf: dxf
            .replace(/^3(\r?\n)(GOST_[AB]U)(?=\r?\n0\r?\n(?:STYLE|ENDTAB)\r?$)/gm, '3$1$2.shx')
            .replace(/^9\r?\n\$UCS(?:BASE|NAME)\r?\n(?=9\r?\n)/gm, ''),
        geometry: stats,
        textEntities: text.length,
        textStrokes: strokes.length,
        normalizedArrows: arrowEntities.length,
        layerCounts,
        rasterImagesIgnored: content.images?.length ?? 0,
        clippedPaths: content.subpaths.filter(({ clipPath }) => clipPath !== undefined).length,
    };
}
