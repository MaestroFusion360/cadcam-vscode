import type { FieldDef, OperationDef, ScenePrimitiveDef } from '../../../src/catalog/opCatalogTypes.js';
import type { Point3 } from '../types.js';

export interface SolidTransform {
    translate?: Point3;
    rotate?: (readonly [axis: string, degrees: number])[];
    scale?: number;
    mirror?: string;
}

export interface SceneBody extends Record<string, unknown> {
    name?: string;
    primitive?: string;
    kind?: string;
    source?: string;
    boolean?: string;
    base?: string;
    tool?: string;
    visible?: boolean;
    axis?: string;
    size?: Point3;
    height?: number;
    radius?: number;
    top_radius?: number;
    sides?: number;
    major_radius?: number;
    minor_radius?: number;
    transform?: SolidTransform;
    assembly?: { path?: string[] };
    bounds?: [Point2Bounds, Point2Bounds, Point2Bounds];
}
type Point2Bounds = [number, number];

export interface SceneAction extends Record<string, unknown> {
    op: string;
    source_action?: number;
    name?: string;
    object?: string;
    primitive?: string;
    tool?: string;
    selection?: string[];
    transform?: SolidTransform;
    select?: { kind?: string; indices?: number[]; selector?: unknown };
    mode?: string;
    first?: Record<string, unknown>;
    second?: Record<string, unknown>;
    value?: unknown;
}

export interface SceneDocument extends Record<string, unknown> {
    version?: number;
    objects?: SceneBody[];
    actions?: SceneAction[];
}

export interface SceneReport extends Record<string, unknown> {
    objects?: SceneBody[];
}

export interface CanvasTopologySelection {
    kind: 'face' | 'edge';
    points: Point3[];
    reference?: Point3;
    second?: { object: string; kind: 'edge' | 'face'; point: Point3 };
}

export type CanvasPick =
    | {
          kind: CanvasTopologySelection['kind'];
          object: string;
          regions: Float32Array[];
          faces: Float32Array[];
          edges: Float32Array[];
          pick(object: string, point: Point3, region: Float32Array): void;
          reset(): void;
          selection(): (CanvasTopologySelection & { object: string }) | undefined;
      }
    | {
          kind: 'pivot' | 'position';
          object: string;
          pick(point: Point3): void;
      };

export type SceneList = 'objects' | 'actions';
export interface SceneClipboard {
    kind: SceneList;
    items: (SceneBody | SceneAction)[];
    bodies: SceneBody[];
}

export interface SceneCamera {
    position: Point3;
    target: Point3;
    zoom: number;
    halfSpan: number;
}

export interface SceneDraft {
    viewKey?: string;
    version: 1;
    mode: 'scene';
    source: '';
    document: SceneDocument;
    recipeBase: string;
    savedSnapshot: string | null;
    selection?: number[];
    selected?: number;
    sceneList?: SceneList;
    operation?: string;
    tab?: string;
    showProperties?: boolean;
    primitivePlane?: string;
    showPrimitivePlanes?: boolean;
    history?: string[];
    future?: string[];
    camera?: SceneCamera;
}

export interface SceneCatalog {
    primitives: readonly ScenePrimitiveDef[];
    sceneActions: readonly OperationDef[];
    topologySelectors: Readonly<Record<string, readonly FieldDef[]>>;
    transform: FieldDef;
}

export interface NativePreview {
    meshes?: string[];
    meshNames?: string[];
    report?: SceneReport;
    scene?: { objects: string[]; actions: string[] };
}
export interface SceneRequest {
    id: number;
    snapshot: string;
    base: string;
}
export type FileOperation = 'export-step' | 'save' | 'open' | 'import-model';
export type PreviewRequestOptions = {
    action?: SceneAction;
    history?: boolean;
    selection?: CanvasTopologySelection;
    worldPivot?: boolean;
};
export type SelectionModifiers = Pick<MouseEvent, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>;

