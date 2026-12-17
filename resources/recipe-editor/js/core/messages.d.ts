import type { Point3 } from '../../types.js';
import type { DrawingDocument, EditableDrawingFile, NativeDrawingResources } from '../../drawing-editor/types.js';
import type {
    CanvasTopologySelection,
    NativePreview,
    SceneAction,
    SceneCatalog,
    SceneDocument,
    SceneDraft,
    SceneReport,
} from '../../scene-editor/types.js';
import type { createInspector } from '../../drawing-editor/document/inspect.js';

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
};
type ReadyOrCancel = { type: 'ready' | 'cancel' } | { type: 'live-rendered'; id: number };

export type DrawingHostMessage =
    | (Init & { mode: 'create' | 'edit' | 'inspect'; native?: NativeDrawingResources })
    | ({ type: 'loaded'; source?: string; liveFrame?: number } & (
          { drawing: string; document?: never } | { drawing?: never; document: DrawingDocument | EditableDrawingFile }
      ))
    | { type: 'new-approved' }
    | { type: 'open-finished' | 'save-finished' | 'apply-finished'; error?: string }
    | { type: 'saved'; path: string }
    | { type: 'live-error'; message: string };
export type DrawingWebviewMessage =
    | ReadyOrCancel
    | { type: 'open' | 'new'; dirty: boolean }
    | {
          type: 'save';
          document: EditableDrawingFile | ReturnType<ReturnType<typeof createInspector>['inspectDocument']>;
      }
    | { type: 'apply'; dxf: string };
export type DrawingBridge = WebviewBridge<DrawingHostMessage, DrawingWebviewMessage>;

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
          measurementResult?: import('../../scene-editor/ui/measurement.js').MeasurementResult;
          resolvedPoint?: Point3;
      } & NativePreview)
    | { type: 'topology'; id: number; error?: string; report?: unknown }
    | { type: 'model-imported'; source: string }
    | { type: 'invalid' | 'error'; message: string }
    | { type: 'apply-checked'; id: number; error?: string }
    | { type: 'file-finished'; id: number; error?: string }
    | { type: 'saved'; id?: number; path: string; snapshot: string }
    | { type: 'report-saved'; path: string }
    | { type: 'live-error'; message: string };

type DocumentRequest = { id: number; base: string; document: SceneDocument };
export type SceneWebviewMessage =
    | ReadyOrCancel
    | ({ type: 'apply' } & DocumentRequest)
    | ({ type: 'native-preview'; selection?: CanvasTopologySelection; worldPivot?: boolean } & DocumentRequest)
    | ({ type: 'topology'; object: string; kind: string } & DocumentRequest)
    | { type: 'confirm-apply' | 'reject-apply' | 'open' | 'import-model'; id: number }
    | ({ type: 'save' } & Partial<DocumentRequest>);
export type SceneBridge = WebviewBridge<SceneHostMessage, SceneWebviewMessage, SceneDraft>;
