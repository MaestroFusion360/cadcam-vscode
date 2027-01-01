import type { DrawingRequest, SceneRequest } from './requests.js';
import type { Point3 } from '../../src/recipeEditor/types.js';
import type {
    DrawingDocument,
    DrawingEditorState,
    EditableDrawingFile,
    NativeDrawingResources,
} from '../../src/recipeEditor/drawing-editor/types.js';
import type {
    CanvasTopologySelection,
    NativePreview,
    SceneAction,
    SceneCatalog,
    SceneDocument,
    SceneDraft,
    SceneReport,
} from '../../src/recipeEditor/scene-editor/types.js';
import type { createInspector } from '../../src/recipeEditor/drawing-editor/document/inspect.js';

export interface WebviewBridge<Inbound extends { type: string }, Outbound extends { type: string }, State = unknown> {
    post(message: Outbound): void;
    onMessage(receive: (message: Inbound) => void): void;
    getState(): State | undefined;
    setState(state: State): State;
}

type Init = {
    liveFrame?: number;
    live?: boolean;
    type: 'init';
    title: string;
    locale?: string;
    labels?: Record<string, string>;
    /** Enables the extension-host test probe; never set in normal editor sessions. */
    debug?: boolean;
};

export type DebugHostMessage = {
    type: 'debug-request';
    id: number;
    action: 'snapshot' | 'click' | 'set-value' | 'click-at' | 'wheel' | 'press-key';
    selector?: string;
    value?: string;
    deltaY?: number;
    x?: number;
    y?: number;
    key?: string;
    code?: string;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
};

export type DebugWebviewMessage = {
    type: 'debug-response';
    id: number;
    state?: unknown;
    error?: string;
};

export type DrawingHostMessage =
    | (Init & { mode: 'create' | 'edit' | 'inspect'; native?: NativeDrawingResources; documentSource?: string })
    | ({ type: 'loaded'; source?: string; documentSource?: string; liveFrame?: number } & (
          { drawing: string; document?: never } | { drawing?: never; document: DrawingDocument | EditableDrawingFile }
      ))
    | { type: 'agent-build'; actions: Record<string, unknown>[]; previewSteps: boolean }
    | { type: 'agent-saved'; path: string }
    | { type: 'agent-error'; message: string }
    | { type: 'new-approved' }
    | { type: 'graphic-properties'; id: number; properties?: import('./requests.js').GraphicProperties }
    | {
          type: 'open-finished' | 'save-finished' | 'save-dxf-finished' | 'apply-finished' | 'cancel-finished';
          error?: string;
      }
    | { type: 'saved'; path: string }
    | { type: 'live-error'; message: string }
    | DebugHostMessage;
export type DrawingWebviewMessage =
    | DrawingRequest<EditableDrawingFile | ReturnType<ReturnType<typeof createInspector>['inspectDocument']>>
    | DebugWebviewMessage;
export type DrawingDraft = {
    viewKey?: string;
    version: 1;
    mode: 'drawing';
    source: string;
    file: EditableDrawingFile;
    dirty: boolean;
} & DrawingEditorState;
export type DrawingBridge = WebviewBridge<DrawingHostMessage, DrawingWebviewMessage, DrawingDraft>;

export type LoadedScene = { kind: 'scene'; document: SceneDocument; base?: string; errors?: string[] };
export type SceneHostMessage =
    | (Init & { catalog?: SceneCatalog; three?: string; cube?: string; recipeBase?: string } & (
              | { mode: 'scene'; report?: never; source?: never }
              | { mode: 'inspect'; report?: SceneReport; source: string }
          ))
    | ({ type: 'loaded' } & LoadedScene)
    | ({ type: 'inspection-preview'; error?: string; liveStep?: string; liveFrame?: number } & NativePreview)
    | ({
          type: 'native-preview';
          id: number;
          error?: string;
          resolvedAction?: SceneAction;
          measurementResult?: import('../../src/recipeEditor/scene-editor/ui/measurement.js').MeasurementResult;
          resolvedPoint?: Point3;
          insertAt?: number;
      } & NativePreview)
    | { type: 'topology'; id: number; error?: string; report?: unknown }
    | { type: 'model-imported'; source: string }
    | { type: 'invalid' | 'error'; message: string }
    | { type: 'apply-checked'; id: number; error?: string }
    | { type: 'file-finished'; id: number; error?: string; exported?: string }
    | { type: 'saved'; id?: number; path: string; snapshot: string }
    | { type: 'report-saved'; path: string }
    | { type: 'live-error'; message: string }
    | DebugHostMessage;

export type SceneWebviewMessage = SceneRequest<SceneDocument, CanvasTopologySelection> | DebugWebviewMessage;
export type SceneBridge = WebviewBridge<SceneHostMessage, SceneWebviewMessage, SceneDraft>;
