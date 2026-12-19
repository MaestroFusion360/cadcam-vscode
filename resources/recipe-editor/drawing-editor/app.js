// @ts-check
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
import { TOOL_GROUPS } from './commands/catalog.js';
import { createDxfWriter } from './io/dxf-writer.js';
import { createDxfReader } from './io/dxf-reader.js';
import { createDocumentIo } from './io/document-io.js';
import { createToolbar } from './ui/toolbar.js';
import { createToolPanel } from './ui/tool-panel.js';
import { createLayersPanel } from './ui/layers-panel.js';
import { createEditorView } from './ui/editor-view.js';
import { createInspector } from './document/inspect.js';
import { createCanvasContextMenu } from './ui/context-menu.js';
import { bindSplitters } from './ui/splitters.js';
import { bindCanvas } from './input/canvas.js';
import { bindKeyboard } from './input/keyboard.js';
import { bindEditorControls } from './input/controls.js';
import { renderDrawingHeaderTools } from '../js/ui/header-toolbar.js';
import { L } from './i18n.js';

// Composition root: builds the drawing editor services, wires their callbacks
// and exposes the small API used by the VS Code adapter and the tests.
/** @param {{ inspecting?: boolean, onNew?: () => void }} options */
export function initializeDrawing({ inspecting = false, onNew } = {}) {
    const canvas = element('canvas');
    const context = canvas.getContext('2d');
    const nativeView = createNativeDrawingView(element('native-drawing'), () => render());
    const tell = (text, bad = false) => setStatus(text, bad ? 'error' : '');

    let render = () => {};
    let refresh = () => {};
    let invalidateSnap = () => {};
    let commands;
    let snapController;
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
        onChange: () => refresh(),
        onInvalidate: () => invalidateSnap(),
        onRestore: () => commands.cancel(),
    });
    const viewport = createViewport({
        canvas,
        context,
        unionBounds: entities.unionBounds,
        onChange: () => render(),
    });
    const renderer = createRenderer({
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
    });
    const inputs = createCommandInputs({ measurements, session, entities });
    const finish = (text) => commands.finish(text);
    const transforms = createTransformCommands({ store, session, inputs, entities, finish });
    const arrays = createArrayCommands({
        store,
        session,
        inputs,
        measurements,
        entities,
        finish,
        cancel: () => commands.cancel(),
    });
    const editing = createEditingCommands({
        store,
        session,
        inputs,
        measurements,
        entities,
        getActiveLayer: layersPanel.getActiveLayer,
        finish,
    });
    const annotations = createAnnotationDialogs({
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
        openText: annotations.openText,
        openTolerance: annotations.openTolerance,
        tell,
        render: () => render(),
    });
    refresh = editorView.refresh;
    const toolbar = createToolbar({
        groups: TOOL_GROUPS,
        onActivate: (command) =>
            runSafely(
                () => commands.activate(command),
                (error) => tell(errorMessage(error), true),
            ),
        onSnap: (kind) => snapController.setSnap(kind),
    });
    const toolPanel = createToolPanel({ toolbar });
    const hit = (point, onlySegments = false) =>
        entities.hit(point, {
            entities: store.entities(),
            visible: store.visible,
            zoom: viewport.zoom,
            onlySegments,
        });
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
        pointer,
        hit,
        render: () => render(),
        refresh: () => refresh(),
        tell,
        toolPanel,
        getActiveLayer: layersPanel.getActiveLayer,
    });
    renderer.setPreviewPainter(
        createPreviewPainter({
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
        }),
    );
    render = () =>
        renderer.render({
            drag: pointer.drag,
            mouse: pointer.mouse,
            snapPoint: snapController.snapPoint,
        });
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
    const newDrawing = () => io.load({ entities: [], layers: { 0: { ...DEFAULT_LAYER } } });

    annotations.bindDialogs();
    renderDrawingHeaderTools(L);
    bindCanvas({
        canvas,
        viewport,
        store,
        session,
        pointer,
        snap: snapController,
        commands,
        hit,
        entities,
        measurements,
        render: () => render(),
        refresh: () => refresh(),
        tell,
        onContextMenu: (clientX, clientY, worldPoint, additive) =>
            contextMenu?.open(clientX, clientY, worldPoint, additive),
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
        pointer,
        entities,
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
        hasClipboard: controls.hasClipboard,
        copySelection: controls.copySelection,
        pasteSelection: controls.pasteSelection,
        toggleGrid: controls.toggleGrid,
        refresh: () => refresh(),
        tell,
        openText: annotations.openText,
        openTolerance: annotations.openTolerance,
    });
    bindKeyboard({ session, store, commands, setSnap: (kind) => snapController.setSnap(kind), tell });
    toolbar.render();
    snapController.setSnap('All');
    new ResizeObserver(viewport.resize).observe(canvas);
    bindSplitters();
    refresh();
    commands.updateTool();

    const drawing = {
        getDocument: () => clone(store.document),
        getEditableFile: io.editableFile,
        setNativeDrawing: (resources) => nativeView.configure(resources),
        isDirty: () => store.dirty,
        markSaved: store.markSaved,
        newDrawing,
        getSelection: () => [...store.selection],
        load: io.load,
        exportDXF: io.exportDxf,
        openDXF: io.openDxf,
        openJSON: io.openJson,
        inspect: inspector.inspectDocument,
        worldToScreen: viewport.screen,
        screenToWorld: viewport.world,
    };
    return drawing;
}
