// The headless plugin ships JavaScript only. Describe the data used by the PDF worker.
declare module '@mlightcad/cad-pdf-plugin-headless' {
    export type Point = { x: number; y: number };
    export type TextRun = {
        text: string;
        position: Point;
        rotation: number;
        height: number;
        width?: number;
        widthFactor?: number;
        fontId?: string;
    };
    type Segment = { kind: string; p0: Point; p1: Point };
    type Path = {
        points: Point[];
        lineWidth: number;
        segments?: Segment[];
        filled?: boolean;
        stroked?: boolean;
        color?: string;
        fillColor?: string;
        clipPath?: unknown;
    };
    export type PdfVectors = { subpaths: Path[]; texts: TextRun[]; images?: unknown[] };
    export type Dimension = {
        kind: string;
        text: { id: string; text: string; center: Point; height: number };
        evidence: unknown;
        arrowSize: number;
        rotation?: number;
        measured?: number;
        dimLinePoint?: Point;
        consumed: (number | string)[];
        extensionIds?: (number | string)[];
    };
    type Angles = { startAngle: number; endAngle: number };
    type Curve =
        | { kind: 'circle'; center: Point; radius: number }
        | ({ kind: 'arc'; center: Point; radius: number } & Angles)
        | ({ kind: 'ellipse'; center: Point; majorAxis: Point; radiusRatio: number } & Angles)
        | { kind: 'spline'; controlPoints: Point[]; knots: number[] };
    export type Shape =
        | Curve
        | { kind: 'line'; start: Point; end: Point }
        | { kind: 'polyline'; vertices: (Point & { bulge?: number })[]; closed: boolean };
    export const PDF_PT_TO_MM: number;
    export function extractPdfImportSubpaths(
        operators: unknown,
        ops: unknown,
        viewport: unknown,
        fonts: Map<string, unknown>,
        page: undefined,
        options: { remapContrastInk: boolean },
    ): PdfVectors;
    export function mergePdfTextRuns(runs: TextRun[]): TextRun[];
    export function recognizePdfCurves(segments: Segment[]): Curve[];
    export function recognizePdfDimensions(
        input: {
            segments: { id: number; p0: Point; p1: Point }[];
            polygons: { id: number; vertices: Point[] }[];
            curves: (Curve & { id: number; filled?: boolean })[];
            arcs: (Curve & { id: number })[];
            texts: Dimension['text'][];
        },
        options: { profile: 'import' },
    ): Dimension[];
    export function resolveAcApPdfImportOptions(options: { scale: number }): { scale: number };
    export function buildPdfImportShapes(
        content: { subpaths: (Path & { layerName: string })[] },
        options: ReturnType<typeof resolveAcApPdfImportOptions>,
    ): { items: { shape: Shape; layerName: string }[]; stats: Record<string, number> };
}

declare module 'opentype.js' {
    export interface Font {
        tables: { os2?: { sCapHeight?: number } };
        unitsPerEm: number;
        charToGlyphIndex(char: string): number;
        charToGlyph(char: string): { index: number; advanceWidth: number; getBoundingBox(): { y2: number } };
    }
    export function parse(bytes: ArrayBuffer): Font;
}
