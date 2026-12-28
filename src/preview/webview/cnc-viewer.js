import { runPreviewTask } from './worker-task.js';
import { projectForms, toolLabel } from './cam-project.js';
import { selectedCamTrace } from './cam-selection.js';
import { CamHistory } from './cam-history.js';

let nextCamRequest = 0;
/** @type {WeakMap<HTMLElement, {checked:Set<string>, expanded:Set<string>, width?:number}>} */
const operationUi = new WeakMap();

/**
 * @typedef {object} CameraStateValue
 * @property {number[]} position
 * @property {number[]} target
 * @property {number} zoom
 * @property {number} halfWidth
 * @property {number} halfHeight
 */

/**
 * @typedef {object} CameraState
 * @property {CameraStateValue} [initial]
 * @property {(value: CameraStateValue) => void} save
 */

/**
 * @typedef {object} DrawingCameraValue
 * @property {number} x
 * @property {number} y
 * @property {number} zoom
 */

/**
 * @typedef {object} DrawingCameraState
 * @property {DrawingCameraValue} [initial]
 * @property {(value: DrawingCameraValue) => void} save
 */

/**
 * @typedef {object} CncTrace
 * @property {ArrayBuffer} rapid
 * @property {ArrayBuffer} cutting
 * @property {ArrayBuffer} progress
 * @property {boolean} complete
 * @property {string[]} diagnostics
 * @property {ReturnType<typeof import('./cnc-toolpath.js').cncToolpath>['operations']} operations
 */

/**
 * @typedef {object} CncWorkerResult
 * @property {CncTrace} [trace]
 * @property {Uint8Array<ArrayBuffer>} [drawing]
 * @property {string} [traceError]
 * @property {CncTrace['operations']} [operations]
 * @property {import('../../../types/protocol/preview.js').CamSetup} [setup]
 * @property {import('../../../types/protocol/preview.js').CamTool[]} [tools]
 */

/**
 * @param {unknown} value
 * @returns {value is CncTrace}
 */
function isCncTrace(value) {
    if (typeof value !== 'object' || value === null) return false;
    return (
        'rapid' in value &&
        value.rapid instanceof ArrayBuffer &&
        'cutting' in value &&
        value.cutting instanceof ArrayBuffer &&
        'progress' in value &&
        value.progress instanceof ArrayBuffer &&
        'complete' in value &&
        typeof value.complete === 'boolean' &&
        'diagnostics' in value &&
        Array.isArray(value.diagnostics) &&
        value.diagnostics.every((item) => typeof item === 'string')
    );
}

/**
 * @param {unknown} value
 * @returns {value is CncWorkerResult}
 */
function isCncWorkerResult(value) {
    if (typeof value !== 'object' || value === null) return false;
    if ('trace' in value && value.trace !== undefined && !isCncTrace(value.trace)) return false;
    if ('drawing' in value && value.drawing !== undefined && !(value.drawing instanceof Uint8Array)) return false;
    if ('traceError' in value && value.traceError !== undefined && typeof value.traceError !== 'string') return false;
    return true;
}

/** @typedef {'tool' | 'cutting' | 'depths' | 'strategy' | 'other'} CamParameterGroupId */
/** @typedef {{ group: CamParameterGroupId; labelKey: string; fallback: string; order: number }} CamParameterMetadata */

/** @type {Record<string, string>} */
const camLabels = (() => {
    try {
        const value = JSON.parse(document.body.dataset.camLabels ?? '{}');
        return value && typeof value === 'object' ? /** @type {Record<string, string>} */ (value) : {};
    } catch {
        return {};
    }
})();

/**
 * @param {string} key
 * @param {string} fallback
 * @returns {string}
 */
function camLabel(key, fallback) {
    return camLabels[key] ?? fallback;
}

/**
 * @param {string} key
 * @returns {string}
 */
function camParameterName(key) {
    const name = key.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    return name.charAt(0).toUpperCase() + name.slice(1);
}

/** @type {ReadonlyArray<{ id: CamParameterGroupId; labelKey: string; fallback: string }>} */
const camParameterGroupOrder = [
    { id: 'tool', labelKey: 'group.tool', fallback: 'Tool' },
    { id: 'cutting', labelKey: 'group.cutting', fallback: 'Cutting data' },
    { id: 'depths', labelKey: 'group.depths', fallback: 'Depths' },
    { id: 'strategy', labelKey: 'group.strategy', fallback: 'Strategy' },
    { id: 'other', labelKey: 'group.other', fallback: 'Parameters' },
];

