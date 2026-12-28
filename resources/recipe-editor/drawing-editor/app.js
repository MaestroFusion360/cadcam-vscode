// @ts-check
import { initDraft } from './commands/drafting.js';
import { element, setStatus } from '../js/core/dom.js';
import { clone } from '../js/core/math.js';
import { errorMessage, runSafely } from '../js/core/errors.js';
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
import { createPropertyTransfer } from './document/property-transfer.js';
import { createDxfWriter } from './io/dxf-writer.js';
import { createDxfReader } from './io/dxf-reader.js';
import { createSheetPanel } from './sheets/panel.js';
import { createDocumentIo } from './io/document-io.js';
import { createToolbar } from './ui/toolbar.js';
import { createToolPanel } from './ui/tool-panel.js';
import { createLayersPanel } from './ui/layers-panel.js';
import { createEditorView } from './ui/editor-view.js';
import { createSelectionProperties } from './ui/selection-properties.js';
import { createInspector } from './document/inspect.js';
import { createCanvasContextMenu } from './ui/context-menu.js';
import { bindSplitters } from '../js/ui/splitters.js';
import { bindCanvas } from './input/canvas.js';
import { bindKeyboard } from './input/keyboard.js';
import { bindEditorControls } from './input/controls.js';
import { renderDrawingHeaderTools } from '../js/ui/header-toolbar.js';
import { L } from './i18n.js';
import { isDisplayUnit } from './document/units.js';

// Composition root: builds the drawing editor services, wires their callbacks
// and exposes the small API used by the VS Code adapter and the tests.
/** @param {{ inspecting?: boolean, onNew?: () => void, onChange?: () => void }} options */
export function initializeDrawing({ inspecting = false, onNew, onChange = () => {} } = {}) {
    const canvas = element('canvas');
    const context = canvas.getContext('2d');
    if (!context) throw new Error(L('Drawing canvas is unavailable.'));
    const nativeView = createNativeDrawingView(element('native-drawing'), () => render());
    /** @param {string} text */
    const tell = (text, bad = false) => setStatus(text, bad ? 'error' : '');

    let render = () => {};
    let refresh = () => {};
    /** @type {(entry?: import('./types.js').DrawingHistoryEntry) => void} */
    let invalidateSnap = () => {};
    /** @type {ReturnType<typeof createCommandController>} */
    let commands;
    /** @type {ReturnType<typeof createSnapController>} */
    let snapController;
    /** @type {ReturnType<typeof createCanvasContextMenu> | undefined} */
    let contextMenu;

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
    const finish = (text) => commands.finish(text);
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
    const editing = createEditingCommands({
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
    const hit = (point, onlySegments = false) => {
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
    snapController = createSnapController({
        store,
        session,
        measurements,
        viewport,
        pointer,
        entities,
        render: () => render(),
    });
    invalidateSnap = snapController.invalidate;
    commands = createCommandController({
        store,
        session,
        inputs,
        measurements,
        editing,
        transforms,
        arrays,
        annotations,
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
            if (session.mode !== 'Select') return;
            const found = hit(point);
            if (found && store.editable(found.entity)) {
                const entity = found.entity;
                if (entity.kind === 'line' && entity.centerline) {
                    store.setSelection([entity.id]);
                    refresh();
                    element('selection-property-length')?.focus?.();
                    return;
                }
                const action =
                    entity.kind === 'symbol'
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
        requestNew: () => {
            if (onNew) onNew();
            else if (!store.dirty || confirm(L('Discard unsaved changes?'))) newDrawing();
        },
    });
    contextMenu = createCanvasContextMenu({
        store,
        session,
        commands,
        hit,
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
    snapController.setSnapKinds(['Grid', 'Points', 'Centers', 'Midpoints', 'Ends', 'Intersections', 'Nearest']);
    element('grid').checked = true;
    new ResizeObserver(viewport.resize).observe(canvas);
    bindSplitters();
    refresh();
    commands.updateTool();

    const getViewport = () => ({ zoom: viewport.zoom, ox: viewport.ox, oy: viewport.oy });
    const drawing = {
        getViewport,
        getDocument: () => clone(store.document),
        getEditableFile: io.editableFile,
        setNativeDrawing: (/** @type {Parameters<typeof nativeView.configure>[0]} */ resources) =>
            nativeView.configure(resources),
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
            layer: layersPanel.getActiveLayer(),
            ...(includeHistory && { history: store.getHistoryState() }),
        }),
        /** @param {unknown} value */
        restoreViewState: (value) => {
            if (!value || typeof value !== 'object') return;
            const state = /** @type {Record<string, unknown>} */ (value);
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
                snapController.setSnapKinds(state.snap);
            if (typeof state.layer === 'string' && Object.hasOwn(store.document.layers, state.layer))
                layersPanel.setActiveLayer(state.layer);
            if (state.view && typeof state.view === 'object') {
                const view = /** @type {Record<string, unknown>} */ (state.view);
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
        openDXF: (/** @type {string} */ text) => {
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
