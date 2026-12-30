import type {
    CommandSession,
    DocumentIo,
    DrawingCommands,
    DrawingStore,
    LayersPanel,
    Measurements,
    SnapController,
} from '../types.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../shared/core/dom.js';
import { errorMessage, runSafely } from '../../shared/core/errors.js';
import { download } from '../../shared/ui/download.js';
import { parseCoordinate } from '../document/coordinate.js';
import { L } from '../i18n.js';

const { add, mul } = G;

// Binds the non-canvas controls: file actions, history, layers, parameters and
// clipboard. Command semantics stay in the command controller.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {CommandSession} deps.session
 * @param {DrawingCommands} deps.commands
 * @param {DocumentIo} deps.io
 * @param {() => void} deps.fit
 * @param {Measurements} deps.measurements
 * @param {LayersPanel} deps.layersPanel
 * @param {SnapController} deps.snap
 * @param {() => void} deps.refresh
 * @param {() => void} deps.render
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {() => void} deps.requestNew
 * @param {()=>void} [deps.finishMacro]
 */
export function bindEditorControls({
    store,
    session,
    commands,
    io,
    fit,
    measurements,
    layersPanel,
    snap,
    refresh,
    render,
    tell,
    requestNew,
    finishMacro,
}: {
    store: DrawingStore;
    session: CommandSession;
    commands: DrawingCommands;
    io: DocumentIo;
    fit: () => void;
    measurements: Measurements;
    layersPanel: LayersPanel;
    snap: SnapController;
    refresh: () => void;
    render: () => void;
    tell: (text: string, error?: boolean) => void;
    requestNew: () => void;
    finishMacro?: () => void;
}) {
    /** @param {() => void | Promise<void>} action */
    const safely = (action: () => void | Promise<void>) =>
        runSafely(action, (error) => tell(errorMessage(error), true));
    const selectAll = () => {
        store.setSelection(
            store
                .entities()
                .filter(store.visible)
                .map((entity) => entity.id),
        );
        refresh();
    };
    const clearSelection = () => {
        store.clearSelection();
        refresh();
    };

    element('export').onclick = () =>
        safely(() => {
            finishMacro?.();
            download('drawing.dxf', io.exportDxf());
            tell(L('DXF exported'));
        });
    element('new').onclick = () => requestNew();
    element('undo').onclick = () => store.travel(true);
    element('redo').onclick = () => store.travel(false);
    element('fit').onclick = fit;
    element('all').onclick = selectAll;
    element('none').onclick = clearSelection;
    element('select').onclick = () => commands.activate('Select');
    element('addLayer').onclick = () =>
        safely(() => {
            const name = element('layerName').value.trim();
            if (
                !name ||
                Object.keys(store.document.layers).some((layer) => layer.toUpperCase() === name.toUpperCase()) ||
                /[<>/\\":;?*|=]/.test(name)
            )
                throw Error(L('Enter a unique valid layer name'));
            store.change(() => {
                Object.defineProperty(store.document.layers, name, {
                    value: { color: '#e4e6eb', visible: true, locked: false },
                    enumerable: true,
                    writable: true,
                    configurable: true,
                });
                layersPanel.setActiveLayer(name);
            }, []);
        });
    element('assignLayer').onclick = () =>
        safely(() => {
            const layer = layersPanel.getActiveLayer();
            const target = store.document.layers[layer];
            if (!target || target.locked || !target.visible) throw Error(L('Choose a visible, unlocked drawing layer'));
            store.change(() => store.selectedEntities().forEach((entity) => (entity.layer = layer)), store.selection);
        });
    const gridChanged = () => {
        snap.refreshPointer();
        render();
    };
    element('grid').onchange = element('gridStep').onchange = gridChanged;
    element('ortho').onchange = element('polar').onchange = element('polar-step').onchange = gridChanged;
    const toggleGrid = () => {
        const grid = element('grid');
        grid.checked = !grid.checked;
        gridChanged();
    };
    element('drawing-units').onchange = ({ target }) => {
        if (target && 'value' in target && typeof target.value === 'string') measurements.setDisplayUnit(target.value);
    };
    element('measure-kind').onchange = () => {
        session.measurement = undefined;
        session.resetPoints();
        tell(commands.promptFor());
        render();
    };
    for (const id of [
        'infinite',
        'parallel-offset',
        'parallel-both',
        'offset-side',
        'offset-corner',
        'offset-right-distance',
        'count',
        'rows',
        'spacing-x',
        'spacing-y',
        'center-x',
        'center-y',
        'sweep',
        'rotate-items',
        'value',
        'dimension-arrow-size',
        'dimension-arrow-width',
        'dimension-extension-offset',
        'dimension-extension-overshoot',
        'dimension-text-gap',
        'dimension-decimals',
        'dimension-trim-zeros',
    ])
        element(id).addEventListener('input', render);
    element('command-cancel').onclick = () => commands.cancel();
    for (const field of document.querySelectorAll('[id^="macro-"] input, [id^="macro-"] select')) {
        field.addEventListener('input', render);
        field.addEventListener('change', render);
        field.addEventListener('keydown', (event) => {
            if (event instanceof KeyboardEvent && event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                submit();
            }
        });
    }
    for (const control of [element('coordinate'), element('coordinate-y')])
        control.addEventListener('input', () => {
            if (session.draftTarget || session.mode === 'Dimension' || session.mode.endsWith(' dimension')) render();
        });
    element('dimension-projection').addEventListener('change', render);
    element('apply').onclick = submit;
    element('closePoly').onclick = () => commands.complete(true);
    for (const field of [element('coordinate'), element('coordinate-y')])
        field.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            submit();
        });
    function submit() {
        const coordinateField = element('coordinate');
        const y = element('coordinate-y');
        const x = coordinateField.value.trim();
        const text = y.value.trim() ? x + ',' + y.value : x;
        if (y.validity?.badInput) {
            tell(L('Use X,Y or @dX,dY'), true);
            return;
        }
        if (session.draftTarget || !text) {
            commands.complete();
            return;
        }
        const coordinate = parseCoordinate(text);
        if (!coordinate) {
            tell(L('Use X,Y or @dX,dY'), true);
            return;
        }
        const point = mul(coordinate.point, 1 / measurements.factor());
        coordinateField.value = '';
        y.value = '';
        commands.pick(coordinate.relative ? add(session.points.at(-1) || [0, 0], point) : point);
    }
    element('copySel').onclick = () => safely(() => commands.beginClipboard('copy'));
    element('cutSel').onclick = () => safely(() => commands.beginClipboard('cut'));
    element('pasteSel').onclick = () => safely(() => commands.beginClipboard('paste'));

    return {
        clearSelection,
        selectAll,
        toggleGrid,
    };
}