/** @type {Record<string, CamParameterMetadata>} */
const camParameterMetadata = {
    tool: { group: 'tool', labelKey: 'param.tool', fallback: 'Tool', order: 5 },
    diameter: { group: 'tool', labelKey: 'param.diameter', fallback: 'Diameter (mm)', order: 10 },
    bore_diameter: { group: 'tool', labelKey: 'param.boreDiameter', fallback: 'Finished diameter (mm)', order: 20 },
    major_diameter: { group: 'tool', labelKey: 'param.majorDiameter', fallback: 'Major diameter (mm)', order: 30 },
    minor_diameter: { group: 'tool', labelKey: 'param.minorDiameter', fallback: 'Minor diameter (mm)', order: 40 },
    pitch: { group: 'tool', labelKey: 'param.pitch', fallback: 'Pitch (mm)', order: 50 },
    thread_pitch: { group: 'tool', labelKey: 'param.threadPitch', fallback: 'Thread pitch (mm)', order: 60 },
    speed: { group: 'cutting', labelKey: 'param.spindleSpeed', fallback: 'Spindle speed (rpm)', order: 10 },
    feed: { group: 'cutting', labelKey: 'param.cuttingFeed', fallback: 'Cutting feed (mm/min)', order: 20 },
    plunge: { group: 'cutting', labelKey: 'param.plungeFeed', fallback: 'Plunge feed (mm/min)', order: 30 },
    coolant: { group: 'cutting', labelKey: 'param.coolant', fallback: 'Use coolant?', order: 40 },
    max_rpm: { group: 'cutting', labelKey: 'param.maxRpm', fallback: 'Maximum spindle speed (rpm)', order: 50 },
    dwell_ms: { group: 'cutting', labelKey: 'param.dwell', fallback: 'Dwell (ms)', order: 60 },
    top: { group: 'depths', labelKey: 'param.top', fallback: 'Top Z (mm)', order: 10 },
    bottom: { group: 'depths', labelKey: 'param.bottom', fallback: 'Bottom Z (mm)', order: 20 },
    safe: { group: 'depths', labelKey: 'param.safe', fallback: 'Safe Z (mm)', order: 30 },
    retract: { group: 'depths', labelKey: 'param.retract', fallback: 'R plane (mm)', order: 40 },
    clearance: { group: 'depths', labelKey: 'param.clearance', fallback: 'Approach clearance (mm)', order: 50 },
    stepdown: { group: 'depths', labelKey: 'param.stepdown', fallback: 'Maximum depth per pass (mm)', order: 60 },
    peck_depth: { group: 'depths', labelKey: 'param.peckDepth', fallback: 'Peck depth (mm)', order: 70 },
    drill_depth: { group: 'depths', labelKey: 'param.drillDepth', fallback: 'Axial depth (mm)', order: 75 },
    helix_step: { group: 'depths', labelKey: 'param.helixStep', fallback: 'Helical step (mm)', order: 80 },
    face_z: { group: 'depths', labelKey: 'param.faceZ', fallback: 'Facing target Z (mm)', order: 82 },
    thread_start_z: { group: 'depths', labelKey: 'param.threadStartZ', fallback: 'Thread start Z (mm)', order: 84 },
    thread_end_z: { group: 'depths', labelKey: 'param.threadEndZ', fallback: 'Thread end Z (mm)', order: 86 },
    thread_depth: { group: 'depths', labelKey: 'param.threadDepth', fallback: 'Total thread depth (mm)', order: 88 },
    thread_first_depth: {
        group: 'depths',
        labelKey: 'param.threadFirstDepth',
        fallback: 'First thread pass depth (mm)',
        order: 90,
    },
    thread_min_depth: {
        group: 'depths',
        labelKey: 'param.threadMinDepth',
        fallback: 'Min. thread pass depth (mm)',
        order: 92,
    },
    radial_step: { group: 'strategy', labelKey: 'param.radialStep', fallback: 'Radial step (mm)', order: 85 },
    stepover: { group: 'strategy', labelKey: 'param.stepover', fallback: 'Stepover (mm)', order: 10 },
    stock_xy: { group: 'strategy', labelKey: 'param.stockXY', fallback: 'XY stock allowance (mm)', order: 20 },
    overrun: { group: 'strategy', labelKey: 'param.overrun', fallback: 'Overrun (mm)', order: 30 },
    stock_z: { group: 'strategy', labelKey: 'param.stockZ', fallback: 'Axial stock allowance (mm)', order: 40 },
    optimal_load: { group: 'strategy', labelKey: 'param.optimalLoad', fallback: 'Adaptive load (mm)', order: 50 },
    tolerance: { group: 'strategy', labelKey: 'param.tolerance', fallback: 'Tolerance (mm)', order: 60 },
    minimum_cutting_radius: {
        group: 'strategy',
        labelKey: 'param.minCuttingRadius',
        fallback: 'Minimum cutting radius (mm, 0 to disable)',
        order: 70,
    },
    lead_enabled: { group: 'strategy', labelKey: 'param.leadEnabled', fallback: 'Lead-in and lead-out', order: 80 },
    keep_tool_down: {
        group: 'strategy',
        labelKey: 'param.keepToolDown',
        fallback: 'Keep the tool down between passes?',
        order: 90,
    },
    passes: { group: 'strategy', labelKey: 'param.passes', fallback: 'Radial passes', order: 100 },
    lead_radius: { group: 'strategy', labelKey: 'param.leadRadius', fallback: 'Thread lead radius (mm)', order: 110 },
    lead_to_center: {
        group: 'strategy',
        labelKey: 'param.leadToCenter',
        fallback: 'Lead to the bore centre?',
        order: 120,
    },
    internal: { group: 'strategy', labelKey: 'param.internal', fallback: 'Internal thread', order: 130 },
    thread_finish_passes: {
        group: 'strategy',
        labelKey: 'param.threadFinishPasses',
        fallback: 'Thread finish passes (1–99)',
        order: 140,
    },
    finish_rough: {
        group: 'strategy',
        labelKey: 'param.finishRough',
        fallback: 'Include final roughing pass?',
        order: 150,
    },
    finish_bore: {
        group: 'strategy',
        labelKey: 'param.finishBore',
        fallback: 'Include a finishing bore pass?',
        order: 160,
    },
    reverse_finish: {
        group: 'strategy',
        labelKey: 'param.reverseFinish',
        fallback: 'Finish from the rear towards the front?',
        order: 170,
    },
    allowance: { group: 'strategy', labelKey: 'param.allowance', fallback: 'Radial stock allowance (mm)', order: 180 },
    axial_allowance: {
        group: 'strategy',
        labelKey: 'param.axialAllowance',
        fallback: 'Axial stock allowance (mm)',
        order: 190,
    },
};

/**
 * @param {string} key
 * @param {string} kind
 * @param {Record<string, unknown>} properties
 * @returns {{ group: CamParameterGroupId; label: string; order: number }}
 */
function camParameterInfo(key, kind, properties) {
    if (key === 'speed') {
        if (kind.startsWith('turn_') && properties.spindle_mode === 'G96')
            return {
                group: 'cutting',
                label: camLabel('param.surfaceSpeed', 'Surface speed (m/min)'),
                order: 10,
            };
        return {
            group: 'cutting',
            label: camLabel('param.spindleSpeed', 'Spindle speed (rpm)'),
            order: 10,
        };
    }
    if (key === 'feed') {
        if (kind === 'turn_thread')
            return {
                group: 'cutting',
                label: camLabel('param.threadPitch', 'Thread pitch (mm)'),
                order: 20,
            };
        if (kind.startsWith('turn_'))
            return properties.feed_mode === 'G99'
                ? { group: 'cutting', label: camLabel('param.feedRev', 'Feed (mm/rev)'), order: 20 }
                : { group: 'cutting', label: camLabel('param.feedMin', 'Feed (mm/min)'), order: 20 };
        return {
            group: 'cutting',
            label: camLabel('param.cuttingFeed', 'Cutting feed (mm/min)'),
            order: 20,
        };
    }
    if (key === 'diameter') {
        return kind === 'cutting'
            ? { group: 'tool', label: camLabel('param.kerfWidth', 'Kerf width (mm)'), order: 10 }
            : { group: 'tool', label: camLabel('param.diameter', 'Diameter (mm)'), order: 10 };
    }
    if (key === 'radial_step') {
        if (kind === 'turn_face')
            return {
                group: 'depths',
                label: camLabel('param.axialPassDepth', 'Axial pass depth (mm)'),
                order: 70,
            };
        if (kind.startsWith('turn_'))
            return {
                group: 'depths',
                label: camLabel('param.radialPassDepth', 'Radial pass depth (mm)'),
                order: 70,
            };
        return {
            group: 'strategy',
            label: camLabel('param.radialStep', 'Radial step (mm)'),
            order: 85,
        };
    }
    const metadata = camParameterMetadata[key];
    if (metadata)
        return {
            group: metadata.group,
            label: camLabel(metadata.labelKey, metadata.fallback),
            order: metadata.order,
        };
    return { group: 'other', label: camParameterName(key), order: Number.MAX_SAFE_INTEGER };
}

