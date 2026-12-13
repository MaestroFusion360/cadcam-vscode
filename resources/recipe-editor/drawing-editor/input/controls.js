import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { clone } from '../../js/core/math.js';
import { runSafely } from '../../js/core/errors.js';
import { download } from '../../js/ui/download.js';
import { parseCoordinate } from '../document/coordinate.js';
import { DEFAULT_LAYER } from '../document/document-store.js';
import { L, template } from '../i18n.js';

const { add, sub, mul } = G;

// Binds the non-canvas controls: file actions, history, layers, parameters and
// clipboard. Command semantics stay in the command controller.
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
}) {
    let clipboard = null;
    const safely = (action) => runSafely(action, (error) => tell(error.message, true));

    element('export').onclick = () =>
        safely(() => {
            download('drawing.dxf', io.exportDxf());
            tell(L('DXF exported'));
        });
    element('new').onclick = () => {
        if (store.dirty && !confirm(L('Discard unsaved changes?'))) return;
        io.load({ entities: [], layers: { 0: { ...DEFAULT_LAYER } } });
    };
    element('undo').onclick = () => store.travel(true);
    element('redo').onclick = () => store.travel(false);
    element('fit').onclick = fit;
    element('all').onclick = () => {
        store.setSelection(
            store
                .entities()
                .filter(store.visible)
                .map((entity) => entity.id),
        );
        refresh();
    };
    element('none').onclick = () => {
        store.clearSelection();
        refresh();
    };
    element('select').onclick = () => commands.activate('Select');
    element('addLayer').onclick = () =>
        safely(() => {
            const name = element('layerName').value.trim();
            if (!name || store.document.layers[name] || /[<>/\\":;?*|=]/.test(name))
                throw Error(L('Enter a unique valid layer name'));
            store.change(() => {
                store.document.layers[name] = { color: '#e4e6eb', visible: true, locked: false };
                layersPanel.setActiveLayer(name);
            });
        });
    element('layerSelect').onchange = (event) => layersPanel.setActiveLayer(event.target.value);
    element('assignLayer').onclick = () =>
        store.change(() => store.selectedEntities().forEach((entity) => (entity.layer = layersPanel.getActiveLayer())));
    element('grid').onchange = element('gridStep').onchange = () => {
        snap.refreshPointer();
        render();
    };
    element('drawing-units').onchange = (event) => measurements.setDisplayUnit(event.target.value);
    element('measure-kind').onchange = () => {
        session.resetPoints();
        tell(commands.promptFor());
        render();
    };
    for (const id of [
        'count',
        'rows',
        'spacing-x',
        'spacing-y',
        'center-x',
        'center-y',
        'sweep',
        'rotate-items',
        'value',
    ])
        element(id).addEventListener('input', render);
    element('apply').onclick = () => commands.complete();
    element('closePoly').onclick = () => commands.complete(true);
    element('coordinate').addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        const text = event.target.value.trim();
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
        commands.pick(coordinate.relative ? add(session.points.at(-1) || [0, 0], point) : point);
        event.target.value = '';
    });
    element('copySel').onclick = () => {
        clipboard = clone(store.selectedEntities());
        tell(template('Copied {0} entities', clipboard.length));
    };
    element('pasteSel').onclick = () =>
        safely(() => {
            if (!clipboard?.length) return;
            const bounds = entities.unionBounds(clipboard);
            const target = pointer.mouse || [0, 0];
            const delta = sub(target, bounds.slice(0, 2));
            store.change(() => {
                store.clearSelection();
                clipboard.forEach((entity) =>
                    store.selection.add(
                        store.put(
                            entities.transform(entity, (point) => add(point, delta)),
                            store.document.layers[entity.layer] ? entity.layer : layersPanel.getActiveLayer(),
                        ).id,
                    ),
                );
            });
        });
}
