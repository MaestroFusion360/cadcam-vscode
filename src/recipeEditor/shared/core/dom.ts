/** Keep Latin shortcuts layout-aware and recognize Ctrl/Cmd combinations on non-Latin layouts.
 * @param {KeyboardEvent} event
 */
export function shortcutKey(event: KeyboardEvent) {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || /^[a-z]$/.test(key)) return key;
    const code = /^Key([A-Z])$/.exec(event.code ?? '');
    if (code) return code[1].toLowerCase();
    return key;
}

// Specialized IDs declared in the editor HTML templates and host action markup.
type EditorElements = {
    addLayer: HTMLButtonElement;
    apply: HTMLButtonElement;
    'command-cancel': HTMLButtonElement;
    new: HTMLButtonElement;
    'run-operation': HTMLButtonElement;
    open: HTMLButtonElement;
    save: HTMLButtonElement;
    'save-dxf': HTMLButtonElement;
    'export-step': HTMLButtonElement;
    undo: HTMLButtonElement;
    redo: HTMLButtonElement;
    delete: HTMLButtonElement;
    'import-model': HTMLButtonElement;
    'body-move': HTMLButtonElement;
    'body-rotate': HTMLButtonElement;
    'body-scale': HTMLButtonElement;
    'body-mirror': HTMLButtonElement;
    'native-report': HTMLDetailsElement;
    'apply-drawing': HTMLButtonElement;
    'arc-side': HTMLSelectElement;
    assignLayer: HTMLButtonElement;
    'boolean-apply': HTMLButtonElement;
    'boolean-base': HTMLSelectElement;
    'boolean-cancel': HTMLButtonElement;
    'boolean-operation': HTMLSelectElement;
    'boolean-tool': HTMLSelectElement;
    cancel: HTMLButtonElement;
    canvas: HTMLCanvasElement;
    'center-x': HTMLInputElement;
    'center-y': HTMLInputElement;
    'close-drawing': HTMLButtonElement;
    closePoly: HTMLButtonElement;
    'confirm-cancel': HTMLButtonElement;
    'confirm-ok': HTMLButtonElement;
    'sheet-dialog': HTMLDialogElement;
    coordinate: HTMLInputElement;
    'coordinate-y': HTMLInputElement;
    'macro-mark': HTMLInputElement;
    'macro-markHeight': HTMLInputElement;
    'macro-headStyle': HTMLSelectElement;
    'macro-tipLength': HTMLInputElement;
    'macro-tipWidth': HTMLInputElement;
    'macro-tipScale': HTMLInputElement;
    'macro-shelfSize': HTMLInputElement;
    'macro-shelfSide': HTMLSelectElement;
    'macro-outline': HTMLSelectElement;
    'macro-rx': HTMLInputElement;
    'macro-ry': HTMLInputElement;
    'macro-broken': HTMLInputElement;
    'macro-connectors': HTMLInputElement;
    'macro-caption': HTMLInputElement;
    'macro-reverseView': HTMLInputElement;
    'macro-endStroke': HTMLInputElement;
    'macro-tipOffset': HTMLInputElement;
    'macro-captionX': HTMLInputElement;
    'macro-captionY': HTMLInputElement;
    'macro-threadKind': HTMLSelectElement;
    'macro-diameter': HTMLSelectElement;
    'macro-pitch': HTMLSelectElement;
    'macro-representation': HTMLSelectElement;
    'macro-threadLength': HTMLInputElement;
    'macro-drill': HTMLInputElement;
    'macro-depth': HTMLInputElement;
    'macro-chamfer': HTMLInputElement;
    'macro-showSizes': HTMLInputElement;
    'macro-verticesInput': HTMLInputElement;
    'macro-anchorX': HTMLInputElement;
    'macro-anchorY': HTMLInputElement;
    'macro-elbowX': HTMLInputElement;
    'macro-elbowY': HTMLInputElement;
    'macro-draftAngle': HTMLInputElement;
    'macro-draftWeight': HTMLInputElement;
    'macro-draftColor': HTMLInputElement;
    centerlines: HTMLInputElement;
    infinite: HTMLInputElement;
    'parallel-offset': HTMLInputElement;
    'parallel-both': HTMLInputElement;
    copy: HTMLInputElement;
    'copy-json': HTMLButtonElement;
    count: HTMLInputElement;
    'dimension-arrow-size': HTMLInputElement;
    'dimension-arrow-width': HTMLInputElement;
    'dimension-decimals': HTMLInputElement;
    'dimension-extension-offset': HTMLInputElement;
    'dimension-extension-overshoot': HTMLInputElement;
    'dimension-text-gap': HTMLInputElement;
    'dimension-trim-zeros': HTMLInputElement;
    'drawing-units': HTMLSelectElement;
    grid: HTMLInputElement;
    gridStep: HTMLInputElement;
    ortho: HTMLInputElement;
    polar: HTMLInputElement;
    'polar-step': HTMLInputElement;
    json: HTMLTextAreaElement;
    layerName: HTMLInputElement;
    'leader-head': HTMLSelectElement;
    'leader-length': HTMLInputElement;
    'leader-width': HTMLInputElement;
    'measure-kind': HTMLSelectElement;
    'offset-side': HTMLSelectElement;
    'offset-right-distance': HTMLInputElement;
    'offset-corner': HTMLSelectElement;
    'operation-kind': HTMLSelectElement;
    'rotate-items': HTMLInputElement;
    rows: HTMLInputElement;
    'save-report': HTMLButtonElement;
    solid: HTMLInputElement;
    'spacing-x': HTMLInputElement;
    'spacing-y': HTMLInputElement;
    sweep: HTMLInputElement;
    'tab-button-json': HTMLButtonElement;
    'tab-button-params': HTMLButtonElement;
    'text-font': HTMLSelectElement;
    'dim-show': HTMLInputElement;
    'dim-grade': HTMLInputElement;
    'dimension-projection': HTMLSelectElement;
    'dim-placement': HTMLSelectElement;
    'dim-shelf': HTMLSelectElement;
    'dim-x': HTMLInputElement;
    'dim-y': HTMLInputElement;
    'dim-extensions': HTMLInputElement;
    'dim-lines': HTMLInputElement;
    'dim-nominal': HTMLInputElement;
    'dim-auto': HTMLInputElement;
    'dim-decimals': HTMLInputElement;
    'dim-default': HTMLInputElement;
    'dim-parentheses': HTMLInputElement;
    'tol-deviations': HTMLInputElement;
    'tol-limits': HTMLInputElement;
    'tol-symmetric': HTMLInputElement;
    'dim-symbol': HTMLSelectElement;
    'dim-unit': HTMLSelectElement;
    'dim-element': HTMLSelectElement;
    'dim-it': HTMLSelectElement;
    'dim-fit': HTMLSelectElement;
    'dimension-preview': HTMLCanvasElement;
    'text-alignment': HTMLSelectElement;
    'text-cancel': HTMLButtonElement;
    'text-content': HTMLTextAreaElement;
    'measurement-dialog': HTMLDialogElement;
    measure: HTMLButtonElement;
    'text-dialog': HTMLDialogElement;
    'text-form': HTMLFormElement;
    'dim-before': HTMLInputElement;
    'dim-after': HTMLInputElement;
    'dim-below': HTMLTextAreaElement;
    'dim-value': HTMLInputElement;
    'text-height': HTMLInputElement;
    'text-insert': HTMLButtonElement;
    'three-canvas': HTMLCanvasElement;
    'tolerance-cancel': HTMLButtonElement;
    'hatch-dialog': HTMLDialogElement;
    'tolerance-dialog': HTMLDialogElement;
    'tolerance-form': HTMLFormElement;
    'tolerance-format': HTMLInputElement;
    'tolerance-lower': HTMLInputElement;
    'tolerance-setup': HTMLButtonElement;
    'tolerance-upper': HTMLInputElement;
    'trim-both': HTMLInputElement;
    value: HTMLInputElement;
    value2: HTMLInputElement;
    'zoom-fit': HTMLButtonElement;
    'symbol-dialog': HTMLDialogElement;
    'symbol-form': HTMLFormElement;
    'symbol-title': HTMLElement;
    'symbol-close': HTMLButtonElement;
    'symbol-unit': HTMLElement;
    'symbol-height': HTMLInputElement;
    'symbol-scale': HTMLInputElement;
    'symbol-rotation': HTMLInputElement;
    'symbol-surface-fields': HTMLDivElement;
    'symbol-datum-fields': HTMLDivElement;
    'symbol-gdt-fields': HTMLDivElement;
    'surface-type': HTMLSelectElement;
    'surface-parameter': HTMLInputElement;
    'surface-value': HTMLInputElement;
    'surface-extra': HTMLInputElement;
    'surface-parenthesized': HTMLInputElement;
    'symbol-datum': HTMLInputElement;
    'gdt-type': HTMLSelectElement;
    'gdt-tolerance': HTMLInputElement;
    'gdt-datum-1': HTMLInputElement;
    'gdt-datum-2': HTMLInputElement;
    'gdt-datum-3': HTMLInputElement;
    'gdt-datum-modifier-1': HTMLSelectElement;
    'gdt-datum-modifier-2': HTMLSelectElement;
    'gdt-datum-modifier-3': HTMLSelectElement;
    'gdt-modifier': HTMLSelectElement;
    'gdt-prefix': HTMLSelectElement;
    'symbol-error': HTMLElement;
    'symbol-cancel': HTMLButtonElement;
    'symbol-insert': HTMLButtonElement;
};