/**
 * Enum values already known from the recipe contracts used by this extension.
 * Unknown values are still shown in the select, so native data is never lost.
 * @param {string} key
 * @param {string} kind
 * @returns {string[] | undefined}
 */
function camParameterChoices(key, kind) {
    switch (key) {
        case 'direction':
            if (kind === 'face') return ['zigzag', 'oneway'];
            if (['contour', 'pocket', 'adaptive', 'engrave', 'cutting'].includes(kind)) return ['keep', 'cw', 'ccw'];
            return undefined;
        case 'side':
            if (kind === 'contour') return ['inside', 'outside', 'center', 'left', 'right'];
            if (kind === 'pocket') return ['inside', 'left', 'right'];
            if (kind === 'adaptive') return ['inside', 'outside'];
            return undefined;
        case 'pocket_order':
            return kind === 'pocket' ? ['contour', 'depth'] : undefined;
        case 'cycle':
            return kind === 'drilling' ? ['G81', 'G82', 'G83', 'G84', 'G1/G0'] : undefined;
        case 'bore_mode':
            return kind === 'bore' ? ['internal', 'external'] : undefined;
        case 'milling_direction':
            return kind === 'bore' ? ['climb', 'conventional'] : undefined;
        case 'handedness':
            return kind === 'threadmill' ? ['right', 'left'] : undefined;
        case 'spindle_mode':
            return kind.startsWith('turn_') ? ['G97', 'G96'] : undefined;
        case 'feed_mode':
            return kind.startsWith('turn_') ? ['G99', 'G98'] : undefined;
        case 'rough_direction':
            return kind === 'turn_rough' ? ['z', 'x'] : undefined;
        case 'spindle_direction':
            return kind.startsWith('turn_') ? ['cw', 'ccw'] : undefined;
        default:
            return undefined;
    }
}

