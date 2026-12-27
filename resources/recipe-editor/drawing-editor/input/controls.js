// @ts-check
/** @import { CommandSession, DocumentIo, DrawingCommands, DrawingStore, EntityGeometry, LayersPanel, Measurements, Pointer, SnapController } from '../types.js' */
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { clone } from '../../js/core/math.js';
import { errorMessage, runSafely } from '../../js/core/errors.js';
import { download } from '../../js/ui/download.js';
import { parseCoordinate } from '../document/coordinate.js';
import { L, template } from '../i18n.js';

const { add, sub, mul } = G;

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
 * @param {Pointer} deps.pointer
 * @param {EntityGeometry} deps.entities
 * @param {() => void} deps.refresh
 * @param {() => void} deps.render
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {() => void} deps.requestNew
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
    pointer,
    entities,
    refresh,
    render,
    tell,
    requestNew,
}) {
    /** @type {ReturnType<DrawingStore["selectedEntities"]> | null} */
    let clipboard = null;
    /** @param {() => void | Promise<void>} action */
    const safely = (action) => runSafely(action, (error) => tell(errorMessage(error), true));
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
    const copySelection = () => {
        clipboard = clone(store.selectedEntities());
        tell(template('Copied {0} entities', clipboard.length));
    };
    const pasteSelection = () =>
        safely(() => {
            const copied = clipboard;
            if (!copied?.length) return;
            const bounds = entities.unionBounds(copied);
            const target = pointer.mouse || [0, 0];
            const delta = sub(target, bounds.slice(0, 2));
            store.change(() => {
                store.clearSelection();
                copied.forEach((entity) =>
                    store.selection.add(
                        store.put(
                            entities.transform(entity, (point) => add(point, delta)),
                            store.document.layers[entity.layer] ? entity.layer : layersPanel.getActiveLayer(),
                        ).id,
                    ),
                );
            });
        });

    element('export').onclick = () =>
        safely(() => {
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
            });
        });
    element('layerSelect').onchange = ({ target }) => {
        if (target && 'value' in target && typeof target.value === 'string') {
            layersPanel.setActiveLayer(target.value);
            refresh();
        }
    };
    element('assignLayer').onclick = () =>
        safely(() => {
            const layer = layersPanel.getActiveLayer();
            if (store.document.layers[layer]?.locked) throw Error(L('Layer is locked'));
            store.change(() => store.selectedEntities().forEach((entity) => (entity.layer = layer)));
        });
    const gridChanged = () => {
        snap.refreshPointer();
        render();
    };
    element('grid').onchange = element('gridStep').onchange = gridChanged;
    const toggleGrid = () => {
        const grid = element('grid');
        grid.checked = !grid.checked;
        gridChanged();
    };
    element('drawing-units').onchange = ({ target }) => {
        if (target && 'value' in target && typeof target.value === 'string') measurements.setDisplayUnit(target.value);
    };
    element('measure-kind').onchange = () => {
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
        if (!text) {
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
    element('copySel').onclick = copySelection;
    element('pasteSel').onclick = pasteSelection;

    return {
        clearSelection,
        copySelection,
        hasClipboard: () => Boolean(clipboard?.length),
        pasteSelection,
        selectAll,
        toggleGrid,
    };
}
