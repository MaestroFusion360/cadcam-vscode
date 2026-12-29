// @ts-check
/** Keep Latin shortcuts layout-aware and recognize Ctrl/Cmd combinations on non-Latin layouts.
 * @param {KeyboardEvent} event
 */
export function shortcutKey(event) {
    const key = event.key.toLowerCase();
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing || /^[a-z]$/.test(key)) return key;
    const code = /^Key([A-Z])$/.exec(event.code ?? '');
    if (code) return code[1].toLowerCase();
    return key;
}

// Specialized IDs declared in the editor HTML templates and host action markup.
/**
 * @typedef {object} EditorElements
 * @property {HTMLButtonElement} addLayer
 * @property {HTMLButtonElement} apply
 * @property {HTMLButtonElement} command-cancel
 * @property {HTMLButtonElement} new
 * @property {HTMLButtonElement} run-operation
 * @property {HTMLButtonElement} open
 * @property {HTMLButtonElement} save
 * @property {HTMLButtonElement} save-dxf
 * @property {HTMLButtonElement} undo
 * @property {HTMLButtonElement} redo
 * @property {HTMLButtonElement} delete
 * @property {HTMLButtonElement} import-model
 * @property {HTMLButtonElement} body-move
 * @property {HTMLButtonElement} body-rotate
 * @property {HTMLButtonElement} body-scale
 * @property {HTMLButtonElement} body-mirror
 * @property {HTMLDetailsElement} native-report
 * @property {HTMLButtonElement} apply-drawing
 * @property {HTMLSelectElement} arc-side
 * @property {HTMLButtonElement} assignLayer
 * @property {HTMLButtonElement} boolean-apply
 * @property {HTMLSelectElement} boolean-base
 * @property {HTMLButtonElement} boolean-cancel
 * @property {HTMLSelectElement} boolean-operation
 * @property {HTMLSelectElement} boolean-tool
 * @property {HTMLButtonElement} cancel
 * @property {HTMLCanvasElement} canvas
 * @property {HTMLInputElement} center-x
 * @property {HTMLInputElement} center-y
 * @property {HTMLButtonElement} close-drawing
 * @property {HTMLButtonElement} closePoly
 * @property {HTMLButtonElement} confirm-cancel
 * @property {HTMLButtonElement} confirm-ok
 * @property {HTMLDialogElement} sheet-dialog
 * @property {HTMLInputElement} coordinate
 * @property {HTMLInputElement} coordinate-y
 * @property {HTMLInputElement} macro-mark
 * @property {HTMLInputElement} macro-markHeight
 * @property {HTMLSelectElement} macro-headStyle
 * @property {HTMLInputElement} macro-tipLength
 * @property {HTMLInputElement} macro-tipWidth
 * @property {HTMLInputElement} macro-tipScale
 * @property {HTMLInputElement} macro-shelfSize
 * @property {HTMLSelectElement} macro-shelfSide
 * @property {HTMLSelectElement} macro-outline
 * @property {HTMLInputElement} macro-rx
 * @property {HTMLInputElement} macro-ry
 * @property {HTMLInputElement} macro-broken
 * @property {HTMLInputElement} macro-connectors
 * @property {HTMLInputElement} macro-caption
 * @property {HTMLInputElement} macro-reverseView
 * @property {HTMLInputElement} macro-endStroke
 * @property {HTMLInputElement} macro-tipOffset
 * @property {HTMLInputElement} macro-captionX
 * @property {HTMLInputElement} macro-captionY
 * @property {HTMLSelectElement} macro-threadKind
 * @property {HTMLSelectElement} macro-diameter
 * @property {HTMLSelectElement} macro-pitch
 * @property {HTMLSelectElement} macro-representation
 * @property {HTMLInputElement} macro-threadLength
 * @property {HTMLInputElement} macro-drill
 * @property {HTMLInputElement} macro-depth
 * @property {HTMLInputElement} macro-chamfer
 * @property {HTMLInputElement} macro-showSizes
 * @property {HTMLInputElement} macro-verticesInput
 * @property {HTMLInputElement} macro-anchorX
 * @property {HTMLInputElement} macro-anchorY
 * @property {HTMLInputElement} macro-elbowX
 * @property {HTMLInputElement} macro-elbowY
 * @property {HTMLInputElement} macro-draftAngle
 * @property {HTMLInputElement} macro-draftWeight
 * @property {HTMLInputElement} macro-draftColor
 * @property {HTMLInputElement} centerlines
 * @property {HTMLInputElement} infinite
 * @property {HTMLInputElement} parallel-offset
 * @property {HTMLInputElement} parallel-both
 * @property {HTMLInputElement} copy
 * @property {HTMLButtonElement} copy-json
 * @property {HTMLInputElement} count
 * @property {HTMLInputElement} dimension-arrow-size
 * @property {HTMLInputElement} dimension-arrow-width
 * @property {HTMLInputElement} dimension-decimals
 * @property {HTMLInputElement} dimension-extension-offset
 * @property {HTMLInputElement} dimension-extension-overshoot
 * @property {HTMLInputElement} dimension-text-gap
 * @property {HTMLInputElement} dimension-trim-zeros
 * @property {HTMLSelectElement} drawing-units
 * @property {HTMLInputElement} grid
 * @property {HTMLInputElement} gridStep
 * @property {HTMLInputElement} ortho
 * @property {HTMLInputElement} polar
 * @property {HTMLInputElement} polar-step
 * @property {HTMLTextAreaElement} json
 * @property {HTMLInputElement} layerName
 * @property {HTMLSelectElement} leader-head
 * @property {HTMLInputElement} leader-length
 * @property {HTMLInputElement} leader-width
 * @property {HTMLSelectElement} measure-kind
 * @property {HTMLSelectElement} offset-side
 * @property {HTMLInputElement} offset-right-distance
 * @property {HTMLSelectElement} offset-corner
 * @property {HTMLSelectElement} operation-kind
 * @property {HTMLInputElement} rotate-items
 * @property {HTMLInputElement} rows
 * @property {HTMLButtonElement} save-report
 * @property {HTMLInputElement} solid
 * @property {HTMLInputElement} spacing-x
 * @property {HTMLInputElement} spacing-y
 * @property {HTMLInputElement} sweep
 * @property {HTMLButtonElement} tab-button-json
 * @property {HTMLButtonElement} tab-button-params
 * @property {HTMLSelectElement} text-font
 * @property {HTMLInputElement} dim-show
 * @property {HTMLInputElement} dim-grade
 * @property {HTMLSelectElement} dimension-projection
 * @property {HTMLSelectElement} dim-placement
 * @property {HTMLSelectElement} dim-shelf
 * @property {HTMLInputElement} dim-x
 * @property {HTMLInputElement} dim-y
 * @property {HTMLInputElement} dim-extensions
 * @property {HTMLInputElement} dim-lines
 * @property {HTMLInputElement} dim-nominal
 * @property {HTMLInputElement} dim-auto
 * @property {HTMLInputElement} dim-decimals
 * @property {HTMLInputElement} dim-default
 * @property {HTMLInputElement} dim-parentheses
 * @property {HTMLInputElement} tol-deviations
 * @property {HTMLInputElement} tol-limits
 * @property {HTMLInputElement} tol-symmetric
 * @property {HTMLSelectElement} dim-symbol
 * @property {HTMLSelectElement} dim-unit
 * @property {HTMLSelectElement} dim-element
 * @property {HTMLSelectElement} dim-it
 * @property {HTMLSelectElement} dim-fit
 * @property {HTMLCanvasElement} dimension-preview
 * @property {HTMLSelectElement} text-alignment
 * @property {HTMLButtonElement} text-cancel
 * @property {HTMLTextAreaElement} text-content
 * @property {HTMLDialogElement} measurement-dialog
 * @property {HTMLButtonElement} measure
 * @property {HTMLDialogElement} text-dialog
 * @property {HTMLFormElement} text-form
 * @property {HTMLInputElement} dim-before
 * @property {HTMLInputElement} dim-after
 * @property {HTMLTextAreaElement} dim-below
 * @property {HTMLInputElement} dim-value
 * @property {HTMLInputElement} text-height
 * @property {HTMLButtonElement} text-insert
 * @property {HTMLCanvasElement} three-canvas
 * @property {HTMLButtonElement} tolerance-cancel
 * @property {HTMLDialogElement} hatch-dialog
 * @property {HTMLDialogElement} tolerance-dialog
 * @property {HTMLFormElement} tolerance-form
 * @property {HTMLInputElement} tolerance-format
 * @property {HTMLInputElement} tolerance-lower
 * @property {HTMLButtonElement} tolerance-setup
 * @property {HTMLInputElement} tolerance-upper
 * @property {HTMLInputElement} trim-both
 * @property {HTMLInputElement} value
 * @property {HTMLInputElement} value2
 * @property {HTMLButtonElement} zoom-fit
 * @property {HTMLDialogElement} symbol-dialog
 * @property {HTMLFormElement} symbol-form
 * @property {HTMLElement} symbol-title
 * @property {HTMLButtonElement} symbol-close
 * @property {HTMLElement} symbol-unit
 * @property {HTMLInputElement} symbol-height
 * @property {HTMLInputElement} symbol-scale
 * @property {HTMLInputElement} symbol-rotation
 * @property {HTMLDivElement} symbol-surface-fields
 * @property {HTMLDivElement} symbol-datum-fields
 * @property {HTMLDivElement} symbol-gdt-fields
 * @property {HTMLSelectElement} surface-type
 * @property {HTMLInputElement} surface-parameter
 * @property {HTMLInputElement} surface-value
 * @property {HTMLInputElement} surface-extra
 * @property {HTMLInputElement} surface-parenthesized
 * @property {HTMLInputElement} symbol-datum
 * @property {HTMLSelectElement} gdt-type
 * @property {HTMLInputElement} gdt-tolerance
 * @property {HTMLInputElement} gdt-datum-1
 * @property {HTMLInputElement} gdt-datum-2
 * @property {HTMLInputElement} gdt-datum-3
 * @property {HTMLSelectElement} gdt-datum-modifier-1
 * @property {HTMLSelectElement} gdt-datum-modifier-2
 * @property {HTMLSelectElement} gdt-datum-modifier-3
 * @property {HTMLSelectElement} gdt-modifier
 * @property {HTMLSelectElement} gdt-prefix
 * @property {HTMLElement} symbol-error
 * @property {HTMLButtonElement} symbol-cancel
 * @property {HTMLButtonElement} symbol-insert
 */

