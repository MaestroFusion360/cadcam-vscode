declare function acquireVsCodeApi(): {
    getState(): Record<string, unknown> | undefined;
    setState(value: Record<string, unknown>): void;
    postMessage(message: import('../protocol/preview.js').PreviewWebviewRequest): void;
};
type PreviewElement<Id extends string> = Id extends 'language' | 'kinematics' | 'arcType' | 'plane'
    ? HTMLSelectElement
    : Id extends 'page' | 'trace-position' | 'feedColor' | 'rapidColor'
      ? HTMLInputElement
      : Id extends 'trace-controls' | 'trace-readout'
        ? HTMLElement
        : Id extends `trace-${string}`
          ? HTMLOutputElement
          : Id extends 'layers'
            ? HTMLDetailsElement
            : Id extends
                    | 'open-native'
                    | 'refresh'
                    | 'source'
                    | 'wireframe'
                    | 'cnc-tool'
                    | 'rapid'
                    | 'next'
                    | 'previous'
                    | 'diagnostics'
                    | `export-${string}`
              ? HTMLButtonElement
              : HTMLElement;
