import { initDraft } from './commands/drafting.js';
import { applyAgentAction } from './commands/agent-recipe.js';
import { element, setStatus } from '../shared/core/dom.js';
import { clone } from '../shared/core/math.js';
import { errorMessage, runSafely } from '../shared/core/errors.js';
import { createNativeDrawingView } from './vscode/native-view.js';
import { createEntityGeometry } from './document/entities.js';
import { createDrawingStore, DEFAULT_LAYER } from './document/document-store.js';
import { createViewport } from './rendering/viewport.js';
import { createRenderer } from './rendering/renderer.js';
import { createMeasurementFields } from './ui/measurement-fields.js';
import { createPointer } from './input/pointer.js';
import { createSnapController } from './snapping/controller.js';
import { createCommandSession } from './commands/session.js';
import { createCommandInputs } from './commands/inputs.js';
import { createTransformCommands } from './commands/transforms.js';
import { createArrayCommands } from './commands/arrays.js';
import { createEditingCommands } from './commands/editing.js';
import { createAnnotationDialogs } from './commands/annotations.js';
import { createCommandController } from './commands/controller.js';
import { createPreviewPainter } from './commands/preview.js';
import { createClipboard } from './commands/clipboard.js';
import { TOOL_GROUPS } from './commands/catalog.js';
import { createMacroCommands } from './document/macro.js';
import { setDrawOrder } from './document/order.js';
import { createPropertyTransfer } from './document/property-transfer.js';
import { createDxfWriter } from './io/dxf-writer.js';
import { createDxfReader } from './io/dxf-reader.js';
import { createSheetPanel } from './sheets/panel.js';
import { createDocumentIo } from './io/document-io.js';
import { createHatchDialog } from './ui/hatch-dialog.js';
import { createToolbar } from './ui/toolbar.js';
import { createToolPanel } from './ui/tool-panel.js';
import { createLayersPanel } from './ui/layers-panel.js';
import { createEditorView } from './ui/editor-view.js';
import { createSelectionProperties } from './ui/selection-properties.js';
import { createInspector } from './document/inspect.js';
import { createCanvasContextMenu } from './ui/context-menu.js';
import { bindSplitters } from '../shared/ui/splitters.js';
import { bindCanvas } from './input/canvas.js';
import { bindKeyboard } from './input/keyboard.js';
import { bindEditorControls } from './input/controls.js';
import { addControlIcon } from '../shared/ui/control-icons.js';
import { renderDrawingHeaderTools } from '../shared/ui/header-toolbar.js';
import { L } from './i18n.js';
import { isDisplayUnit } from './document/units.js';