/**
 * @template {string} K
 * @param {K} id
 * @returns {K extends keyof EditorElements ? EditorElements[K] : HTMLElement}
 */
export function element(id) {
    // The generated editor markup supplies the elements under these fixed IDs.
    return /** @type {K extends keyof EditorElements ? EditorElements[K] : HTMLElement} */ (
        document.getElementById(id)
    );
}

/**
 * @param {string} id
 */
export function inputField(id) {
    const input = element(id);
    if (input && 'value' in input && (typeof input.value === 'string' || typeof input.value === 'number')) {
        return input;
    }
    throw new Error(`Missing form field: ${id}`);
}

/** @param {string} id */
export function numberField(id) {
    const value = String(inputField(id).value).trim();
    return value ? Number(value) : NaN;
}

/** @param {string} text */
export function setStatus(text, kind = '') {
    const target = element('status');
    target.textContent = text;
    target.classList.toggle('error', kind === 'error');
    target.classList.toggle('ok', kind === 'ok');
}

/** @param {(key: string) => string} translate */
export function localizeElements(translate) {
    for (const node of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-i18n]'))) {
        const key = node.dataset.i18n;
        if (key) node.textContent = translate(key);
    }
    for (const node of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-i18n-title]'))) {
        const key = node.dataset.i18nTitle;
        if (key) node.title = translate(key);
    }
    for (const node of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-i18n-aria]'))) {
        const key = node.dataset.i18nAria;
        if (key) node.setAttribute('aria-label', translate(key));
    }
    for (const node of /** @type {NodeListOf<HTMLInputElement | HTMLTextAreaElement>} */ (
        document.querySelectorAll('[data-i18n-placeholder]')
    )) {
        const key = node.dataset.i18nPlaceholder;
        if (key) node.placeholder = translate(key);
    }
}