export type ThreeModule = typeof import('three') & {
    OrbitControls: typeof import('three/addons/controls/OrbitControls.js').OrbitControls;
    STLLoader: typeof import('three/addons/loaders/STLLoader.js').STLLoader;
    LineMaterial: typeof import('three/addons/lines/LineMaterial.js').LineMaterial;
    LineSegments2: typeof import('three/addons/lines/LineSegments2.js').LineSegments2;
    LineSegmentsGeometry: typeof import('three/addons/lines/LineSegmentsGeometry.js').LineSegmentsGeometry;
};
export type ThreeObject = import('three').Object3D;
export type Geometry = import('three').BufferGeometry;
export type ViewCube = {
    draw(camera: import('three').OrthographicCamera): void;
    dispose(): void;
};
export type ViewCubeModule = {
    viewCube(
        viewport: HTMLElement,
        select: (position: import('three').Vector3) => void,
        rotate: (x: number, y: number) => void,
    ): ViewCube;
    orientCadView(
        controls: import('three/addons/controls/OrbitControls.js').OrbitControls,
        position: import('three').Vector3,
    ): void;
};
export interface SceneView3D {
    THREE: ThreeModule;
    renderer: import('three').WebGLRenderer;
    scene: import('three').Scene;
    camera: import('three').OrthographicCamera;
    controls: import('three/addons/controls/OrbitControls.js').OrbitControls;
    group: import('three').Group;
    planes: import('three').Group;
    selectedFaces: import('three').Mesh<Geometry, import('three').MeshBasicMaterial>;
    selectedEdges: import('three/addons/lines/LineSegments2.js').LineSegments2;
    displayedRegions?: Float32Array[];

    halfSpan: number;
    lastCount: number;
    cube: ViewCube | null;
    geometryRevision?: string | null;
    geometryPreview?: NativePreview | null;
    invalidate?: () => void;
}

export interface SceneState {
    labels: Record<string, string>;
    primitives: SceneCatalog['primitives'];
    sceneActions: SceneCatalog['sceneActions'];
    topologySelectors: SceneCatalog['topologySelectors'];
    transform?: FieldDef;
    sceneList: SceneList;
    documentFields: Record<string, unknown>;
    inspecting: boolean;
    inspectionReport: SceneReport | null;
    booleanEdit: { operation: string; base: string; tool: string } | null;
    recipeBase: string;
    actionsPresent: boolean;
    actions: SceneAction[];
    objects: SceneBody[];
    selected: number;
    selection: Set<number>;
    clipboard: SceneClipboard | null;
    tab: string;
    history: string[];
    future: string[];
    dirty: boolean;
    savedSnapshot: string | null;
    applyRequest: SceneRequest | null;
    fileRequest: (SceneRequest & { type: FileOperation; refreshAfter: boolean }) | null;
    topologyRequest: (SceneRequest & { index: number; list: SceneList; operation: string }) | null;
    topologyReport: unknown;
    canvasPick: CanvasPick | null;
    showProperties: boolean;
    threeUri: string;
    cubeUri: string;
    view3d: SceneView3D | null;
    threeLoading: boolean;
    editSnapshot: string | null;
    editTimer: number;
    nativePreview: NativePreview | null;
    nativePreviewRequest: (SceneRequest & PreviewRequestOptions) | null;
    requestId: number;
    loading: boolean;
    operation: string;
    primitivePlane: string;
    showPrimitivePlanes: boolean;
    pendingCamera?: SceneCamera;
}

export type ApplyGroupTransform = ReturnType<typeof import('./scene/group-transform.js').createGroupTransform>;
export type BooleanPanel = ReturnType<typeof import('./scene/boolean-operation.js').createBooleanOperation>;
export type Dialogs = ReturnType<typeof import('./ui/dialogs.js').createDialogs>;
export type DraftStore = ReturnType<typeof import('./state/draft-store.js').createDraftStore>;
export type FieldRenderer = ReturnType<typeof import('./ui/field-renderer.js').createFieldRenderer>;
export type FormPanel = ReturnType<typeof import('./ui/form-panel.js').createFormPanel>;
export type JsonPanel = ReturnType<typeof import('./ui/json-panel.js').createJsonPanel>;
export type ListPanel = ReturnType<typeof import('./ui/list-panel.js').createListPanel>;
export type NativePreviewController = ReturnType<typeof import('./vscode/native-preview.js').createNativePreview>;
export type SceneActions = ReturnType<typeof import('./vscode/actions.js').createSceneActions>;
export type SceneCommands = ReturnType<typeof import('./scene/commands.js').createSceneCommands>;
export type SceneHistory = ReturnType<typeof import('./document/history.js').createHistory>;
export type SceneModel = ReturnType<typeof import('./document/scene-model.js').createSceneModel>;
export type SceneView = ReturnType<typeof import('./ui/scene-view.js').createSceneView>;
export type ThreeView = ReturnType<typeof import('./view3d/three-view.js').createThreeView>;