/**
 * @template {string} K
 * @param {K} id
 * @returns {K extends keyof EditorElements ? EditorElements[K] : HTMLElement}
 */
export function element<K extends string>(id: K): K extends keyof EditorElements ? EditorElements[K] : HTMLElement {
    // The generated editor markup supplies the elements under these fixed IDs.
    return document.getElementById(id) as K extends keyof EditorElements ? EditorElements[K] : HTMLElement;
}

/**
 * @param {string} id
 */
export function inputField(id: string) {
    const input = element(id);
    if (input && 'value' in input && (typeof input.value === 'string' || typeof input.value === 'number')) {
        return input;
    }
    throw new Error(`Missing form field: ${id}`);
}

/** @param {string} id */
export function numberField(id: string) {
    const value = String(inputField(id).value).trim();
    return value ? Number(value) : NaN;
}

/** @param {string} text */
export function setStatus(text: string, kind = '') {
    const target = element('status');
    target.textContent = text;
    target.classList.toggle('error', kind === 'error');
    target.classList.toggle('ok', kind === 'ok');
}

/** @param {(key: string) => string} translate */
export function localizeElements(translate: (key: string) => string) {
    for (const node of document.querySelectorAll('[data-i18n]') as NodeListOf<HTMLElement>) {
        const key = node.dataset.i18n;
        if (key) node.textContent = translate(key);
    }
    for (const node of document.querySelectorAll('[data-i18n-title]') as NodeListOf<HTMLElement>) {
        const key = node.dataset.i18nTitle;
        if (key) node.title = translate(key);
    }
    for (const node of document.querySelectorAll('[data-i18n-aria]') as NodeListOf<HTMLElement>) {
        const key = node.dataset.i18nAria;
        if (key) node.setAttribute('aria-label', translate(key));
    }
    for (const node of document.querySelectorAll('[data-i18n-placeholder]') as NodeListOf<
        HTMLInputElement | HTMLTextAreaElement
    >) {
        const key = node.dataset.i18nPlaceholder;
        if (key) node.placeholder = translate(key);
    }
}