// Composition root: builds the drawing editor services, wires their callbacks
// and exposes the small API used by the VS Code adapter and the tests.
/** @param {{ inspecting?: boolean, onNew?: () => void, onChange?: () => void, copyProperties?: (value:import('./types.js').GraphicProperties)=>void, requestProperties?: (id:number)=>void }} options */
export function initializeDrawing({
    inspecting = false,
    onNew,
    onChange = () => {},
    copyProperties,
    requestProperties,
}: {
    inspecting?: boolean;
    onNew?: () => void;
    onChange?: () => void;
    copyProperties?: (value: import('./types.js').GraphicProperties) => void;
    requestProperties?: (id: number) => void;
} = {}) {
    const canvas = element('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error(L('Drawing canvas is unavailable.'));
    const nativeView = createNativeDrawingView(element('native-drawing'), () => render());
    /** @param {string} text */
    const tell = (text: string, bad = false) => setStatus(text, bad ? 'error' : '');

    let render = () => {};
    let refresh = () => {};
    /** @type {(entry?: import('./types.js').DrawingHistoryEntry) => void} */
    let invalidateSnap: (entry?: import('./types.js').DrawingHistoryEntry) => void = (): void => {};
    const entities = createEntityGeometry({
        measureLine(text, height) {
            context.save();
            context.font = height + 'px Arial';
            const width = context.measureText(text).width;
            context.restore();
            return width;
        },
    });
    const session = createCommandSession();
    const pointer = createPointer();
    const store = createDrawingStore({
        onChange: () => {
            refresh();
            onChange();
        },
        onInvalidate: (entry) => invalidateSnap(entry),
        onRestore: () => commands.cancel(),
    });
    const propertyTransfer = createPropertyTransfer({ store });
    /** @type {{id:number, ids:number[], revision:object} | undefined} */
    let pendingProperties: { id: number; ids: number[]; revision: object } | undefined;
    let propertyRequest = 0;
    /** @type {import('./types.js').GraphicProperties | undefined} */
    let localProperties: import('./types.js').GraphicProperties | undefined;
    function copyGraphicProperties() {
        const selected = store.entities().filter((e) => store.selection.has(e.id) && store.visible(e));
        if (selected.length !== 1) throw Error(L('Select one object to copy properties'));
        localProperties = propertyTransfer.copyProperties(selected[0]);
        copyProperties?.(localProperties);
        tell(L('Properties copied'));
    }
    /** @param {number} id @param {import('./types.js').GraphicProperties | undefined} value */
    function receiveProperties(id: number, value: import('./types.js').GraphicProperties | undefined) {
        const pending = pendingProperties;
        if (!pending || pending.id !== id) return;
        pendingProperties = undefined;
        if (
            pending.revision !== store.revision ||
            pending.ids.some((id) => !store.selection.has(id)) ||
            pending.ids.length !== store.selectionCount()
        ) {
            tell(L('Geometry changed; repeat the command'), true);
            return;
        }
        if (!value) {
            tell(L('Clipboard is empty'), true);
            return;
        }
        runSafely(
            () => {
                propertyTransfer.pasteProperties(store.selectedEntities(), value);
                tell(L('Properties applied'));
            },
            (error) => tell(errorMessage(error), true),
        );
    }
    function pasteGraphicProperties() {
        if (inspecting) return;
        const selected = store.selectedEntities();
        if (!selected.length || selected.length !== store.selectionCount())
            throw Error(L('Select editable objects first'));
        pendingProperties = { id: ++propertyRequest, ids: selected.map((e) => e.id), revision: store.revision };
        if (requestProperties) requestProperties(propertyRequest);
        else receiveProperties(propertyRequest, localProperties);
    }
    const macro = createMacroCommands({ store, entities, propertyTransfer });
    /** @param {boolean} above */
    const order = (above: boolean) => {
        if (inspecting) return;
        commands.cancel();
        if (setDrawOrder(store, above)) tell(L('Draw order changed'));
    };
    const macroActions = {
        editing: macro.editing,
        canCreate: macro.canCreate,
        canDestroy: macro.canDestroy,
        create: () => {
            commands.cancel();
            macro.create();
        },
        edit: () => {
            commands.cancel();
            macro.edit();
            tell(L('Editing a macro element; press Esc to finish'));
        },
        destroy: () => {
            commands.cancel();
            macro.destroy();
        },
        finish: () => {
            commands.cancel();
            if (macro.finish()) tell(L('Macro element edited'));
        },
    };
    const viewport = createViewport({
        canvas,
        context,
        unionBounds: entities.unionBounds,
        onChange: () => render(),
    });
    const renderer = createRenderer({
        getDraftTarget: () => session.draftTarget?.id ?? session.repositionId,
        context,
        viewport,
        store,
        nativeView,
        entities,
        getMode: () => session.mode,
        getGridStep: () => measurements.lengthField('gridStep'),
        getDefaultGridStep: () => measurements.mmToModel(10),
        getGridVisible: () => element('grid').checked,
    });
    const measurements = createMeasurementFields({
        store,
        getMode: () => session.mode,
        onUnitChanged: () => {
            toolPanel.updateLabels();
            annotations.updateToleranceFields();
            snapController.refreshPointer();
            measurements.updateCoordinates(pointer.mouse ?? [0, 0]);
            refresh();
        },
    });
    const layersPanel = createLayersPanel({
        store,
        inspecting,
        refresh: () => refresh(),
        tell,
    });
    const clipboard = createClipboard({
        store,
        entities,
        pointer,
        getActiveLayer: layersPanel.getActiveLayer,
        propertyTransfer,
    });
    const inputs = createCommandInputs({ measurements, session, entities });
    /** @param {Parameters<ReturnType<typeof createCommandController>['finish']>[0]} text */
    const finish = (text: Parameters<ReturnType<typeof createCommandController>['finish']>[0]) => commands.finish(text);
    const transforms = createTransformCommands({
        store,
        session,
        inputs,
        entities,
        finish,
        propertyTransfer,
    });
    const arrays = createArrayCommands({
        store,
        session,
        inputs,
        measurements,
        entities,
        finish,
        propertyTransfer,
        cancel: () => commands.cancel(),
    });
    const hatchDialog = createHatchDialog({
        store,
        measurements,
        getActiveLayer: layersPanel.getActiveLayer,
        finish,
        cancel: () => commands.cancel(),
    });
    const editing = createEditingCommands({
        openHatch: hatchDialog.open,
        store,
        session,
        inputs,
        measurements,
        entities,
        propertyTransfer,
        getActiveLayer: layersPanel.getActiveLayer,
        finish,
    });
    const annotations = createAnnotationDialogs({
        commitDimension: (p) => commands.commitDimension(p),
        reposition: (entity) => commands.reposition(entity),
        editDraft(entity) {
            commands.cancel();
            const mode = entity.parameters.tool[0].toUpperCase() + entity.parameters.tool.slice(1);
            commands.activate(mode);
            session.draftTarget = entity;
            element('coordinate').value = String(entity.p[0] * measurements.factor());
            element('coordinate-y').value = String(entity.p[1] * measurements.factor());
            initDraft(measurements, mode, entity);
            tell(commands.promptFor());
            render();
        },
        pointer,
        inputs,
        store,
        session,
        measurements,
        getActiveLayer: layersPanel.getActiveLayer,
        cancel: () => commands.cancel(),
        render: () => render(),
        tell,
        focusCanvas: () => canvas.focus(),
    });
    const editorView = createEditorView({
        store,
        entities,
        measurements,
        layersPanel,
        inspecting,
        openSymbol: annotations.openSymbol,
        openText: annotations.openText,
        openTolerance: annotations.openTolerance,
        openHatch: (entity) => hatchDialog.open(entity, entity.id),
        tell,
        render: () => render(),
    });
    const selectionProperties = createSelectionProperties({
        store,
        session,
        entities,
        measurements,
        inspecting,
        tell,
        finishCreation: (shape) => commands.finishCreation(shape),
        cancelCreation: () => commands.cancel(),
        render: () => render(),
        refresh: () => refresh(),
    });
    const baseRefresh = editorView.refresh;
    refresh = () => {
        baseRefresh();
        for (const id of ['raise', 'lower']) {
            const button = document.getElementById(id) as HTMLButtonElement | null;
            if (button)
                button.disabled =
                    inspecting ||
                    !store.selectedEntities().length ||
                    store.selectionCount() !== store.selectedEntities().length;
        }
        selectionProperties.sync();
    };
    const toolbar = createToolbar({
        groups: TOOL_GROUPS,
        onActivate: (command) =>
            runSafely(
                () => commands.activate(command),
                (error) => tell(errorMessage(error), true),
            ),
        onSnap: (kind) => snapController.setSnap(kind),
    });
    const toolPanel = createToolPanel({
        toolbar,
        measurements,
        onSync: () => selectionProperties.sync(true),
    });
    /** @param {Parameters<typeof entities.hit>[0]} point */
    const hit = (point: Parameters<typeof entities.hit>[0], onlySegments = false) => {
        const [x, y] = point;
        const margin = 9 / viewport.zoom;
        return entities.hit(point, {
            entities: renderer.queryEntities([x - margin, y - margin, x + margin, y + margin]),
            visible: (entity) =>
                store.visible(entity) &&
                (!onlySegments || entity.kind !== 'xline' || editing.referenceCommands.has(session.mode)),
            zoom: viewport.zoom,
            onlySegments,
        });
    };
    const snapController = createSnapController({
        store,
        session,
        measurements,
        viewport,
        pointer,
        entities,
        render: () => render(),
    });
    invalidateSnap = snapController.invalidate;
    const commands = createCommandController({
        store,
        session,
        inputs,
        measurements,
        editing,
        transforms,
        arrays,
        annotations,
        closeHatch: hatchDialog.close,
        clipboard,
        pointer,
        hit,
        render: () => render(),
        refresh: () => refresh(),
        tell,
        toolPanel,
        getActiveLayer: layersPanel.getActiveLayer,
        focusCanvas: () => canvas.focus?.(),
    });
    renderer.setPreviewPainter(
        createPreviewPainter({
            hit,
            editing,
            renderer,
            viewport,
            store,
            session,
            pointer,
            measurements,
            inputs,
            transforms,
            arrays,
            entities,
            tell,
            clipboard,
        }),
    );
    render = () => {
        toolPanel.updateCoordinates(session.points.length);
        renderer.render({
            drag: pointer.drag ?? undefined,
            mouse: pointer.mouse ?? undefined,
            snapPoint: snapController.snapPoint ?? undefined,
        });
        selectionProperties.sync();
    };
    const writer = createDxfWriter({ store, entities });
    const reader = createDxfReader({ entities });
    const io = createDocumentIo({
        store,
        entities,
        reader,
        writer,
        nativeView,
        viewport,
        cancel: () => commands.cancel(),
        refresh: () => refresh(),
    });
    const inspector = createInspector({ store, entities });
    function newDrawing() {
        io.load({ entities: [], layers: { 0: { ...DEFAULT_LAYER } } });
        applyDefaults();
    }
    function applyDefaults() {
        const text = io.exportDxf();
        const next = sheets.decorate(text, true);
        if (next !== text) io.openDxf(next);
    }

    annotations.bindDialogs();
    renderDrawingHeaderTools(L);
    addControlIcon(element('tolerance-setup') as HTMLButtonElement, 'dim_horizontal');
    for (const [id, above] of [
        ['raise', true],
        ['lower', false],
    ] as const) {
        const button = element(id) as HTMLButtonElement;
        button.hidden = inspecting;
        button.onclick = () =>
            runSafely(
                () => order(above),
                (error) => tell(errorMessage(error), true),
            );
    }
    element('dimension-kind').addEventListener('change', () => {
        const mode = (element('dimension-kind') as HTMLSelectElement).value;
        commands.activate(mode);
    });
    const sheets = createSheetPanel({ io, store, onChange, inspecting, tell });
    bindCanvas({
        canvas,
        viewport,
        store,
        session,
        pointer,
        snap: snapController,
        commands,
        editing,
        hit,
        entities,
        measurements,
        render: () => render(),
        refresh: () => refresh(),
        tell,
        onContextMenu: (clientX, clientY, worldPoint, additive) =>
            contextMenu?.open(clientX, clientY, worldPoint, additive),
        onDoubleClick: (point) => {
            if (session.mode !== 'Select' && session.mode !== 'Hatch') return;
            const found = hit(point);
            if (session.mode === 'Hatch' && found?.entity.kind !== 'hatch') return;
            if (found && store.editable(found.entity)) {
                const entity = found.entity;
                if (entity.kind === 'line' && entity.centerline) {
                    store.setSelection([entity.id]);
                    refresh();
                    element('selection-property-length')?.focus?.();
                    return;
                }
                const action =
                    entity.kind === 'hatch' && !inspecting
                        ? () => hatchDialog.open(entity, entity.id)
                        : entity.kind === 'block' && entity.macro && !inspecting && !macro.editing()
                          ? () => macroActions.edit()
                          : entity.kind === 'symbol'
                            ? () => annotations.openSymbol(entity)
                            : entity.kind === 'text' || entity.kind === 'leader'
                              ? () => annotations.openText(entity)
                              : entity.kind === 'dimension'
                                ? () => annotations.openTolerance(entity)
                                : undefined;
                if (action) {
                    store.setSelection([entity.id]);
                    refresh();
                    runSafely(action, (error) => tell(errorMessage(error), true));
                    return;
                }
            }
            sheets.openAt(point);
        },
    });
    const controls = bindEditorControls({
        store,
        session,
        commands,
        io,
        fit: io.fit,
        measurements,
        layersPanel,
        snap: snapController,
        refresh: () => refresh(),
        render: () => render(),
        tell,
        finishMacro: () => {
            if (macro.editing()) macroActions.finish();
        },
        requestNew: () => {
            if (onNew) onNew();
            else if (!store.dirty || confirm(L('Discard unsaved changes?'))) newDrawing();
        },
    });
    const contextMenu = createCanvasContextMenu({
        store,
        session,
        commands,
        hit,
        inspectOnly: inspecting,
        macro: macroActions,
        openHatch: (entity) => hatchDialog.open(entity, entity.id),
        copyProperties: copyGraphicProperties,
        pasteProperties: pasteGraphicProperties,
        order,
        hasClipboard: clipboard.hasClipboard,
        toggleGrid: controls.toggleGrid,
        refresh: () => refresh(),
        tell,
        openSymbol: annotations.openSymbol,
        openText: annotations.openText,
        openTolerance: annotations.openTolerance,
    });
    bindKeyboard({
        session,
        store,
        commands,
        setSnap: (kind) => snapController.setSnap(kind),
        order,
        finishMacro: () => {
            if (!macro.editing()) return false;
            macroActions.finish();
            return true;
        },
        tell,
        pointer,
        render: () => render(),
    });
    toolbar.render({
        Annotations: [
            {
                id: 'sheet-manager',
                label: 'Document manager',
                icon: 'table',
                hidden: inspecting,
                onclick: () =>
                    runSafely(
                        () => sheets.manager(),
                        (error) => tell(errorMessage(error), true),
                    ),
            },
            {
                id: 'sheet-title',
                label: 'Title block',
                icon: 'title_block',
                hidden: inspecting,
                onclick: () =>
                    runSafely(
                        () => sheets.title(),
                        (error) => tell(errorMessage(error), true),
                    ),
            },
        ],
    });
    snapController.setSnap('All');
    element('grid').checked = true;
    new ResizeObserver(viewport.resize).observe(canvas);
    bindSplitters();
    refresh();
    commands.updateTool();

    const getViewport = () => ({ zoom: viewport.zoom, ox: viewport.ox, oy: viewport.oy });
    const drawing = {
        getViewport,
        /** @param {Record<string, unknown>} action */
        applyAgentAction: (action: Record<string, unknown>) => {
            const result = applyAgentAction(action, store, entities);
            viewport.fit(store.entities());
            refresh();
            return result;
        },
        receiveProperties,
        finishMacro: () => {
            if (macro.editing()) macroActions.finish();
        },
        getDocument: () => clone(store.document),
        getEditableFile: io.editableFile,
        setNativeDrawing: (
            /** @type {Parameters<typeof nativeView.configure>[0]} */ resources: Parameters<
                typeof nativeView.configure
            >[0],
        ) => nativeView.configure(resources),
        isDirty: () => store.dirty,
        markSaved: store.markSaved,
        markUnsaved: store.markUnsaved,
        newDrawing,
        sheets,
        applyDefaults,
        getSelection: () => [...store.selection],
        getRevision: () => store.revision,
        getViewState: (includeHistory = true) => ({
            selection: [...store.selection],
            view: getViewport(),
            tool: session.mode,
            grid: element('grid').checked,
            gridStep: element('gridStep').value,
            displayUnit: measurements.displayUnit,
            snap: snapController.getSnapKinds(),
            snapVersion: 2,
            layer: layersPanel.getActiveLayer(),
            ...(includeHistory && { history: store.getHistoryState() }),
        }),
        /** @param {unknown} value */
        restoreViewState: (value: unknown) => {
            if (!value || typeof value !== 'object') return;
            const state = value as Record<string, unknown>;
            if (Array.isArray(state.selection)) {
                const selection = state.selection.filter((id) => {
                    const entity = typeof id === 'number' && Number.isSafeInteger(id) ? store.find(id) : undefined;
                    return entity && store.visible(entity);
                });
                store.setSelection(selection);
            }
            if (typeof state.displayUnit === 'string' && isDisplayUnit(state.displayUnit)) {
                element('drawing-units').value = state.displayUnit;
                measurements.setDisplayUnit(state.displayUnit);
            }
            if (
                typeof state.gridStep === 'string' &&
                Number.isFinite(Number(state.gridStep)) &&
                Number(state.gridStep) > 0
            )
                element('gridStep').value = state.gridStep;
            if (typeof state.grid === 'boolean') element('grid').checked = state.grid;
            if (Array.isArray(state.snap) && state.snap.every((kind) => typeof kind === 'string'))
                snapController.setSnapKinds(state.snap, state.snapVersion !== 2);
            if (typeof state.layer === 'string' && Object.hasOwn(store.document.layers, state.layer))
                layersPanel.setActiveLayer(state.layer);
            if (state.view && typeof state.view === 'object') {
                const view = state.view as Record<string, unknown>;
                if (typeof view.zoom === 'number' && typeof view.ox === 'number' && typeof view.oy === 'number')
                    viewport.setView({ zoom: view.zoom, ox: view.ox, oy: view.oy });
            }
            if (
                typeof state.tool === 'string' &&
                state.tool !== 'Delete' &&
                state.tool !== 'Join' &&
                (state.tool === 'Select' ||
                    TOOL_GROUPS.some(([, items]) => items.some(([name]) => name === state.tool)))
            ) {
                try {
                    if (session.mode !== state.tool) commands.activate(state.tool);
                } catch {
                    /* A restored draft may refer to a command that is no longer available. */
                }
            }
            store.restoreHistoryState(state.history);
            refresh();
            render();
            commands.updateTool();
        },
        load: io.load,
        exportDXF: io.exportDxf,
        openDXF: (/** @type {string} */ text: string) => {
            const next = sheets.decorate(text);
            io.openDxf(next);
            if (next !== text) store.markUnsaved();
        },
        openJSON: io.openJson,
        inspect: inspector.inspectDocument,
        worldToScreen: viewport.screen,
        screenToWorld: viewport.world,
    };
    return drawing;
}
