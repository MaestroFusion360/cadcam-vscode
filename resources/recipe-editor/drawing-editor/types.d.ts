import type { Point2, Vertex } from '../types.js';
import type { readDxfDocument } from './document/dxf-document.js';
import type { createEntityGeometry } from './document/entities.js';

export interface Layer {
    color: string;
    visible: boolean;
    locked: boolean;
}

export interface Annotation {
    gostFont?: string;
    fit?: string;
    show_fit?: boolean;
    nominal?: string;
    automatic?: boolean;
    numeric_override?: boolean;
    symbol?: string;
    parentheses?: boolean;
    before?: string;
    after?: string;
    below?: string;
    prefix?: string;
    suffix?: string;
    dimlfac?: number;
    unit?: string;
    tolerance_decimals?: number;
}

export interface DimensionTolerance {
    format: string;
    upper: number;
    lower: number;
}

export interface DimensionStyle {
    override?: string;
    height: number;
    arrowSize?: number;
    arrowWidth?: number;
    extensionOffset?: number;
    extensionOvershoot?: number;
    textGap?: number;
    decimals?: number;
    trimZeros?: boolean;
    annotation?: Annotation;
    tolerance?: DimensionTolerance;
}

interface ShapeFields extends Partial<DimensionStyle> {
    vertices?: Vertex[];
    closed?: boolean;
    p?: Point2;
    a?: Point2;
    b?: Point2;
    points?: Point2[];
    center?: Point2;
    major?: Point2;
    ratio?: number;
    text?: string;
    angle?: number;
    width?: number;
    align?: string;
    attachment?: number;
    top?: boolean;
    rawText?: string;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    gostFont?: string;
    textStyle?: string;
    widthFactor?: number;
    oblique?: number;
    arrowLength?: number;
    headStyle?: string;
    dim?: string;
    textPosition?: Point2;
    textAngle?: number;
    loops?: ContourShape[];
    spacing?: number;
    solid?: boolean;
    stack?: { top: string; bottom: string; scale: number; end: string };
}

export type ContourKind = 'line' | 'arc' | 'circle' | 'polyline' | 'rectangle';
export type ContourShape = ShapeFields & {
    kind: ContourKind;
    vertices: Vertex[];
    closed: boolean;
};
export type TextShape = ShapeFields & { kind: 'text'; p: Point2; height: number; text: string };
export type LeaderShape = ShapeFields & { kind: 'leader'; points: Point2[]; height: number; text: string };
export type Shape = ShapeFields &
    (
        | ContourShape
        | TextShape
        | LeaderShape
        | { kind: 'point'; p: Point2 }
        | { kind: 'ellipse'; center: Point2; major: Point2; ratio: number }
        | { kind: 'spline'; points: Point2[] }
        | { kind: 'dimension'; a: Point2; b: Point2 }
        | { kind: 'hatch'; loops: ContourShape[] }
    );
export type DrawingEntity = Shape & { id: number; layer: string };
export type TextDraft = Partial<TextShape | LeaderShape> & { kind: 'text' | 'leader'; id?: number; boxHeight?: number };

export interface DrawingDocument {
    units?: number;
    layers: Record<string, Layer>;
    entities: DrawingEntity[];
}

export type EditableDrawingFile =
    ({ format: 'MiniCAD-JS'; version: 1 } & DrawingDocument) | { format: 'MiniCAD-JS'; version: 1; dxf: string };

export type DxfTag = [code: number, value: string];
export type OutputDxfTag = [code: number, value: string | number];

export interface DxfRecord {
    start: number;
    end: number;
    type: string;
    tags: DxfTag[];
}
export interface DxfBlock {
    base: Point2;
    entities: DxfRecord[];
}

export interface RetainedEntity {
    layer: string;
    type: string;
    incomplete?: boolean;
}
export interface DrawingReference {
    kind: 'reference';
    layer: string;
    paths: Point2[][];
    texts: TextShape[];
    snapShapes: (Shape & { layer: string })[];
    incomplete?: boolean;
}
export interface ImportedDrawing {
    source: ReturnType<typeof readDxfDocument>;
    initial: DrawingDocument;
    references: DrawingReference[];
    retained: RetainedEntity[];
}
export type EntityGeometry = ReturnType<typeof createEntityGeometry>;
export type EntitySpec =
    | ['LINE', [Point2, Point2]]
    | ['CIRCLE', [Point2, number]]
    | ['ARC', [Point2, number, number, number]]
    | ['LWPOLYLINE', [(Point2 | Vertex)[], boolean?]]
    | ['ELLIPSE', [Point2, Point2, number]]
    | ['SPLINE', [Point2[]]];

export interface NativeDrawingResources {
    adapter: string;
    engine: string;
}
export type DrawingHit = {
    entity: DrawingEntity;
    segment?: InstanceType<typeof import('./geometry/geometry.js').Geometry.Segment>;
    point: Point2;
    index: number;
};
export type DrawingDrag =
    | { type: 'pan'; start: Point2; origin: Point2 }
    | { type: 'window'; start: Point2; end: Point2; add: boolean; subtract: boolean };
export type RenderInput = { drag?: DrawingDrag; mouse?: Point2; snapPoint?: Point2 };

export type AnnotationDialogs = ReturnType<typeof import('./commands/annotations.js').createAnnotationDialogs>;
export type ArrayCommands = ReturnType<typeof import('./commands/arrays.js').createArrayCommands>;
export type CommandInputs = ReturnType<typeof import('./commands/inputs.js').createCommandInputs>;
export type CommandSession = ReturnType<typeof import('./commands/session.js').createCommandSession>;
export type DocumentIo = ReturnType<typeof import('./io/document-io.js').createDocumentIo>;
export type DrawingCommands = ReturnType<typeof import('./commands/controller.js').createCommandController>;
export type DrawingStore = ReturnType<typeof import('./document/document-store.js').createDrawingStore>;
export type DxfReader = ReturnType<typeof import('./io/dxf-reader.js').createDxfReader>;
export type DxfWriter = ReturnType<typeof import('./io/dxf-writer.js').createDxfWriter>;
export type EditingCommands = ReturnType<typeof import('./commands/editing.js').createEditingCommands>;
export type LayersPanel = ReturnType<typeof import('./ui/layers-panel.js').createLayersPanel>;
export type Measurements = ReturnType<typeof import('./ui/measurement-fields.js').createMeasurementFields>;
export type NativeView = ReturnType<typeof import('./vscode/native-view.js').createNativeDrawingView>;
export type Pointer = ReturnType<typeof import('./input/pointer.js').createPointer>;
export type Renderer = ReturnType<typeof import('./rendering/renderer.js').createRenderer>;
export type SnapController = ReturnType<typeof import('./snapping/controller.js').createSnapController>;
export type ToolPanel = ReturnType<typeof import('./ui/tool-panel.js').createToolPanel>;
export type Toolbar = ReturnType<typeof import('./ui/toolbar.js').createToolbar>;
export type TransformCommands = ReturnType<typeof import('./commands/transforms.js').createTransformCommands>;
export type Viewport = ReturnType<typeof import('./rendering/viewport.js').createViewport>;
