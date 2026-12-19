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
import { pdfLayers } from './pdf-dxf-layers.mjs';
import { pdfTextMetrics } from './pdf-text-metrics.mjs';

const point = ({ x, y }) => new AcGePoint3d(x, y, 0);

function drawingEntity(shape) {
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
            throw new Error(`Unsupported PDF vector type: ${shape.kind}`);
    }
}

export async function pdfPageDxf(content, { subpaths, labels, arrows = [] }, scale, fontObjects) {
    const options = resolveAcApPdfImportOptions({ scale });
    const { items, stats } = buildPdfImportShapes({ subpaths }, options);
    if (!items.length && !arrows.length) return undefined;
    const db = new AcDbDatabase();
    db.createDefaultData();
    db.insunits = 4;
    const textStyle = 'PDF_TEXT';
    const measure = labels.length ? await pdfTextMetrics(fontObjects, labels) : undefined;
    if (measure) db.tables.textStyleTable.add(new AcDbTextStyleTableRecord({ name: textStyle, font: 'Arial' }));
    const layerCounts = Object.fromEntries(Object.values(pdfLayers).map((layer) => [layer, 0]));
    for (const name of Object.keys(layerCounts)) db.tables.layerTable.add(new AcDbLayerTableRecord({ name }));
    const geometry = items.map(({ shape, layerName }) => {
        const entity = drawingEntity(shape);
        entity.layer = layerName;
        return entity;
    });
    const text = labels.flatMap((run) => {
        if (!(run.height > 0) || !run.text.trim()) return [];
        const label = new AcDbText();
        const { height, widthFactor } = measure(run, scale);
        label.textString = run.text;
        label.position = new AcGePoint3d(run.position.x * scale, run.position.y * scale, 0);
        label.height = height;
        if (Number.isFinite(widthFactor) && widthFactor > 0) label.widthFactor = widthFactor;
        label.rotation = run.rotation;
        label.styleName = textStyle;
        label.layer = run.layerName;
        return [label];
    });
    // PDF draws one arrowhead as an outline plus two halves in many exporters.
    // MiniCAD understands one SOLID triangle, so the original paths are removed.
    const arrowEntities = arrows.map((arrow) => {
        const solid = new AcDbSolid();
        const [tip, left, right] = arrow.points.map(({ x, y }) => point({ x: x * scale, y: y * scale }));
        [tip, left, right, right].forEach((vertex, index) => solid.setPointAt(index, vertex));
        solid.layer = arrow.layerName;
        return solid;
    });
    const entities = [...geometry, ...text, ...arrowEntities];
    for (const entity of entities) {
        const opacity = entity.transparency;
        opacity.alpha = 255;
        entity.transparency = opacity;
        layerCounts[entity.layer]++;
    }
    db.tables.blockTable.modelSpace.appendEntity(entities);
    // MiniCAD's DXF reader expects each header variable to carry a value.
    const dxf = db.dxfOut(undefined, 12, 'AC1021', { format: 'ascii' });
    return {
        dxf: dxf.replace(/^9\r?\n\$UCS(?:BASE|NAME)\r?\n(?=9\r?\n)/gm, ''),
        geometry: stats,
        textEntities: text.length,
        normalizedArrows: arrowEntities.length,
        layerCounts,
        rasterImagesIgnored: content.images?.length ?? 0,
        clippedPaths: content.subpaths.filter(({ clipPath }) => clipPath !== undefined).length,
    };
}
