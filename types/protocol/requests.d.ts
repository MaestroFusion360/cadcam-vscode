export interface GraphicProperties {
    layer: string;
    layerStyle: { color: string; visible: boolean; locked: boolean };
    tags: [number, string][];
    linetype?: [number, string][];
}
export type RecipeLifecycleRequest =
    { type: 'ready' } | { type: 'cancel'; dirty?: boolean } | { type: 'live-rendered'; id: number };
export type DrawingRequest<File> =
    | RecipeLifecycleRequest
    | { type: 'agent-built'; dxf?: string; report?: Record<string, unknown>; error?: string }
    | { type: 'opened'; documentSource: string }
    | { type: 'open' | 'new'; dirty: boolean }
    | { type: 'save'; document: File }
    | { type: 'save-dxf'; dxf: string }
    | { type: 'copy-properties'; properties: GraphicProperties }
    | { type: 'paste-properties'; id: number }
    | { type: 'apply'; dxf: string };
type DocumentRequest<Doc> = { id: number; base: string; document: Doc };
export type SceneRequest<Doc, Selection> =
    | RecipeLifecycleRequest
    | ({ type: 'apply' | 'export-step' } & DocumentRequest<Doc>)
    | ({ type: 'native-preview'; selection?: Selection; worldPivot?: boolean } & DocumentRequest<Doc>)
    | ({ type: 'topology'; object: string; kind: string } & DocumentRequest<Doc>)
    | { type: 'confirm-apply' | 'reject-apply' | 'open' | 'import-model'; id: number }
    | { type: 'save'; id?: number; base?: string; document?: Doc };
