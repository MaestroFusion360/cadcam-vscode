import type { Point2, Vertex } from '../types.js';
import type { readDxfDocument } from './document/dxf-document.js';
import type { createEntityGeometry } from './document/entities.js';

export interface Layer {
    color: string;
    visible: boolean;
    locked: boolean;
}

export interface Annotation {
    placement?: 'auto' | 'inside' | 'outside';
    shelf_direction?: '' | 'left' | 'right' | 'up' | 'down';
    shelf_elbow?: Point2;
    radial_location?: Point2;
    extension_lines?: boolean;
    dimension_lines?: boolean;
    arrow?: string;
    symbol_explicit?: boolean;
    layout_version?: number;
    source_binding?: { kind: string; handles: string[]; indices: number[] };
    source_signature?: unknown;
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
    tolerance_scale?: number;
    suffix_text?: string;
    underline?: boolean;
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

export interface DxfAttributeSnapshot {
    type: string;
    tags: DxfTag[];
}
export type { GraphicProperties } from '../../../types/protocol/requests.js';
interface ShapeBase {
    attributeSourceId?: number;
    attributeSnapshot?: DxfAttributeSnapshot;
    angle?: number;
}
interface Lettering extends ShapeBase {
    text: string;
    height: number;
    bold?: boolean;
    italic?: boolean;
    underline?: boolean;
    gostFont?: string;
    textStyle?: string;
    textFont?: string;
    widthFactor?: number;
    oblique?: number;
}
export type ContourKind = 'line' | 'arc' | 'circle' | 'polyline' | 'rectangle';
export interface ContourShape extends ShapeBase {
    dashdot?: boolean;
    centerline?: 'DASHDOT' | 'CONTINUOUS';
    kind: ContourKind;
    vertices: [Vertex, Vertex, ...Vertex[]];
    closed: boolean;
}
export interface TextShape extends Lettering {
    kind: 'text';
    p: Point2;
    width?: number;
    align?: string;
    attachment?: number;
    top?: boolean;
    rawText?: string;
    nativeText?: { horizontal: number; vertical: number; insertion: Point2; alignment?: Point2; generation?: number };
    stack?: { top: string; bottom: string; scale: number; end: string };
}
export type LeaderShape = Lettering & { kind: 'leader'; headStyle?: string; arrowWidth?: number } & (
        | { arrowLength?: undefined; points: [Point2, Point2, ...Point2[]] }
        | { arrowLength: number; points: [Point2, Point2, Point2, ...Point2[]] }
    );
export type DimensionKind = 'horizontal' | 'vertical' | 'aligned' | 'radius' | 'diameter' | 'angular';
export type DimensionShape = ShapeBase &
    Omit<DimensionStyle, 'height'> & {
        kind: 'dimension';
        sources?: { id: number; index: number }[];
        height?: number;
        a: Point2;
        b: Point2;
        p: Point2;
        textPosition?: Point2;
        textAngle?: number;
    } & ({ dim: Exclude<DimensionKind, 'angular'> } | { dim: 'angular'; center: Point2 });
export type ClosedContour = ContourShape & { closed: true };
export interface HatchFamily {
    angle: number;
    base: Point2;
    offset: Point2;
    dashes: number[];
}
export interface HatchShape extends ShapeBase {
    kind: 'hatch';
    loops: [ClosedContour, ...ClosedContour[]];
    spacing?: number;
    solid?: boolean;
    nativeSolid?: boolean;
    pattern?: string;
    patternScale?: number;
    woodName?: string;
    woodScale?: number;
    patternLines?: HatchFamily[];
}
export type SymbolFamily = 'surface' | 'datum' | 'gdt';
export type SurfaceFinishType = 'Basic' | 'Removal required' | 'Removal prohibited';
export interface GdtDatum {
    label: string;
    modifier: string;
}
interface SymbolShapeBase extends ShapeBase {
    kind: 'symbol';
    p: Point2;
    scale: number;
    height: number;
}
export interface SurfaceSymbolShape extends SymbolShapeBase {
    family: 'surface';
    surface_type: SurfaceFinishType;
    parameter: string;
    value: string;
    extra?: string;
    parenthesized_sign?: boolean;
}
export interface DatumSymbolShape extends SymbolShapeBase {
    family: 'datum';
    datum: string;
}
export interface GdtSymbolShape extends SymbolShapeBase {
    family: 'gdt';
    gdt_type: string;
    tolerance: string;
    datums: GdtDatum[];
    modifier?: string;
    tolerance_prefix?: string;
    diameter?: boolean;
}
export interface DraftParameters {
    tool: 'detail' | 'view' | 'section' | 'thread' | 'position';
    color?: number;
    true_color?: number | null;
    lineweight?: number;
    section_points?: Point2[];
    caption_point?: Point2;
    section_caption?: boolean;
    section_text_version?: number;
    section_connectors?: boolean;
    reverse?: boolean;
    stroke_length?: number;
    arrow_offset?: number;
    diameter?: number;
    pitch?: number;
    internal?: boolean;
    blind?: boolean;
    hole_diameter?: number;
    hole_depth?: number;
    chamfer_depth?: number;
    dimensions?: boolean;
    representation?: string;
    unit_factor?: number;
    centerline_color?: string;
    label: string;
    detail_shape?: 'circle' | 'oval';
    radius_x?: number;
    radius_y?: number;
    detail_mode?: 'annotation';
    anchor?: Point2;
    elbow?: Point2;
    shelf_end?: Point2;
    shelf_length?: number;
    shelf_side?: number;
    arrow_length: number;
    arrow_width: number;
    arrow_scale: number;
    head: string;
    length: number;
}
export interface DraftSymbol extends SymbolShapeBase {
    family: 'macro';
    parameters: DraftParameters;
}
export type SymbolShape = DraftSymbol | SurfaceSymbolShape | DatumSymbolShape | GdtSymbolShape;
export interface SymbolTextPrimitive {
    type: 'text';
    gostFont?: string;
    p: Point2;
    text: string;
    height: number;
    angle: number;
    align: 'left' | 'center';
    attachment?: 5;
}
export type SymbolPrimitive =
    | { type: 'line'; a: Point2; b: Point2; weight?: number; linetype?: string }
    | { type: 'circle'; center: Point2; radius: number; weight?: number; filled?: boolean }
    | { type: 'arc'; center: Point2; radius: number; weight?: number; start: number; sweep: number }
    | { type: 'triangle'; points: [Point2, Point2, Point2] }
    | { type: 'ellipse'; center: Point2; rx: number; ry: number; angle: number }
    | SymbolTextPrimitive;
// Shared geometry code probes optional properties. Forbid fields belonging
// exclusively to a different variant, while preserving discriminant narrowing.
type Keys<T> = T extends object ? keyof T : never;
type Exclusive<T, K extends PropertyKey = Keys<T>> = T extends object
    ? T & { [P in Exclude<K, keyof T>]?: never }
    : never;
export type BlockMember = (
    | ContourShape
    | TextShape
    | HatchShape
    | BlockShape
    | (ShapeBase & { kind: 'point'; p: Point2 })
    | (ShapeBase & { kind: 'ellipse'; center: Point2; major: Point2; ratio: number })
    | (ShapeBase & { kind: 'spline'; points: [Point2, Point2, Point2, Point2, ...Point2[]] })
) & { layer: string };
export interface BlockShape extends ShapeBase {
    kind: 'block';
    name: string;
    macro?: boolean;
    p: Point2;
    scale: number;
    members: BlockMember[];
}
export type Shape = Exclusive<
    | ContourShape
    | TextShape
    | LeaderShape
    | DimensionShape
    | HatchShape
    | SymbolShape
    | BlockShape
    | (ShapeBase & { kind: 'point'; p: Point2 })
    | (ShapeBase & { kind: 'xline'; p: Point2; direction: Point2; segmentLength?: number })
    | (ShapeBase & { kind: 'ellipse'; center: Point2; major: Point2; ratio: number })
    | (ShapeBase & { kind: 'spline'; points: [Point2, Point2, Point2, Point2, ...Point2[]] })
>;
export type DrawingEntity = Shape & { id: number; layer: string };
export interface DrawingView {
    zoom: number;
    ox: number;
    oy: number;
}
export interface DrawingHistoryChange {
    id: number;
    before?: string;
    after?: string;
}
export interface DrawingHistoryEntry {
    changes: DrawingHistoryChange[];
    beforeOrder?: number[];
    afterOrder?: number[];
    beforeFields?: string;
    afterFields?: string;
    bytes: number;
}
export interface DrawingHistoryState {
    undo: DrawingHistoryEntry[];
    redo: DrawingHistoryEntry[];
    nextId: number;
}
export interface DrawingEditorState {
    selection?: number[];
    view?: DrawingView;
    tool?: string;
    grid?: boolean;
    gridStep?: string;
    displayUnit?: string;
    snap?: string[];
    layer?: string;
    history?: DrawingHistoryState;
}
export type TextAppearance = { bold: boolean; italic: boolean; underline: boolean };
export type TextStyleKey = keyof TextAppearance;
export type TextDraft = Exclusive<
    | (Partial<Omit<TextShape, 'kind'>> & { kind: 'text'; id?: number; boxHeight?: number })
    | (Partial<Omit<LeaderShape, 'kind' | 'points'>> & {
          kind: 'leader';
          id?: number;
          boxHeight?: number;
          points: Point2[];
      })
>;

export interface DrawingDocument {
    units?: number;
    layers: Record<string, Layer>;
    entities: DrawingEntity[];
    drawOrder?: number[];
    linetypes?: Record<string, DxfTag[]>;
    macroEdit?: { reference: BlockShape & { layer: string }; before: number[]; members: number[] };
}

export type EditableDrawingFile =
    | ({ format: 'MiniCAD-JS'; version: 1 } & DrawingDocument)
    | { format: 'MiniCAD-JS'; version: 1; dxf: string; editing?: DrawingDocument };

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
    orderIncomplete?: boolean;
}
export interface DrawingReference {
    id?: number;
    frame?: { id: number; size: Point2 };
    kind: 'reference';
    layer: string;
    paths: Point2[][];
    texts: TextShape[];
    snapShapes: (Shape & { layer: string })[];
    incomplete?: boolean;
    orderIncomplete?: boolean;
}
export interface ImportedDrawing {
    source: ReturnType<typeof readDxfDocument>;
    initial: DrawingDocument;
    references: DrawingReference[];
    retained: RetainedEntity[];
}
export type EntityGeometry = ReturnType<typeof createEntityGeometry>;
export type PropertyTransfer = ReturnType<typeof import('./document/property-transfer.js').createPropertyTransfer>;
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
    | { type: 'window'; start: Point2; end: Point2; add: boolean; subtract: boolean }
    | {
          type: 'stretch';
          stage: 'define';
          start: Point2;
          origin: Point2;
          current: Point2;
      }
    | {
          type: 'stretch';
          stage: 'move';
          origin: Point2;
          anchor: Point2;
          current: Point2;
      }
    | {
          type: 'text';
          start: Point2;
          startCanvas: Point2;
          current: Point2;
          offset: Point2;
          ids: number[];
          active: boolean;
      };
export type SnapTarget = { point: readonly number[]; kind: string };
export type RenderInput = { drag?: DrawingDrag; mouse?: Point2; snapPoint?: SnapTarget };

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
