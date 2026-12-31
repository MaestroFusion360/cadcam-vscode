import { CamHistory } from './cam-history.js';
import { camLabel } from './cam-parameters.js';
import { projectForms } from './cam-project.js';
import { createOperationList } from './cam-operation-list.js';
import { attachPanelResize } from './cam-panel-layout.js';
import { attachStockMenu } from './cam-stock-menu.js';
type CncWorkerResult = import('../cnc/cnc-viewer.js').CncWorkerResult;
type Tool = import('../../../../types/protocol/preview.js').CamTool;

let nextCamRequest = 0;

const operationUi: WeakMap<HTMLElement, { checked: Set<string>; expanded: Set<string>; width?: number }> =
    new WeakMap();

export function operationPanel(
    viewport: HTMLElement,
    project: CncWorkerResult,
    modes: {
        show: (bytes: ArrayBuffer) => Promise<void>;
        paths: () => Promise<void>;
        stock: () => Promise<void>;
        reset: () => void;
    },
    select?: (ids: string[]) => void,
    send?: (action: import('../../../../types/protocol/preview.js').PreviewWebviewRequest) => void,
    state?: import('../../../../types/protocol/preview.js').CamState,
) {
    const source = project.trace?.operations ?? project.operations ?? [];
    const savedOrder = source.map((row) => row.id);
    const position = new Map((state?.order ?? []).map((id, index) => [id, index]));
    const rows = source
        .map((row) => ({ ...row }))
        .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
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
    const pendingEdits: Map<string, import('../../../../types/protocol/preview.js').CamFields> = new Map(
        (state?.operations ?? []).map(({ id, parameters }) => [id, { ...parameters }]),
    );
    let baseUnsaved = state?.unsaved === true;
    // Unsaved also covers a project recalculated by the host but not yet written.
    let unsaved = baseUnsaved;
    let busy = false;
    let pendingRequest = 0;
    let savingRequest = 0;
    let cancelling = false;
    let toolsRequest = 0;
    let toolsLoaded = project.tools !== undefined;
    const libraryRequests = new Map<number, (tool: Tool | undefined) => void>();
    const saveLibraryRequests = new Map<number, () => void>();
    let stockView: 'empty' | 'visible' | 'hidden' = 'empty';
    const draft = () => {
        const order = rows.map((row) => row.id);
        return {
            operations: [...pendingEdits].map(([id, parameters]) => ({ id, parameters })),
            ...(order.some((id, index) => id !== savedOrder[index]) ? { order } : {}),
            ...resources.draft(),
        };
    };
    // Exports can apply edits to the working copy without replacing the displayed trace.
    const appliedChanges: Set<string> = new Set();
    function staleOperations() {
        const stale = new Set(appliedChanges);
        const changes = resources.changes();
        for (const [index, row] of rows.entries()) {
            if (changes.setup || source[index].id !== row.id || pendingEdits.has(row.id)) {
                stale.add(row.id);
                continue;
            }
            const tools = row.kind.startsWith('turn_') ? changes.turning : changes.milling;
            if (!tools?.size) continue;
            const params = {
                ...row.parameters.common,
                ...row.parameters.specific,
                ...row.parameters,
            } as Record<string, unknown>;
            const insert = params.insert;
            const number = insert && typeof insert === 'object' && 'number' in insert ? insert.number : params.tool;
            if (tools.has(Number(number))) stale.add(row.id);
        }
        return stale;
    }
    /** Restore one snapshot of the draft and refresh every visible form. */
    function travel(direction: 'undo' | 'redo') {
        if (!history) return;
        const restored = direction === 'undo' ? history.undo() : history.redo();
        if (!restored) return;
        pendingEdits.clear();
        for (const edit of restored.operations) pendingEdits.set(edit.id, edit.parameters);
        const order = restored.order ?? savedOrder;
        const byId = new Map(rows.map((row) => [row.id, row]));
        const ordered: typeof rows = [];
        for (const id of order) {
            const row = byId.get(id);
            if (row) {
                ordered.push(row);
                byId.delete(id);
            }
        }
        ordered.push(...byId.values());
        rows.splice(0, rows.length, ...ordered);
        resources.restore(restored);
        stockView = 'empty';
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
        stockView = 'empty';
        modes.reset();
        status.textContent = '';
        const snapshot = draft();
        history?.record(snapshot);
        send?.({ type: 'camDraft', draft: snapshot });
        updateHeaderActions();
    };
    const rememberEdit = (id: string, key: string, value: import('../../../../types/protocol/preview.js').CamValue) => {
        const edits = pendingEdits.get(id) ?? {};
        edits[key] = value;
        pendingEdits.set(id, edits);
        operationList.syncEdits(id);
        changed();
    };
    const perform = (action: 'save' | 'discard') => {
        busy = true;
        updateHeaderActions();
        send?.({ type: 'camAction', action, ids: [], draft: draft() });
    };
    let saveButton: HTMLButtonElement | undefined;
    let discardButton: HTMLButtonElement | undefined;
    let undoButton: HTMLButtonElement | undefined;
    let redoButton: HTMLButtonElement | undefined;
    const updateHeaderActions = () => {
        const invalid = !resources.valid();
        const selected = selectedRows();
        if (saveButton) saveButton.disabled = busy || invalid || !unsaved;
        if (discardButton) discardButton.disabled = busy || !unsaved;
        if (undoButton) undoButton.disabled = busy || !history?.canUndo;
        if (redoButton) redoButton.disabled = busy || !history?.canRedo;
        if (refreshButton) refreshButton.disabled = busy;
        if (postprocessButton) postprocessButton.disabled = busy || invalid;
        title.classList.toggle('cam-unsaved', unsaved);
        title.title = unsaved ? (document.body.dataset.camUnsaved ?? 'Unsaved CAM changes') : '';
        panel.setAttribute('aria-busy', String(busy));
        excelButton.disabled = !send || busy || invalid;
        const sheets = new Set(selected.map((row) => row.sheet));
        selectionControls.hidden = !selected.length;
        if (cancelButton) {
            cancelButton.hidden = pendingRequest === 0;
            cancelButton.disabled = cancelling;
        }
        const stockVisible = stockView === 'visible';
        stockButton.setAttribute('aria-pressed', String(stockVisible));
        stockButton.disabled =
            busy || (!stockVisible && (!send || invalid || resources.machine() !== 'milling' || sheets.size > 1));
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
        stockButton.title = stockVisible ? camLabel('project.Hide stock', 'Hide stock') : scopeText;
        for (const control of panel.querySelectorAll(
            '.cam-project-forms input,.cam-project-forms select,.cam-project-forms button,.cam-operation-list input,.cam-operation-list select',
        ))
            (control as HTMLInputElement).disabled = busy;
        operationList.refresh(staleOperations(), busy);
        if (!stockVisible || busy) stockMenu?.hide();
        positionMenu();
    };
    const moveOperation = (sourceId: string, targetId: string, after: boolean) => {
        if (!send || busy || sourceId === targetId) return;
        const from = rows.findIndex((row) => row.id === sourceId);
        const target = rows.findIndex((row) => row.id === targetId);
        if (from < 0 || target < 0) return;
        const to = target + Number(after) - Number(from < target);
        if (from === to) return;
        const [row] = rows.splice(from, 1);
        rows.splice(to, 0, row);
        operationList.reorder();
        changed();
    };
    const menu = document.createElement('details');
    menu.className = 'cam-menu';
    const menuToggle = document.createElement('summary');
    menuToggle.className = 'codicon codicon-ellipsis';
    menuToggle.title = camLabel('project.More actions', 'More actions');
    menuToggle.setAttribute('aria-label', menuToggle.title);
    const menuItems = document.createElement('div');
    menuItems.className = 'cam-menu-items';
    menu.append(menuToggle, menuItems);
    function positionMenu() {
        if (!menu.open) return;
        const anchor = menuToggle.getBoundingClientRect();
        menuItems.style.maxHeight = '';
        const height = menuItems.getBoundingClientRect().height;
        const below = window.innerHeight - anchor.bottom - 12;
        const above = anchor.top - 12;
        const openBelow = height <= below || below >= above;
        menuItems.style.maxHeight = `${Math.max(0, openBelow ? below : above)}px`;
        const popup = menuItems.getBoundingClientRect();
        const top = openBelow ? anchor.bottom + 4 : anchor.top - popup.height - 4;
        menuItems.style.left = `${Math.max(8, Math.min(anchor.right - popup.width, window.innerWidth - popup.width - 8))}px`;
        menuItems.style.top = `${Math.max(8, top)}px`;
    }
    menu.addEventListener('toggle', positionMenu);
    window.addEventListener('resize', positionMenu);
    const closeMenuOutside = (event: PointerEvent) => {
        if (menu.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    window.addEventListener('pointerdown', closeMenuOutside, true);
    const menuButton = (label: string, iconName: string, action: () => void) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = label;
        button.setAttribute('aria-label', label);
        const glyph = document.createElement('span');
        glyph.className = `codicon codicon-${iconName}`;
        glyph.setAttribute('aria-hidden', 'true');
        const caption = document.createElement('span');
        caption.textContent = label;
        button.append(glyph, caption);
        button.onclick = () => {
            menu.open = false;
            menuToggle.focus();
            action();
        };
        menuItems.append(button);
        return button;
    };
    if (send) {
        saveButton = menuButton(document.body.dataset.camEdit ?? 'Save', 'save', () => perform('save'));
        undoButton = menuButton(camLabel('project.Undo (Ctrl+Z)', 'Undo (Ctrl+Z)'), 'discard', undoDraft);
        redoButton = menuButton(camLabel('project.Redo (Ctrl+Y)', 'Redo (Ctrl+Y)'), 'redo', redoDraft);
        discardButton = menuButton(document.body.dataset.camDiscard ?? 'Discard changes', 'close', () =>
            perform('discard'),
        );
    }
    const refreshButton = send
        ? menuButton(camLabel('project.Refresh', 'Refresh'), 'refresh', () => {
              busy = true;
              updateHeaderActions();
              send({ type: 'camRefresh' });
          })
        : undefined;
    const clearSelectionButton = menuButton(
        camLabel('project.Clear selection', 'Clear selection'),
        'list-selection',
        () => {
            checked.clear();
            selectionChanged();
        },
    );
    const stockButton = document.createElement('button');
    stockButton.type = 'button';
    stockButton.className = 'cam-stock-toggle';
    stockButton.textContent = camLabel('project.Stock', 'Stock');
    stockButton.onclick = toggleStock;
    header.append(stockButton, menu);
    panel.append(header);
    const content = document.createElement('div');
    content.className = 'cam-panel-content';
    panel.append(content);
    const request = (action: 'excel' | 'stock') => {
        busy = true;
        cancelling = false;
        pendingRequest = ++nextCamRequest;
        status.textContent = camLabel('project.Working…', 'Working…');
        updateHeaderActions();
        if (action === 'excel') send?.({ type: 'camExcel', id: pendingRequest, draft: draft() });
        else send?.({ type: 'camStock', id: pendingRequest, ids: selectedRows().map((row) => row.id), draft: draft() });
    };
    const excelButton = menuButton(camLabel('project.Export Excel', 'Export Excel'), 'export', () => request('excel'));
    const postprocessButton = send
        ? menuButton(camLabel('project.Postprocess', 'Postprocess'), 'file-code', () => {
              busy = true;
              updateHeaderActions();
              send({ type: 'camPostprocess' });
          })
        : undefined;
    const cancelButton = menuButton(camLabel('project.Cancel', 'Cancel'), 'stop-circle', () => {
        if (!pendingRequest || cancelling) return;
        cancelling = true;
        status.textContent = camLabel('project.Cancelling…', 'Cancelling…');
        updateHeaderActions();
        send?.({ type: 'camCancel', id: pendingRequest });
    });
    cancelButton.className = 'cam-cancel-button';
    cancelButton.hidden = true;
    async function toggleStock() {
        if (busy) return;
        if (stockView === 'empty') {
            request('stock');
            return;
        }
        busy = true;
        status.textContent = '';
        updateHeaderActions();
        try {
            if (stockView === 'visible') {
                await modes.paths();
                stockView = 'hidden';
            } else {
                await modes.stock();
                stockView = 'visible';
            }
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
        } finally {
            busy = false;
            updateHeaderActions();
        }
    }
    const selectionControls = document.createElement('div');
    selectionControls.className = 'cam-selection-controls';
    const selectionCount = document.createElement('span');
    selectionCount.className = 'cam-selection-count';
    selectionControls.append(selectionCount);
    const stockScope = document.createElement('div');
    stockScope.className = 'cam-stock-scope';
    const status = document.createElement('div');
    status.className = 'cam-project-status';
    status.setAttribute('role', 'status');
    content.append(status);
    function saveStock() {
        if (!send || stockView !== 'visible' || busy) return;
        savingRequest = ++nextCamRequest;
        busy = true;
        status.textContent = camLabel('project.Saving…', 'Saving…');
        updateHeaderActions();
        send({ type: 'camSaveStock', id: savingRequest });
    }
    const stockSurface = viewport.querySelector('.cam-model-surface') as HTMLElement | null;
    const stockMenu = send
        ? attachStockMenu(stockSurface, () => stockView === 'visible' && !busy, saveStock)
        : undefined;
    const requestTools = () => {
        if (!send || toolsLoaded || toolsRequest || busy) return;
        toolsRequest = ++nextCamRequest;
        busy = true;
        updateHeaderActions();
        send?.({ type: 'camTools', id: toolsRequest });
    };
    const requestLibraryTool = (isTurning: boolean) =>
        new Promise<Tool | undefined>((resolve) => {
            if (!send || busy) {
                resolve(undefined);
                return;
            }
            const id = ++nextCamRequest;
            libraryRequests.set(id, resolve);
            busy = true;
            status.textContent = '';
            updateHeaderActions();
            send({ type: 'camLibraryTool', id, kind: isTurning ? 'turning' : 'milling' });
        });
    const saveLibraryTool = (isTurning: boolean, tool: Tool) =>
        new Promise<void>((resolve) => {
            if (!send || busy) {
                resolve();
                return;
            }
            const id = ++nextCamRequest;
            saveLibraryRequests.set(id, resolve);
            busy = true;
            status.textContent = '';
            updateHeaderActions();
            send({
                type: 'camLibrarySaveTool',
                id,
                kind: isTurning ? 'turning' : 'milling',
                tool: structuredClone(tool),
            });
        });
    const resources = projectForms(
        content,
        project,
        state,
        changed,
        (text) => camLabel('project.' + text, text),
        requestTools,
        requestLibraryTool,
        saveLibraryTool,
    );
    const history = new CamHistory(draft());
    function selectionChanged() {
        const selected = selectedRows();
        stockView = 'empty';
        status.textContent = '';
        if (select) select(selected.map((row) => row.id));
        else modes.reset();
        updateHeaderActions();
    }
    const operations = document.createElement('details');
    operations.className = 'cam-operations';
    operations.open = true;
    const operationsTitle = document.createElement('summary');
    operationsTitle.textContent = camLabel('project.Operations', 'Operations');
    operations.append(operationsTitle, selectionControls, stockScope);
    content.append(operations);
    const operationList = createOperationList(operations, {
        rows,
        checked,
        expanded: ui.expanded,
        pendingEdits,
        resources,
        requestTools,
        selectionChanged,
        rememberEdit,
        canReorder: () => !!send && !busy && rows.length > 1,
        moveOperation,
    });
    operationList.render();
    const selected = selectedRows();
    if (selected.length) select?.(selected.map((row) => row.id));
    updateHeaderActions();
    viewport.append(panel);
    const detachResize = attachPanelResize(viewport, panel, stockSurface, ui);
    const idle = async (event: MessageEvent) => {
        const data: import('../../../../types/protocol/preview.js').PreviewHostMessage = event.data;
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
        if (data?.type === 'camLibraryToolResult') {
            const resolve = libraryRequests.get(data.id);
            if (!resolve) return;
            libraryRequests.delete(data.id);
            busy = false;
            if (data.message) status.textContent = data.message;
            updateHeaderActions();
            resolve(data.tool?.tool);
            return;
        }
        if (data?.type === 'camLibrarySaveToolResult') {
            const resolve = saveLibraryRequests.get(data.id);
            if (!resolve) return;
            saveLibraryRequests.delete(data.id);
            busy = false;
            if (data.message) status.textContent = data.message;
            updateHeaderActions();
            resolve();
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
            if (data.camState.unsaved) {
                for (const id of staleOperations()) appliedChanges.add(id);
                for (const row of rows) {
                    const edit = pendingEdits.get(row.id);
                    if (edit) row.parameters = { ...row.parameters, ...edit };
                }
            }
            pendingEdits.clear();
            for (const edit of data.camState.operations) pendingEdits.set(edit.id, edit.parameters);
            if (!data.camState.order) savedOrder.splice(0, savedOrder.length, ...rows.map((row) => row.id));
            operationList.syncEdits();
            resources.accept(data.camState);
            baseUnsaved = data.camState.unsaved === true;
            unsaved = baseUnsaved;
            status.textContent = data.message ?? '';
            history?.reset(draft());
            if (data.stock) {
                await modes.show(data.stock.bytes);
                stockView = 'visible';
            }
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : String(error);
        } finally {
            busy = false;
            updateHeaderActions();
        }
    };
    window.addEventListener('message', idle);
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') {
            if (event.defaultPrevented || event.repeat) return;
            if (menu.open) {
                menu.open = false;
                menuToggle.focus();
            } else if (!stockMenu?.hide() && stockView === 'visible' && !busy) {
                event.preventDefault();
                void toggleStock();
            }
            return;
        }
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
        window.removeEventListener('resize', positionMenu);
        window.removeEventListener('pointerdown', closeMenuOutside, true);
        detachResize();
        stockMenu?.dispose();
        panel.remove();
    };
}
