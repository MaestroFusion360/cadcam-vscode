export interface PreviewSelectionPoint {
    x: number;
    y: number;
}

export interface PreviewSelectionPick extends PreviewSelectionPoint {
    handle: string;
    segment?: number;
}

export interface PreviewSelection {
    points: PreviewSelectionPoint[];
    picks: PreviewSelectionPick[];
    release(): void;
}

export interface PreviewSelectionOptions {
    mode: 'points' | 'entities';
    title: string;
    count: number;
    min?: number;
    groups?: string[][];
    edges?: boolean;
    editable?: boolean;
    types?: readonly string[];
}

/** Binary trajectory buffers and tabular metadata produced for the NC viewer. */
export interface PreviewTrace {
    cutting: ArrayBuffer;
    rapid: ArrayBuffer;
    progress: ArrayBuffer;
    lines: ArrayBuffer;
    toolIndices: ArrayBuffer;
    motionValues: ArrayBuffer;
    tools: string[];
    turningAxes: boolean;
    diagnostics: string[];
    diagnosticEntries: { line?: number; message: string }[];
    complete: boolean;
    controller?: string;
    language?: string;
}

/** Data sent from the host in answer to a `load` request. */
export type PreviewLoadData =
    { url: string } | { project: { drawing: ArrayBuffer; cam: ArrayBuffer } } | { trace: PreviewTrace };

export type PreviewExportData =
    | { kind: 'text'; text: string }
    | { kind: 'svg'; bytes: ArrayBuffer }
    | { kind: 'jpeg'; bytes: ArrayBuffer; width: number; height: number; widthMm?: number; heightMm?: number };

/**
 * Messages posted by the preview webview to the extension host.
 * Keep this the single source of truth for both sides of the channel.
 */
export type PreviewWebviewRequest =
    | {
          type: 'load';
          id: number;
          language?: string;
          arcType?: string;
          kinematics?: string;
      }
    | { type: 'ready'; id: number; canSelect?: boolean; error?: string }
    | {
          type: 'selection';
          id: number;
          cancelled?: boolean;
          unavailable?: boolean;
          points?: PreviewSelectionPoint[];
          picks?: PreviewSelectionPick[];
      }
    | { type: 'previewError'; detail: string }
    | { type: 'sourceText'; id?: number; diagnostic?: boolean }
    | { type: 'kinematicsProfiles' }
    | { type: 'nativeState'; id: number; language?: string }
    | {
          type: 'export';
          id: number;
          format: 'svg' | 'pdf' | 'txt';
          name: string;
          data: PreviewExportData;
      }
    | { type: 'source' }
    | { type: 'openNative'; id: number; language?: string }
    | { type: 'exportPdfDxf'; id: number; page: number }
    | { type: 'pickLine' | 'revealTraceLine'; id: number; line: number };

/** Messages posted by the extension host to the preview webview. */
export type PreviewHostMessage =
    | { type: 'reload' }
    | { type: 'highlightLine'; id: number; line: number }
    | ({ type: 'select'; id: number } & PreviewSelectionOptions)
    | { type: 'selectionClear'; id: number }
    | { type: 'exportDone'; id: number }
    | { type: 'exportDxfDone'; id: number }
    | { type: 'kinematicsProfiles'; profiles?: string[] }
    | { type: 'nativeState'; id: number; available: boolean; message?: string }
    | { type: 'nativeError'; id: number; message: string }
    | { type: 'sourceText'; id?: number; text?: string; diagnostic?: boolean }
    | { type: 'error'; id: number; message: string }
    | ({ type: 'data'; id: number } & PreviewLoadData);

export type PreviewLoadRequest = Extract<PreviewWebviewRequest, { type: 'load' }>;
export type PreviewExportRequest = Extract<PreviewWebviewRequest, { type: 'export' }>;
export type PreviewSelectionMessage = Extract<PreviewWebviewRequest, { type: 'ready' | 'selection' }>;
