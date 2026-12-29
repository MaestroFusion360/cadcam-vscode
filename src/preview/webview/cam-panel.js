import { CamHistory } from './cam-history.js';
import { camLabel } from './cam-parameters.js';
import { projectForms } from './cam-project.js';
import { createOperationList } from './cam-operation-list.js';
import { attachPanelResize } from './cam-panel-layout.js';
import { attachStockMenu } from './cam-stock-menu.js';
/** @typedef {import('./cnc-viewer.js').CncTrace} CncTrace */
/** @typedef {import('./cnc-viewer.js').CncWorkerResult} CncWorkerResult */

let nextCamRequest = 0;
/** @type {WeakMap<HTMLElement, {checked:Set<string>, expanded:Set<string>, width?:number}>} */
const operationUi = new WeakMap();

/** @param {HTMLElement} viewport @param {CncWorkerResult} project @param {{show:(bytes:ArrayBuffer)=>Promise<void>, paths:()=>Promise<void>, stock:()=>Promise<void>, reset:()=>void}} modes @param {(ids:string[])=>void} [select] @param {(action:import('../../../types/protocol/preview.js').PreviewWebviewRequest)=>void} [send] @param {import('../../../types/protocol/preview.js').CamState} [state] */
export function operationPanel(viewport, project, modes, select, send, state) {
    const source = project.trace?.operations ?? project.operations ?? [];
    const savedOrder = source.map((row) => row.id);
    const position = new Map((state?.order ?? []).map((id, index) => [id, index]));
    const rows = [...source].sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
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
        operationList.render();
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
        for (const control of panel.querySelectorAll(
            '.cam-project-forms input,.cam-project-forms select,.cam-project-forms button,.cam-operation-list input,.cam-operation-list select',
        ))
            /** @type {HTMLInputElement} */ (control).disabled = busy;
        operationList.refresh();
        if (!stockVisible || !hasStock || busy) stockMenu?.hide();
    };
    /** @param {number} offset */
    const move = (offset) => {
        if (!activeRow) return;
        const index = rows.indexOf(activeRow);
        const other = rows[index + offset];
        if (index < 0 || !other) return;
        rows[index + offset] = activeRow;
        rows[index] = other;
        operationList.reorder();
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
        status.textContent = camLabel('project.WorkingвЂ¦', 'WorkingвЂ¦');
        updateHeaderActions();
        if (action === 'excel') send?.({ type: 'camExcel', id: pendingRequest, draft: draft() });
        else send?.({ type: 'camStock', id: pendingRequest, ids: selectedRows().map((row) => row.id), draft: draft() });
    };
    const excelButton = actionButton('Export Excel', () => request('excel'));
    const stockButton = actionButton('Calculate stock', () => request('stock'));
    cancelButton = actionButton('Cancel', () => {
        if (!pendingRequest || cancelling) return;
        cancelling = true;
        status.textContent = camLabel('project.CancellingвЂ¦', 'CancellingвЂ¦');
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
    function saveStock() {
        if (!send || !hasStock || !stockVisible || busy) return;
        savingRequest = ++nextCamRequest;
        busy = true;
        status.textContent = camLabel('project.SavingвЂ¦', 'SavingвЂ¦');
        updateHeaderActions();
        send({ type: 'camSaveStock', id: savingRequest });
    }
    const stockSurface = /** @type {HTMLElement | null} */ (viewport.querySelector('.cam-model-surface'));
    const stockMenu = send
        ? attachStockMenu(stockSurface, () => stockVisible && hasStock && !busy, saveStock)
        : undefined;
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
    const operationList = createOperationList(panel, {
        rows,
        checked,
        expanded: ui.expanded,
        pendingEdits,
        resources,
        requestTools,
        selectionChanged,
        rememberEdit,
    });
    operationList.render();
    history = new CamHistory(draft());
    const selected = selectedRows();
    activeRow = selected.length === 1 ? selected[0] : undefined;
    if (selected.length) select?.(selected.map((row) => row.id));
    updateHeaderActions();
    viewport.append(panel);
    const detachResize = attachPanelResize(viewport, panel, stockSurface, ui);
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
                status.textContent = `${camLabel('project.Remaining volume (mmВі)', 'Remaining volume (mmВі)')}: ${report.remaining_volume_mm3}\n${camLabel('project.Removed volume (mmВі)', 'Removed volume (mmВі)')}: ${report.removed_volume_mm3}${verified ? '' : '\n' + camLabel('project.Material removal is not fully verified.', 'Material removal is not fully verified.')}`;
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
        if (event.key === 'Escape') stockMenu?.hide();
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
        detachResize();
        stockMenu?.dispose();
        panel.remove();
    };
}
