// @ts-check
/** @import { AnnotationDialogs, DrawingStore, EntityGeometry, LayersPanel, Measurements } from '../types.js' */
import { errorMessage } from '../../js/core/errors.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../js/core/dom.js';
import { clone } from '../../js/core/math.js';
import { L, template } from '../i18n.js';
import { DISPLAY_MILLIMETERS, fieldValue, formatNumber } from '../document/units.js';

// Renders the selection counter, history controls and property editor.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {EntityGeometry} deps.entities
 * @param {Measurements} deps.measurements
 * @param {LayersPanel} deps.layersPanel
 * @param {boolean} deps.inspecting
 * @param {AnnotationDialogs["openText"]} deps.openText
 * @param {AnnotationDialogs["openTolerance"]} deps.openTolerance
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {() => void} deps.render
 */
export function createEditorView({
    store,
    entities,
    measurements,
    layersPanel,
    inspecting,
    openText,
    openTolerance,
    tell,
    render,
}) {
    function renderProperties() {
        const panel = element('properties');
        panel.replaceChildren();
        const selection = store.selectedEntities();
        if (selection.length !== 1) return;
        const entity = selection[0];
        const title = document.createElement('div');
        title.textContent = L(entity.kind).toUpperCase() + ' #' + entity.id;
        panel.append(title);
        if (entity.vertices) {
            const shape = entities.contour(entity);
            const info = document.createElement('div');
            let text = template('Length {0} {1}', measurements.lengthText(shape.length()), measurements.displayUnit);
            if (shape.closed)
                text +=
                    ' | ' +
                    template(
                        'Area {0} {1}²',
                        measurements.lengthText(Math.abs(shape.signed_area()), 2),
                        measurements.displayUnit,
                    );
            info.textContent = text;
            panel.append(info);
            entity.vertices.forEach((vertex, index) => {
                const row = document.createElement('div');
                row.className = 'propRow';
                const label = document.createElement('span');
                label.textContent = L('V') + (index + 1);
                row.append(label);
                vertex.forEach((value, axis) => {
                    const input = document.createElement('input');
                    input.type = 'number';
                    input.disabled = inspecting;
                    input.step = 'any';
                    input.value = axis === 2 ? formatNumber(value) : measurements.lengthText(value);
                    input.title = L(['X', 'Y', 'Bulge'][axis]);
                    input.onchange = () => {
                        try {
                            store.change(() => {
                                const vertices = clone(entity.vertices);
                                vertices[index][axis] = Number(input.value) / (axis === 2 ? 1 : measurements.factor());
                                const updated = new G.Contour(vertices, entity.closed);
                                if ([...updated.segments()].some((segment) => G.segment_length(segment) < 1e-6))
                                    throw Error(L('Zero-length segment'));
                                let kind = entity.kind;
                                if (kind === 'circle') kind = 'polyline';
                                if (kind === 'line' || kind === 'arc')
                                    kind = entities.segmentEntity([...updated.segments()][0]).kind;
                                Object.assign(entity, entities.contourEntity(updated), { kind });
                            });
                        } catch (error) {
                            tell(errorMessage(error), true);
                        }
                    };
                    row.append(input);
                });
                panel.append(row);
            });
        }
        if (entity.kind === 'text' || entity.kind === 'leader') {
            const button = document.createElement('button');
            button.disabled = inspecting;
            button.textContent = L(entity.kind === 'leader' ? 'Edit leader' : 'Edit text');
            button.onclick = () => openText(entity);
            panel.append(button);
        }
        if (entity.kind === 'hatch') {
            const input = document.createElement('input');
            input.type = 'number';
            input.disabled = inspecting;
            input.min = String(fieldValue(0.01 / DISPLAY_MILLIMETERS[measurements.displayUnit]));
            input.step = 'any';
            input.value = String(fieldValue(entity.spacing * measurements.factor()));
            input.title = L('Hatch spacing');
            input.onchange = () => {
                if (Number(input.value) > 0)
                    store.change(() => (entity.spacing = Number(input.value) / measurements.factor()));
            };
            panel.append(input);
        }
        if (entity.kind === 'dimension') {
            const override = document.createElement('input');
            override.disabled = inspecting;
            override.value = entity.override || '';
            override.placeholder = L('Dimension text override');
            override.onchange = () => store.change(() => (entity.override = override.value));
            panel.append(override);
            const button = document.createElement('button');
            button.disabled = inspecting;
            button.textContent = L('Edit tolerance');
            button.onclick = () => openTolerance(entity);
            panel.append(button);
        }
    }

    function refresh() {
        layersPanel.render();
        element('selection').textContent = template(
            '{0} selected / {1} entities',
            store.selectionCount(),
            store.totalCount(),
        );
        element('undo').disabled = !store.canUndo();
        element('redo').disabled = !store.canRedo();
        renderProperties();
        render();
    }

    return { refresh };
}