/** @param {HTMLElement} viewport @param {CncWorkerResult} project @param {{show:(bytes:ArrayBuffer)=>Promise<void>, paths:()=>Promise<void>, stock:()=>Promise<void>, reset:()=>void}} modes @param {(ids:string[])=>void} [select] @param {(action:import('../../../types/protocol/preview.js').PreviewWebviewRequest)=>void} [send] @param {import('../../../types/protocol/preview.js').CamState} [state] */
export function operationPanel(viewport, project, modes, select, send, state) {
    const source = project.trace?.operations ?? project.operations ?? [];
    const savedOrder = source.map((row) => row.id);
    const position = new Map((state?.order ?? []).map((id, index) => [id, index]));
    const rows = [...source].sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
    /** @type {Map<string, HTMLElement>} */
    const elements = new Map();
    /** @type {Map<string, HTMLInputElement>} */
    const operationChecks = new Map();
    const ui = operationUi.get(viewport) ?? { checked: new Set(), expanded: new Set() };
    operationUi.set(viewport, ui);
    const knownIds = new Set(rows.map((row) => row.id));
    for (const identities of [ui.checked, ui.expanded])
        for (const id of identities) if (!knownIds.has(id)) identities.delete(id);
    const checked = ui.checked;
    const selectedRows = () => rows.filter((row) => checked.has(row.id));
    const panel = document.createElement('aside');
    panel.className = 'cam-operation-panel';
    panel.setAttribute('aria-label', 'CAM');
    const header = document.createElement('header');
    header.className = 'cam-panel-header';
    const title = document.createElement('div');
    title.className = 'cam-panel-title';
    const icon = document.createElement('span');
    icon.className = 'codicon codicon-tools';
    icon.setAttribute('aria-hidden', 'true');
    const titleText = document.createElement('strong');
    titleText.textContent = 'CAM';
    title.append(icon, titleText);
    header.append(title);
    /** @type {CncTrace['operations'][number] | undefined} */
    let activeRow;
    /** @type {Map<string, import('../../../types/protocol/preview.js').CamFields>} */
    const pendingEdits = new Map((state?.operations ?? []).map(({ id, parameters }) => [id, { ...parameters }]));
    let baseUnsaved = state?.unsaved === true;
    // Unsaved also covers a project recalculated by the host but not yet written.
    let unsaved = baseUnsaved;
    let busy = false;
    let pendingRequest = 0;
    let savingRequest = 0;
    let cancelling = false;
    let toolsRequest = 0;
    let toolsLoaded = project.tools !== undefined;
    let hasStock = false;
    let stockVisible = false;
    /** @type {CamHistory | undefined} */
    let history;
    const draft = () => {
        const order = rows.map((row) => row.id);
        return {
            operations: [...pendingEdits].map(([id, parameters]) => ({ id, parameters })),
            ...(order.some((id, index) => id !== savedOrder[index]) ? { order } : {}),
            ...resources.draft(),
        };
    };
    /**
     * Restore one snapshot of the draft and refresh every visible form.
     * @param {'undo'|'redo'} direction
     */
    function travel(direction) {
        if (!history) return;
        const restored = direction === 'undo' ? history.undo() : history.redo();
        if (!restored) return;
        pendingEdits.clear();
        for (const edit of restored.operations) pendingEdits.set(edit.id, edit.parameters);
        const order = restored.order ?? savedOrder;
        const byId = new Map(rows.map((row) => [row.id, row]));
        /** @type {typeof rows} */
        const ordered = [];
        for (const id of order) {
            const row = byId.get(id);
            if (row) ordered.push(row);
        }
        for (const row of rows) if (!order.includes(row.id)) ordered.push(row);
        rows.splice(0, rows.length, ...ordered);
        resources.restore(restored);
        hasStock = false;
        stockVisible = false;
        modes.reset();
        status.textContent = '';
        unsaved = history.index > 0 || baseUnsaved;
        renderOperations();
        updateHeaderActions();
        send?.({ type: 'camDraft', draft: draft() });
    }
    const undoDraft = () => travel('undo');
    const redoDraft = () => travel('redo');
    const changed = () => {
        unsaved = true;
        hasStock = false;
        stockVisible = false;
        modes.reset();
        status.textContent = '';
        history?.record(draft());
        send?.({ type: 'camDraft', draft: draft() });
        updateHeaderActions();
    };
    /**
     * @param {string} id
     * @param {string} key
     * @param {import('../../../types/protocol/preview.js').CamValue} value
     */
    const rememberEdit = (id, key, value) => {
        const edits = pendingEdits.get(id) ?? {};
        edits[key] = value;
        pendingEdits.set(id, edits);
        changed();
    };
    /** @param {'regenerate'|'save'|'discard'} action @param {string[]} ids */
    const perform = (action, ids) => {
        busy = true;
        updateHeaderActions();
        send?.({ type: 'camAction', action, ids, draft: draft() });
    };
    /** @type {HTMLButtonElement | undefined} */
    let regenerateButton;
    /** @type {HTMLButtonElement | undefined} */
    let moveUpButton;
    /** @type {HTMLButtonElement | undefined} */
    let moveDownButton;
    /** @type {HTMLButtonElement | undefined} */
    let saveButton;
    /** @type {HTMLButtonElement | undefined} */
    let discardButton;
    /** @type {HTMLButtonElement | undefined} */
    let undoButton;
    /** @type {HTMLButtonElement | undefined} */
    let redoButton;
    /** @type {HTMLButtonElement | undefined} */
    let cancelButton;
    const updateHeaderActions = () => {
        const invalid = !resources.valid();
        const selected = selectedRows();
        const index = activeRow ? rows.indexOf(activeRow) : -1;
        if (regenerateButton) regenerateButton.disabled = busy || invalid || !selected.length;
        if (moveUpButton) moveUpButton.disabled = busy || index <= 0;
        if (moveDownButton) moveDownButton.disabled = busy || index < 0 || index >= rows.length - 1;
        if (saveButton) saveButton.disabled = busy || invalid || !unsaved;
        if (discardButton) discardButton.disabled = busy || !unsaved;
        if (undoButton) undoButton.disabled = busy || !history?.canUndo;
        if (redoButton) redoButton.disabled = busy || !history?.canRedo;
        title.classList.toggle('cam-panel-unsaved', unsaved);
        title.title = unsaved ? (document.body.dataset.camUnsaved ?? 'Unsaved CAM changes') : '';
        panel.setAttribute('aria-busy', String(busy));
        excelButton.disabled = busy || invalid;
        const sheets = new Set(selected.map((row) => row.sheet));
        stockButton.disabled = busy || invalid || resources.machine() !== 'milling' || sheets.size > 1;
        selectionControls.hidden = !selected.length;
        if (cancelButton) {
            cancelButton.hidden = pendingRequest === 0;
            cancelButton.disabled = cancelling;
        }
        pathsButton.disabled = busy;
        stockViewButton.disabled = busy || !hasStock;
        pathsButton.setAttribute('aria-pressed', String(!stockVisible));
        stockViewButton.setAttribute('aria-pressed', String(stockVisible));
        clearSelectionButton.disabled = busy || !selected.length;
        selectionCount.textContent = camLabel('project.Checked operations: {0}', 'Checked operations: {0}').replace(
            '{0}',
            String(selected.length),
        );
        const scopeText =
            sheets.size > 1
                ? camLabel(
                      'project.Check operations on one sheet for stock removal.',
                      'Check operations on one sheet for stock removal.',
                  )
                : selected.length
                  ? camLabel(
                        'project.Stock: through {0}, including earlier operations.',
                        'Stock: through {0}, including earlier operations.',
                    ).replace('{0}', selected.at(-1)?.name ?? '')
                  : camLabel(
                        'project.Stock: all operations on the active sheet.',
                        'Stock: all operations on the active sheet.',
                    );
        stockScope.textContent = scopeText;
        stockScope.hidden = sheets.size <= 1 && !selected.length;
        stockButton.title = scopeText;
        for (const [id, checkbox] of operationChecks) {
            checkbox.checked = checked.has(id);
            elements.get(id)?.classList.toggle('cam-operation-selected', checkbox.checked);
        }
        for (const control of panel.querySelectorAll(
            '.cam-project-forms input,.cam-project-forms select,.cam-project-forms button,.cam-operation-list input,.cam-operation-list select',
        ))
            /** @type {HTMLInputElement} */ (control).disabled = busy;
        for (const picker of toolPickers) fillTools(picker, picker.dataset.turning === 'true');
        if (!stockVisible || !hasStock || busy) hideStockMenu();
    };
    /** @param {number} offset */
    const move = (offset) => {
        if (!activeRow) return;
        const index = rows.indexOf(activeRow);
        const other = rows[index + offset];
        if (index < 0 || !other) return;
        rows[index + offset] = activeRow;
        rows[index] = other;
        for (const row of rows) list.append(/** @type {HTMLElement} */ (elements.get(row.id)));
        changed();
    };
    /**
     * @param {HTMLElement} parent
     * @param {string} label
     * @param {string} iconName
     * @param {()=>void} action
     * @param {boolean} [primary]
     * @returns {HTMLButtonElement}
     */
    const iconButton = (parent, label, iconName, action, primary = false) => {
        const element = document.createElement('button');
        element.type = 'button';
        if (primary) element.className = 'cam-button-primary';
        element.title = label;
        element.setAttribute('aria-label', label);
        const glyph = document.createElement('span');
        glyph.className = `codicon codicon-${iconName}`;
        glyph.setAttribute('aria-hidden', 'true');
        element.append(glyph);
        element.onclick = action;
        parent.append(element);
        return element;
    };
    if (send) {
        undoButton = iconButton(
            header,
            camLabel('project.Undo (Ctrl+Z)', 'Undo (Ctrl+Z)'),
            'debug-step-back',
            undoDraft,
        );
        redoButton = iconButton(header, camLabel('project.Redo (Ctrl+Y)', 'Redo (Ctrl+Y)'), 'redo', redoDraft);
        discardButton = iconButton(header, document.body.dataset.camDiscard ?? 'Discard changes', 'discard', () =>
            perform('discard', []),
        );
        saveButton = iconButton(
            header,
            document.body.dataset.camEdit ?? 'Save',
            'save',
            () => perform('save', []),
            true,
        );
    }
    panel.append(header);
    const actions = document.createElement('div');
    actions.className = 'cam-project-actions';
    /** @param {string} label @param {()=>void} action */
    const actionButton = (label, action) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = camLabel('project.' + label, label);
        button.onclick = action;
        return button;
    };
    /** @param {'excel'|'stock'} action */
    const request = (action) => {
        busy = true;
        cancelling = false;
        pendingRequest = ++nextCamRequest;
        status.textContent = camLabel('project.Working…', 'Working…');
        updateHeaderActions();
        if (action === 'excel') send?.({ type: 'camExcel', id: pendingRequest, draft: draft() });
        else send?.({ type: 'camStock', id: pendingRequest, ids: selectedRows().map((row) => row.id), draft: draft() });
    };
    const excelButton = actionButton('Export Excel', () => request('excel'));
    const stockButton = actionButton('Calculate stock', () => request('stock'));
    cancelButton = actionButton('Cancel', () => {
        if (!pendingRequest || cancelling) return;
        cancelling = true;
        status.textContent = camLabel('project.Cancelling…', 'Cancelling…');
        updateHeaderActions();
        send?.({ type: 'camCancel', id: pendingRequest });
    });
    cancelButton.className = 'cam-cancel-button';
    cancelButton.hidden = true;
    actions.append(excelButton, stockButton, cancelButton);
    panel.append(actions);
    const viewModes = document.createElement('div');
    viewModes.className = 'cam-view-modes';
    viewModes.setAttribute('role', 'group');
    viewModes.setAttribute('aria-label', camLabel('project.Display', 'Display'));
    const pathsButton = actionButton('Toolpaths', () => {
        void switchView(false);
    });
    const stockViewButton = actionButton('Stock', () => {
        void switchView(true);
    });
    viewModes.append(pathsButton, stockViewButton);
    panel.append(viewModes);
    /** @param {boolean} stock */
    async function switchView(stock) {
        busy = true;
        updateHeaderActions();
        try {
            await (stock ? modes.stock() : modes.paths());
            stockVisible = stock;
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
            stockVisible = false;
        } finally {
            busy = false;
            updateHeaderActions();
        }
    }
    const selectionControls = document.createElement('div');
    selectionControls.className = 'cam-selection-controls';
    const selectionCount = document.createElement('span');
    selectionCount.className = 'cam-selection-count';
    const clearSelectionButton = actionButton('All toolpaths', () => {
        checked.clear();
        selectionChanged();
    });
    clearSelectionButton.className = 'cam-selection-clear';
    selectionControls.append(selectionCount);
    if (send) {
        regenerateButton = iconButton(
            selectionControls,
            document.body.dataset.camRegenerate ?? 'Recalculate',
            'refresh',
            () => {
                const ids = selectedRows().map((row) => row.id);
                if (ids.length) perform('regenerate', ids);
            },
        );
        moveUpButton = iconButton(selectionControls, document.body.dataset.camUp ?? 'Move up', 'arrow-up', () =>
            move(-1),
        );
        moveDownButton = iconButton(selectionControls, document.body.dataset.camDown ?? 'Move down', 'arrow-down', () =>
            move(1),
        );
    }
    selectionControls.append(clearSelectionButton);
    panel.append(selectionControls);
    const stockScope = document.createElement('div');
    stockScope.className = 'cam-stock-scope';
    panel.append(stockScope);
    const status = document.createElement('div');
    status.className = 'cam-project-status';
    status.setAttribute('role', 'status');
    panel.append(status);
    const stockMenu = document.createElement('div');
    stockMenu.className = 'cam-stock-menu';
    stockMenu.setAttribute('role', 'menu');
    stockMenu.hidden = true;
    const saveStockItem = document.createElement('button');
    saveStockItem.type = 'button';
    saveStockItem.setAttribute('role', 'menuitem');
    saveStockItem.textContent = camLabel('project.Save As STL', 'Save As STL');
    stockMenu.append(saveStockItem);
    if (send) document.body.append(stockMenu);
    function hideStockMenu() {
        stockMenu.hidden = true;
    }
    function saveStock() {
        if (!send || !hasStock || !stockVisible || busy) return;
        savingRequest = ++nextCamRequest;
        busy = true;
        status.textContent = camLabel('project.Saving…', 'Saving…');
        updateHeaderActions();
        send({ type: 'camSaveStock', id: savingRequest });
    }
    saveStockItem.onclick = () => {
        hideStockMenu();
        saveStock();
    };
    const stockSurface = /** @type {HTMLElement | null} */ (viewport.querySelector('.cam-model-surface'));
    /** @param {MouseEvent} event */
    const onStockContextMenu = (event) => {
        if (!stockVisible || !hasStock || busy) return;
        event.preventDefault();
        stockMenu.hidden = false;
        stockMenu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - 190))}px`;
        stockMenu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - 40))}px`;
        saveStockItem.focus?.();
    };
    if (stockSurface) stockSurface.addEventListener('contextmenu', onStockContextMenu, true);
    /** @param {PointerEvent} event */
    const onStockPointerDown = (event) => {
        const target = event.target instanceof Node ? event.target : null;
        if (!stockMenu.hidden && !stockMenu.contains(target)) hideStockMenu();
    };
    window.addEventListener('pointerdown', onStockPointerDown, true);
    const requestTools = () => {
        if (toolsLoaded || toolsRequest || busy) return;
        toolsRequest = ++nextCamRequest;
        busy = true;
        updateHeaderActions();
        send?.({ type: 'camTools', id: toolsRequest });
    };
    const resources = projectForms(
        panel,
        project,
        state,
        changed,
        (text) => camLabel('project.' + text, text),
        requestTools,
    );
    /** @type {HTMLSelectElement[]} */
    const toolPickers = [];
    /** @param {HTMLSelectElement} picker @param {boolean} turning */
    function fillTools(picker, turning) {
        const selected = picker.value;
        picker.replaceChildren();
        for (const tool of resources.tools(turning)) {
            const option = document.createElement('option');
            option.value = String(tool.number);
            option.textContent = toolLabel(tool, (text) => camLabel('project.' + text, text));
            picker.append(option);
        }
        if (selected && ![...picker.options].some((option) => option.value === selected)) {
            const option = document.createElement('option');
            option.value = selected;
            option.textContent = `T${selected}`;
            picker.append(option);
        }
        picker.value = selected;
    }
    const list = document.createElement('div');
    list.className = 'cam-operation-list';
    panel.append(list);
    function selectionChanged() {
        const selected = selectedRows();
        activeRow = selected.length === 1 ? selected[0] : undefined;
        hasStock = false;
        stockVisible = false;
        status.textContent = '';
        if (select) select(selected.map((row) => row.id));
        else modes.reset();
        updateHeaderActions();
    }
    function renderOperations() {
        elements.clear();
        operationChecks.clear();
        toolPickers.length = 0;
        list.replaceChildren();
        for (const row of rows) {
            const details = document.createElement('section');
            details.className = 'cam-operation';
            const summary = document.createElement('div');
            summary.className = `cam-operation-summary cam-operation-${row.state}`;
            const choice = document.createElement('label');
            choice.className = 'cam-operation-choice';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'cam-checkbox cam-operation-check';
            checkbox.setAttribute(
                'aria-label',
                camLabel('project.Select operation {0}', 'Select operation {0}').replace('{0}', row.name),
            );
            checkbox.onchange = () => {
                if (checkbox.checked) checked.add(row.id);
                else checked.delete(row.id);
                selectionChanged();
            };
            operationChecks.set(row.id, checkbox);
            const checkControl = document.createElement('span');
            checkControl.className = 'cam-checkbox-control cam-operation-check-control';
            const checkMark = document.createElement('span');
            checkMark.className = 'cam-checkbox-mark';
            checkMark.setAttribute('aria-hidden', 'true');
            checkControl.append(checkbox, checkMark);
            const text = document.createElement('span');
            text.className = 'cam-operation-text';
            const chevron = document.createElement('span');
            chevron.className = 'codicon codicon-chevron-right cam-operation-chevron';
            chevron.setAttribute('aria-hidden', 'true');
            const expand = document.createElement('button');
            expand.type = 'button';
            expand.className = 'cam-operation-expand';
            expand.setAttribute('aria-expanded', String(ui.expanded.has(row.id)));
            expand.setAttribute(
                'aria-label',
                camLabel('project.Parameters for {0}', 'Parameters for {0}').replace('{0}', row.name),
            );
            expand.title = camLabel('project.Parameters', 'Parameters');
            expand.append(chevron);
            const name = document.createElement('span');
            name.className = 'cam-operation-name';
            name.textContent = row.name;
            text.append(name);
            if (row.kind) {
                const kind = document.createElement('span');
                kind.className = 'cam-operation-kind';
                const kindLabel = camLabel(`kind.${row.kind}`, camParameterName(row.kind));
                kind.textContent = kindLabel;
                kind.title = kindLabel;
                text.append(kind);
            }
            choice.append(checkControl, text);
            summary.append(choice);
            const state =
                document.body.dataset['camState' + row.state[0].toUpperCase() + row.state.slice(1)] ?? row.state;
            const stateElement = document.createElement('span');
            stateElement.className = 'cam-operation-state';
            stateElement.title = state;
            stateElement.setAttribute('role', 'img');
            stateElement.setAttribute('aria-label', state);
            summary.append(stateElement);
            summary.append(expand);
            details.append(summary);
            const body = document.createElement('div');
            body.className = 'cam-operation-body';
            body.hidden = !ui.expanded.has(row.id);
            const current = { ...row.parameters, ...pendingEdits.get(row.id) };
            const properties = /** @type {Record<string, unknown>} */ ({
                ...current.common,
                ...current.specific,
                ...current,
                ...pendingEdits.get(row.id),
            });
            /** @type {{ key: string; value: number | boolean | string; group: CamParameterGroupId; label: string; order: number; index: number; readOnly: boolean }[]} */
            const fields = [];
            const turning = row.kind.startsWith('turn_');
            if (
                turning &&
                properties.insert &&
                typeof properties.insert === 'object' &&
                'number' in properties.insert &&
                typeof properties.insert.number === 'number'
            )
                fields.push({
                    key: 'tool',
                    value: properties.insert.number,
                    ...camParameterInfo('tool', row.kind, properties),
                    index: -1,
                    readOnly: true,
                });
            let fieldIndex = 0;
            for (const [key, value] of Object.entries(properties)) {
                if (key === 'tool') {
                    if (typeof value !== 'number' && typeof value !== 'string') continue;
                    fields.push({
                        key,
                        value,
                        ...camParameterInfo(key, row.kind, properties),
                        index: fieldIndex++,
                        readOnly: true,
                    });
                    continue;
                }
                if (typeof value !== 'number' && typeof value !== 'boolean' && typeof value !== 'string') continue;
                if (key === 'program_number') continue;
                // These strings identify the operation or its machine; they are
                // not editable operation parameters.
                if (typeof value === 'string' && ['kind', 'type', 'machine'].includes(key)) continue;
                fields.push({
                    key,
                    value,
                    ...camParameterInfo(key, row.kind, properties),
                    index: fieldIndex++,
                    readOnly: false,
                });
            }
            if (fields.length) {
                const form = document.createElement('div');
                form.className = 'cam-parameter-fields';
                for (const group of camParameterGroupOrder) {
                    const groupFields = fields
                        .filter((field) => field.group === group.id)
                        .sort((first, second) => first.order - second.order || first.index - second.index);
                    if (!groupFields.length) continue;
                    const section = document.createElement('section');
                    section.className = 'cam-parameter-group';
                    const groupTitle = document.createElement('h3');
                    groupTitle.className = 'cam-parameter-group-title';
                    groupTitle.textContent = camLabel(group.labelKey, group.fallback);
                    section.append(groupTitle);
                    for (const field of groupFields) {
                        const label = document.createElement('label');
                        label.className = 'cam-parameter-field';
                        label.dataset.parameterKey = field.key;
                        const caption = document.createElement('span');
                        caption.className = 'cam-parameter-name';
                        caption.textContent = field.label;
                        if (field.readOnly) {
                            label.classList.add('cam-parameter-tool');
                            const picker = document.createElement('select');
                            const option = document.createElement('option');
                            option.value = String(field.value);
                            picker.append(option);
                            picker.value = option.value;
                            picker.dataset.turning = String(turning);
                            fillTools(picker, turning);
                            picker.addEventListener('focus', requestTools);
                            picker.onchange = () =>
                                rememberEdit(
                                    row.id,
                                    turning ? 'insert' : 'tool',
                                    turning ? { number: Number(picker.value) } : Number(picker.value),
                                );
                            toolPickers.push(picker);
                            label.append(caption, picker);
                        } else if (typeof field.value === 'boolean') {
                            const input = document.createElement('input');
                            label.classList.add('cam-parameter-boolean');
                            input.type = 'checkbox';
                            input.className = 'cam-checkbox';
                            input.checked = field.value === true;
                            const control = document.createElement('span');
                            control.className = 'cam-checkbox-control';
                            const mark = document.createElement('span');
                            mark.className = 'cam-checkbox-mark';
                            mark.setAttribute('aria-hidden', 'true');
                            control.append(input, mark);
                            label.append(caption, control);
                            input.onchange = () => {
                                rememberEdit(row.id, field.key, input.checked);
                            };
                        } else if (typeof field.value === 'string') {
                            const choices = camParameterChoices(field.key, row.kind);
                            if (choices) {
                                const select = document.createElement('select');
                                select.value = field.value;
                                for (const choice of choices.includes(field.value)
                                    ? choices
                                    : [...choices, field.value]) {
                                    const option = document.createElement('option');
                                    option.value = choice;
                                    option.textContent = choice;
                                    select.append(option);
                                }
                                select.value = field.value;
                                select.onchange = () => rememberEdit(row.id, field.key, select.value);
                                label.append(caption, select);
                            } else {
                                const input = document.createElement('input');
                                input.type = 'text';
                                input.className = 'cam-text';
                                input.value = field.value;
                                label.append(caption, input);
                                input.onchange = () => rememberEdit(row.id, field.key, input.value);
                            }
                        } else {
                            const input = document.createElement('input');
                            input.type = 'number';
                            input.className = 'cam-number';
                            input.value = String(field.value);
                            input.step = 'any';
                            label.append(caption, input);
                            input.onchange = () => {
                                const next = input.valueAsNumber;
                                if (!Number.isFinite(next)) {
                                    input.value = String(field.value);
                                    return;
                                }
                                field.value = next;
                                rememberEdit(row.id, field.key, next);
                            };
                        }
                        section.append(label);
                    }
                    form.append(section);
                }
                body.append(form);
            }
            if (body.childElementCount) details.append(body);
            else expand.disabled = true;
            expand.onclick = () => {
                body.hidden = !body.hidden;
                if (body.hidden) ui.expanded.delete(row.id);
                else ui.expanded.add(row.id);
                expand.setAttribute('aria-expanded', String(!body.hidden));
            };
            elements.set(row.id, details);
            list.append(details);
        }
    }
    renderOperations();
    history = new CamHistory(draft());
    const selected = selectedRows();
    activeRow = selected.length === 1 ? selected[0] : undefined;
    if (selected.length) select?.(selected.map((row) => row.id));
    updateHeaderActions();
    viewport.append(panel);
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'cam-panel-resize';
    resizeHandle.setAttribute('role', 'separator');
    resizeHandle.setAttribute('aria-orientation', 'vertical');
    resizeHandle.setAttribute('aria-label', camLabel('project.Resize CAM panel', 'Resize CAM panel'));
    resizeHandle.title = camLabel('project.Resize CAM panel', 'Resize CAM panel');
    viewport.append(resizeHandle);
    const placeResize = () => {
        const host = viewport.getBoundingClientRect();
        const rect = panel.getBoundingClientRect();
        resizeHandle.style.left = `${rect.right - host.left + viewport.scrollLeft - 3}px`;
        resizeHandle.style.top = `${rect.top - host.top + viewport.scrollTop}px`;
        resizeHandle.style.height = `${rect.height}px`;
    };
    resizeHandle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = panel.getBoundingClientRect().width;
        const maxWidth = Math.max(220, viewport.clientWidth - 24);
        /** @param {PointerEvent} move */
        const resize = (move) => {
            ui.width = Math.round(Math.min(maxWidth, Math.max(220, startWidth + move.clientX - startX)));
            panel.style.width = `${ui.width}px`;
            placeResize();
        };
        const stop = () => {
            window.removeEventListener('pointermove', resize);
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('pointercancel', stop);
        };
        window.addEventListener('pointermove', resize);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
    });
    resizeHandle.addEventListener('dblclick', () => {
        ui.width = undefined;
        panel.style.width = '';
        placeResize();
    });
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(placeResize) : undefined;
    resizeObserver?.observe(panel);
    resizeObserver?.observe(viewport);
    window.addEventListener('resize', placeResize);
    if (ui.width) panel.style.width = `${ui.width}px`;
    placeResize();
    /** @param {MessageEvent} event */
    const idle = async (event) => {
        /** @type {import('../../../types/protocol/preview.js').PreviewHostMessage} */
        const data = event.data;
        if (data?.type === 'camSaveStockDone') {
            if (data.id !== savingRequest) return;
            savingRequest = 0;
            busy = false;
            status.textContent =
                data.status === 'ok'
                    ? (data.message ?? camLabel('project.Stock model saved as STL.', 'Stock model saved as STL.'))
                    : data.status === 'cancelled'
                      ? camLabel('project.Cancelled', 'Cancelled')
                      : (data.message ?? '');
            updateHeaderActions();
            return;
        }
        if (data?.type === 'camToolsResult' && data.id === toolsRequest) {
            toolsRequest = 0;
            busy = false;
            if (data.tools) {
                toolsLoaded = true;
                resources.loadTools(data.tools);
            }
            status.textContent = data.message ?? '';
            updateHeaderActions();
            return;
        }
        if (data?.type === 'camIdle') {
            if (data.message) status.textContent = data.message;
            pendingRequest = 0;
            cancelling = false;
            busy = false;
            updateHeaderActions();
            return;
        }
        if (data?.type !== 'camResult' || data.id !== pendingRequest) return;
        pendingRequest = 0;
        cancelling = false;
        try {
            if (data.status !== 'ok') {
                status.textContent =
                    data.message ?? (data.status === 'cancelled' ? camLabel('project.Cancelled', 'Cancelled') : '');
                return;
            }
            pendingEdits.clear();
            for (const edit of data.camState.operations) pendingEdits.set(edit.id, edit.parameters);
            if (!data.camState.order) savedOrder.splice(0, savedOrder.length, ...rows.map((row) => row.id));
            resources.accept(data.camState);
            baseUnsaved = data.camState.unsaved === true;
            unsaved = baseUnsaved;
            status.textContent = data.message ?? '';
            history?.reset(draft());
            if (data.stock) {
                await modes.show(data.stock.bytes);
                hasStock = true;
                stockVisible = true;
                const report = data.stock.report;
                const verification = report.verification;
                const verified =
                    verification &&
                    typeof verification === 'object' &&
                    'material_removal_verified' in verification &&
                    verification.material_removal_verified === true;
                status.textContent = `${camLabel('project.Remaining volume (mm³)', 'Remaining volume (mm³)')}: ${report.remaining_volume_mm3}\n${camLabel('project.Removed volume (mm³)', 'Removed volume (mm³)')}: ${report.removed_volume_mm3}${verified ? '' : '\n' + camLabel('project.Material removal is not fully verified.', 'Material removal is not fully verified.')}`;
                const details = document.createElement('details');
                const title = document.createElement('summary');
                title.textContent = camLabel('project.Stock report', 'Stock report');
                const body = document.createElement('pre');
                body.textContent = JSON.stringify(report, null, 2);
                details.append(title, body);
                status.append(details);
            }
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
        } finally {
            busy = false;
            updateHeaderActions();
        }
    };
    window.addEventListener('message', idle);
    /** @param {KeyboardEvent} event */
    const onKeyDown = (event) => {
        if (event.key === 'Escape') hideStockMenu();
        if (!send || busy) return;
        if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
        const key = event.key.toLowerCase();
        if (key === 'z') {
            if (event.shiftKey) {
                if (!history?.canRedo) return;
                event.preventDefault();
                redoDraft();
            } else {
                if (!history?.canUndo) return;
                event.preventDefault();
                undoDraft();
            }
        } else if (key === 'y' && history?.canRedo) {
            event.preventDefault();
            redoDraft();
        }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
        window.removeEventListener('message', idle);
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('resize', placeResize);
        window.removeEventListener('pointerdown', onStockPointerDown, true);
        if (stockSurface) stockSurface.removeEventListener('contextmenu', onStockContextMenu, true);
        resizeObserver?.disconnect();
        stockMenu.remove();
        resizeHandle.remove();
        panel.remove();
    };
}

/**
 * @param {HTMLElement} viewport
 * @param {{ drawing: ArrayBuffer; cam: ArrayBuffer }} data
 * @param {AbortSignal} signal
 * @param {string} name
 * @param {DrawingCameraState} drawingCamera
 * @param {CameraState} traceCamera
 * @param {(action:import('../../../types/protocol/preview.js').PreviewWebviewRequest)=>void} [send]
 * @param {import('../../../types/protocol/preview.js').CamState} [camState]
 */
export async function cncViewer(viewport, data, signal, name, drawingCamera, traceCamera, send, camState) {
    /** @type {CncWorkerResult} */
    let project;
    try {
        /** @type {unknown} */
        const result = await runPreviewTask('cnc', { data }, [data.drawing, data.cam], signal);
        if (!isCncWorkerResult(result)) throw new Error(document.body.dataset.cncError);
        project = result;
    } catch (error) {
        signal.throwIfAborted();
        throw new Error(document.body.dataset.cncError, { cause: error });
    }
    const { trace, drawing, traceError } = project;
    const surface = document.createElement('div');
    surface.className = 'cam-model-surface';
    viewport.append(surface);
    const lifetime = new AbortController();
    const abort = () => lifetime.abort();
    signal.addEventListener('abort', abort, { once: true });
    const activeSignal = AbortSignal.any([signal, lifetime.signal]);
    const { traceViewer, solidViewer } = await import('./geometry.js');
    /** @type {CameraState} */
    const stockCamera = {
        save(value) {
            stockCamera.initial = value;
        },
    };
    /** @type {CameraState} */
    const pathCamera = {
        initial: traceCamera.initial,
        save(value) {
            pathCamera.initial = value;
            traceCamera.save(value);
        },
    };
    /** @type {DrawingCameraState} */
    const planCamera = {
        initial: drawingCamera.initial,
        save(value) {
            planCamera.initial = value;
            drawingCamera.save(value);
        },
    };
    /** @type {ArrayBuffer | undefined} */
    let stockBytes;
    /** @type {string[]} */
    let selectedOperationIds = [];
    let showingStock = false;
    // Both geometry views share one WebGL renderer: dispose before constructing the next.
    async function primary() {
        activeSignal.throwIfAborted();
        if (trace) {
            const selected = selectedCamTrace(trace, selectedOperationIds);
            if (selected.rapid.byteLength || selected.cutting.byteLength)
                return traceViewer(surface, selected, 'xy', true, true, pathCamera);
            const empty = traceViewer(surface, trace, 'xy', true, true, pathCamera);
            empty.range(0, 0);
            return empty;
        }
        if (!drawing) throw new Error(document.body.dataset.cncError);
        const { drawingViewer } = await import('./drawing-viewer.js');
        return drawingViewer(
            surface,
            drawing.buffer.slice(0),
            activeSignal,
            name.replace(/\.cnc$/i, '.dxf'),
            planCamera,
        );
    }
    /** @type {Awaited<ReturnType<typeof primary>> | Awaited<ReturnType<typeof solidViewer>>} */
    let view;
    try {
        view = await primary();
    } catch (error) {
        lifetime.abort();
        signal.removeEventListener('abort', abort);
        surface.remove();
        throw error;
    }
    let switching = Promise.resolve();
    /** @param {boolean} stock */
    function switchTo(stock, refresh = false) {
        switching = switching
            .catch(() => undefined)
            .then(async () => {
                activeSignal.throwIfAborted();
                if (stock === showingStock && !refresh) return;
                view.dispose();
                surface.replaceChildren();
                try {
                    view =
                        stock && stockBytes
                            ? await solidViewer(surface, 'stl', stockBytes.slice(0), activeSignal, stockCamera)
                            : await primary();
                    showingStock = stock && !!stockBytes;
                    activeSignal.throwIfAborted();
                } catch (error) {
                    if (!activeSignal.aborted) {
                        view = await primary();
                        showingStock = false;
                    } else view.dispose();
                    throw error;
                }
            });
        return switching;
    }
    const modes = {
        async show(/** @type {ArrayBuffer} */ bytes) {
            if (showingStock) await switchTo(false);
            stockBytes = bytes;
            await switchTo(true);
        },
        paths: () => switchTo(false),
        stock: () => switchTo(true),
        reset() {
            stockBytes = undefined;
            if (showingStock) void switchTo(false).catch(() => undefined);
        },
    };
    const select = (/** @type {string[]} */ ids) => {
        selectedOperationIds = ids;
        stockBytes = undefined;
        void switchTo(false, true).catch(() => undefined);
    };
    const removePanel = operationPanel(viewport, project, modes, select, send, camState);
    const result = {
        ...view,
        traceError: trace ? trace.diagnostics?.join('\n') : traceError,
        notice: trace
            ? trace.complete
                ? undefined
                : document.body.dataset.camPartial
            : traceError
              ? document.body.dataset.camError
              : document.body.dataset.camEmpty,
        dispose() {
            lifetime.abort();
            signal.removeEventListener('abort', abort);
            removePanel();
            view.dispose();
            surface.remove();
        },
    };
    return new Proxy(result, {
        get(target, key) {
            if (key === 'dispose' || key === 'notice' || key === 'traceError') return Reflect.get(target, key);
            const value = Reflect.get(view, key);
            return typeof value === 'function' ? value.bind(view) : value;
        },
        has(target, key) {
            return ['dispose', 'notice', 'traceError'].includes(String(key)) || Reflect.has(view, key);
        },
    });
}
