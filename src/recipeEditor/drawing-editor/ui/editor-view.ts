import type { AnnotationDialogs, DrawingStore, EntityGeometry, LayersPanel, Measurements } from '../types.js';
import { errorMessage } from '../../shared/core/errors.js';
import { Geometry as G } from '../geometry/geometry.js';
import { element } from '../../shared/core/dom.js';
import { clone } from '../../shared/core/math.js';
import { L, template } from '../i18n.js';
import { DISPLAY_MILLIMETERS, fieldValue, formatNumber } from '../document/units.js';
import { dimensionParts, dimensionStyleValues } from '../geometry/dimension.js';

type DimensionStyleTarget = {
    id?: number | string;
    height?: number;
    arrowSize?: number;
    arrowWidth?: number;
    extensionOffset?: number;
    extensionOvershoot?: number;
    textGap?: number;
    decimals?: number;
    trimZeros?: boolean;
};
type DimensionLengthKey = 'height' | 'arrowSize' | 'arrowWidth' | 'extensionOffset' | 'extensionOvershoot' | 'textGap';

/**
 * @param {HTMLElement} panel
 * @param {DimensionStyleTarget} entity
 * @param {boolean} disabled
 * @param {Measurements} measurements
 * @param {(change: () => void) => void} commit
 * @param {(text: string, error?: boolean) => void} tell
 */
export function addDimensionStyle(
    panel: HTMLElement,
    entity: DimensionStyleTarget,
    disabled: boolean,
    measurements: Measurements,
    commit: (change: () => void) => void,
    tell: (text: string, error?: boolean) => void,
) {
    const style = dimensionStyleValues(entity);
    const heading = document.createElement('div');
    heading.className = 'toolTitle';
    heading.textContent = L('Dimension style');
    panel.append(heading);
    const grid = document.createElement('div');
    grid.className = 'dimension-property-grid';
    /**
     * @param {string} label
     * @param {DimensionLengthKey} key
     * @param {number} value
     * @param {boolean} [allowZero]
     */
    const length = (label: string, key: DimensionLengthKey, value: number, allowZero: boolean = false) => {
        const id = `dimension-${entity.id}-${key}`;
        const caption = document.createElement('label');
        caption.textContent = `${L(label)} (${measurements.displayUnit})`;
        caption.htmlFor = id;
        const input = document.createElement('input');
        input.id = id;
        input.type = 'number';
        input.min = allowZero ? '0' : String(fieldValue(0.001 / DISPLAY_MILLIMETERS[measurements.displayUnit]));
        input.required = true;
        input.step = 'any';
        input.disabled = disabled;
        input.value = formatNumber(value * measurements.factor());
        input.title = L(label);
        input.onchange = () => {
            const parsed = Number(input.value);
            if (!Number.isFinite(parsed) || parsed < 0 || (!allowZero && parsed === 0)) {
                tell(L('Use a positive dimension style value'), true);
                input.value = formatNumber(value * measurements.factor());
                return;
            }
            try {
                commit(() => {
                    entity[key] = parsed / measurements.factor();
                });
            } catch (error) {
                tell(errorMessage(error), true);
                input.value = formatNumber(value * measurements.factor());
            }
        };
        grid.append(caption, input);
    };
    length('Text height', 'height', style.height);
    length('Arrow size', 'arrowSize', style.arrowSize);
    length('Arrow width', 'arrowWidth', style.arrowWidth);
    length('Extension offset', 'extensionOffset', style.extensionOffset, true);
    length('Extension beyond', 'extensionOvershoot', style.extensionOvershoot, true);
    length('Text gap', 'textGap', style.textGap, true);
    const caption = document.createElement('label');
    caption.textContent = L('Precision');
    const decimalsId = `dimension-${entity.id}-decimals`;
    caption.htmlFor = decimalsId;
    const decimals = document.createElement('input');
    decimals.id = decimalsId;
    decimals.type = 'number';
    decimals.min = '0';
    decimals.max = '8';
    decimals.required = true;
    decimals.step = '1';
    decimals.disabled = disabled;
    decimals.value = String(style.decimals);
    decimals.title = L('Precision');
    decimals.onchange = () => {
        const parsed = Number(decimals.value);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 8) {
            tell(L('Use 0 to 8 decimal places'), true);
            decimals.value = String(style.decimals);
            return;
        }
        try {
            commit(() => {
                entity.decimals = parsed;
            });
        } catch (error) {
            tell(errorMessage(error), true);
            decimals.value = String(style.decimals);
        }
    };
    if (entity.id !== 'dialog') grid.append(caption, decimals);
    const zeros = document.createElement('label');
    zeros.className = 'dimension-property-check';
    const zerosInput = document.createElement('input');
    zerosInput.type = 'checkbox';
    zerosInput.disabled = disabled;
    zerosInput.checked = style.trimZeros;
    zerosInput.onchange = () => {
        try {
            commit(() => {
                entity.trimZeros = zerosInput.checked;
            });
        } catch (error) {
            tell(errorMessage(error), true);
            zerosInput.checked = style.trimZeros;
        }
    };
    const zerosLabel = document.createElement('span');
    zerosLabel.textContent = L('Suppress trailing zeros');
    zeros.append(zerosInput, zerosLabel);
    grid.append(zeros);
    panel.append(grid);
}

// Renders the selection counter, history controls and property editor.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {EntityGeometry} deps.entities
 * @param {Measurements} deps.measurements
 * @param {LayersPanel} deps.layersPanel
 * @param {boolean} deps.inspecting
 * @param {AnnotationDialogs["openSymbol"]} deps.openSymbol
 * @param {AnnotationDialogs["openText"]} deps.openText
 * @param {AnnotationDialogs["openTolerance"]} deps.openTolerance
 * @param {(entity:import('../types.js').DrawingEntity & import('../types.js').HatchShape)=>void} [deps.openHatch]
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {() => void} deps.render
 */
export function createEditorView({
    store,
    entities,
    measurements,
    layersPanel,
    inspecting,
    openSymbol,
    openText,
    openTolerance,
    openHatch,
    tell,
    render,
}: {
    store: DrawingStore;
    entities: EntityGeometry;
    measurements: Measurements;
    layersPanel: LayersPanel;
    inspecting: boolean;
    openSymbol: AnnotationDialogs['openSymbol'];
    openText: AnnotationDialogs['openText'];
    openTolerance: AnnotationDialogs['openTolerance'];
    openHatch?: (entity: import('../types.js').DrawingEntity & import('../types.js').HatchShape) => void;
    tell: (text: string, error?: boolean) => void;
    render: () => void;
}) {
    /**
     * A layer selector for one or more editable entities. The live document is
     * consulted again on change, so the control is not tied to a stale entity
     * object after a previous edit or history restore.
     * @param {HTMLElement} panel
     * @param {import('../types.js').DrawingEntity[]} entities
     * @param {boolean} disabled
     */
    function addLayerField(panel: HTMLElement, entities: import('../types.js').DrawingEntity[], disabled: boolean) {
        if (!entities.length) return;
        const layerField = document.createElement('label');
        layerField.className = 'property-layer';
        layerField.textContent = L('Layer');
        const layers = document.createElement('select');
        layers.disabled = disabled;
        for (const [name, layer] of Object.entries(store.document.layers)) {
            const option = document.createElement('option');
            option.value = option.textContent = name;
            option.disabled = layer.locked || !layer.visible;
            layers.append(option);
        }
        const common = new Set(entities.map((entity) => entity.layer));
        if (common.size > 1) {
            const mixed = document.createElement('option');
            mixed.value = '';
            mixed.textContent = L('Mixed');
            layers.append(mixed);
            layers.value = '';
        } else {
            layers.value = entities[0].layer;
        }
        const assign = () => {
            const layer = layers.value;
            const target = layer ? store.document.layers[layer] : undefined;
            if (!layer) return;
            if (!target || target.locked || !target.visible) {
                tell(L('Choose a visible, unlocked drawing layer'), true);
                layers.value = common.size > 1 ? '' : (entities[0].layer ?? '');
                return;
            }
            const ids = entities.map((entity) => entity.id);
            if (ids.every((id) => store.find(id)?.layer === layer)) return;
            try {
                store.change(() => {
                    for (const id of ids) {
                        const entity = store.find(id);
                        if (!entity || !store.editable(entity)) throw Error(L('Layer is locked'));
                        entity.layer = layer;
                    }
                }, ids);
            } catch (error) {
                tell(errorMessage(error), true);
                layers.value = common.size > 1 ? '' : (entities[0].layer ?? '');
            }
        };
        layers.oninput = assign;
        layers.onchange = assign;
        layerField.append(layers);
        panel.append(layerField);
    }

    /** @param {HTMLElement} panel @param {import('../types.js').DrawingEntity} entity @param {boolean} disabled */
    function addLineType(panel: HTMLElement, entity: import('../types.js').DrawingEntity, disabled: boolean) {
        const label = document.createElement('label');
        label.title = L('Construction line (XLINE)');
        const infinite = document.createElement('input');
        infinite.id = 'property-infinite';
        infinite.type = 'checkbox';
        infinite.checked = entity.kind === 'xline';
        infinite.disabled = disabled;
        label.append(infinite, ' XLINE');
        panel.append(label);

        // A native DXF XLINE has no finite extent. Ask for a length only
        // when there is no previous segment to restore.
        const lengthField = document.createElement('label');
        lengthField.className = 'property-layer';
        lengthField.hidden = true;
        lengthField.textContent = L('Length') + ' (' + measurements.displayUnit + ')';
        const length = document.createElement('input');
        length.type = 'number';
        length.id = 'property-segment-length';
        length.step = 'any';
        length.min = '0';
        lengthField.append(length);
        panel.append(lengthField);

        function convert() {
            if (disabled || !store.editable(entity)) return;
            const index = store.entities().indexOf(entity);
            if (index < 0) return;
            lengthField.hidden = true;
            if (infinite.checked === (entity.kind === 'xline')) return;
            const { id, layer } = entity;
            try {
                const shape = entities.convertLine(entity, Number(length.value) / measurements.factor());
                store.change(() => {
                    store.entities()[index] = {
                        ...shape,
                        id,
                        layer,
                        attributeSourceId: entity.attributeSourceId,
                        attributeSnapshot: entity.attributeSnapshot,
                    };
                }, [id]);
            } catch (error) {
                infinite.checked = entity.kind === 'xline';
                tell(errorMessage(error), true);
            }
        }
        infinite.onchange = () => {
            if (!infinite.checked && entity.kind === 'xline' && entity.segmentLength === undefined) {
                lengthField.hidden = false;
                length.focus();
                return;
            }
            convert();
        };
        length.onchange = convert;
    }

    function renderProperties() {
        const panel = element('properties');
        panel.replaceChildren();
        const selection = store.selectedEntities();
        if (selection.length !== 1) {
            const hint = document.createElement('div');
            hint.className = 'hint';
            if (selection.length) addLayerField(panel, selection, inspecting);
            hint.textContent = selection.length
                ? L('Multiple entities selected')
                : L('Select one entity to edit its properties');
            panel.append(hint);
            return;
        }
        const entity = selection[0];
        const title = document.createElement('div');
        title.textContent = L(entity.kind).toUpperCase() + ' #' + entity.id;
        panel.append(title);
        const disabled = inspecting || !store.editable(entity);
        addLayerField(panel, [entity], disabled);
        if (
            entity.kind === 'xline' ||
            (entity.kind === 'line' && !entity.closed && entity.vertices.length === 2 && !entity.vertices[0][2])
        )
            addLineType(panel, entity, disabled);
        if (entity.vertices) {
            const originalVertices = entity.vertices;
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
            const headings = document.createElement('div');
            headings.className = 'propRow property-headings';
            for (const name of ['', 'X', 'Y', 'Bulge']) {
                const cell = document.createElement('span');
                cell.textContent = name && L(name);
                headings.append(cell);
            }
            panel.append(headings);
            entity.vertices.forEach((vertex, index) => {
                const row = document.createElement('div');
                row.className = 'propRow';
                const label = document.createElement('span');
                label.textContent = L('V') + (index + 1);
                row.append(label);
                vertex.forEach((value, axis) => {
                    const input = document.createElement('input');
                    input.type = 'number';
                    input.disabled = disabled;
                    input.step = 'any';
                    input.value = axis === 2 ? formatNumber(value) : measurements.lengthText(value);
                    input.title = L(['X', 'Y', 'Bulge'][axis]);
                    input.setAttribute('aria-label', label.textContent + ' ' + input.title);
                    const previous = input.value;
                    input.onchange = () => {
                        try {
                            store.change(() => {
                                if (!input.value.trim() || !Number.isFinite(Number(input.value)))
                                    throw Error(L('Enter a value.'));
                                const vertices = clone(originalVertices);
                                vertices[index][axis] = Number(input.value) / (axis === 2 ? 1 : measurements.factor());
                                const updated = new G.Contour(vertices, entity.closed);
                                if ([...updated.segments()].some((segment) => G.segment_length(segment) < 1e-6))
                                    throw Error(L('Zero-length segment'));
                                let kind = entity.kind;
                                if (kind === 'circle') kind = 'polyline';
                                if (kind === 'line' || kind === 'arc')
                                    kind = entities.segmentEntity([...updated.segments()][0]).kind;
                                Object.assign(entity, entities.contourEntity(updated), { kind });
                            }, [entity.id]);
                        } catch (error) {
                            input.value = previous;
                            tell(errorMessage(error), true);
                        }
                    };
                    row.append(input);
                });
                panel.append(row);
            });
        }
        if (entity.kind === 'text' || entity.kind === 'xline') {
            const prefix = entity.kind + '-position-';
            const row = document.createElement('div');
            row.className = 'dimension-property-grid';
            entity.p.forEach((value, axis) => {
                const label = document.createElement('label');
                label.textContent = (axis ? 'Y' : 'X') + ' (' + measurements.displayUnit + ')';
                const input = document.createElement('input');
                input.id = label.htmlFor = prefix + axis;
                input.type = 'number';
                input.step = 'any';
                input.disabled = disabled || entity.kind === 'xline';
                input.value = measurements.lengthText(value);
                input.onchange = () => {
                    if (!input.value.trim() || !Number.isFinite(Number(input.value))) {
                        input.value = measurements.lengthText(value);
                        return;
                    }
                    store.change(() => (entity.p[axis] = Number(input.value) / measurements.factor()), [entity.id]);
                };
                row.append(label, input);
            });
            const angle = document.createElement('input');
            angle.type = 'number';
            angle.step = 'any';
            angle.disabled = disabled;
            const radians =
                entity.kind === 'xline' ? Math.atan2(entity.direction[1], entity.direction[0]) : (entity.angle ?? 0);
            angle.value = formatNumber(G.degrees(radians));
            angle.onchange = () => {
                if (!Number.isFinite(angle.valueAsNumber)) return;
                const next = G.radians(angle.valueAsNumber);
                store.change(() => {
                    if (entity.kind === 'xline') entity.direction = [Math.cos(next), Math.sin(next)];
                    else entity.angle = next;
                }, [entity.id]);
            };
            const caption = document.createElement('label');
            caption.textContent = L('Rotation (\u00b0)');
            caption.htmlFor = angle.id = prefix + 'angle';
            row.append(caption, angle);
            panel.append(row);
        }
        if (entity.kind === 'text' || entity.kind === 'leader') {
            const button = document.createElement('button');
            button.disabled = disabled;
            button.textContent = L(entity.kind === 'leader' ? 'Edit leader' : 'Edit text');
            button.onclick = () => openText(entity);
            panel.append(button);
        }
        if (entity.kind === 'symbol') {
            const button = document.createElement('button');
            button.id = 'edit-annotation';
            button.disabled = disabled;
            button.textContent = L('Edit annotation');
            button.onclick = () => openSymbol(entity);
            panel.append(button);
        }
        if (entity.kind === 'hatch' && openHatch) {
            const button = document.createElement('button');
            button.disabled = disabled;
            button.textContent = L('Choose hatch attributes');
            button.onclick = () => openHatch(entity);
            panel.append(button);
        }
        if (entity.kind === 'dimension') {
            const override = document.createElement('div');
            override.textContent = dimensionParts(entity).text.text;
            panel.append(override);
            const button = document.createElement('button');
            button.disabled = disabled;
            button.textContent = L('Edit dimension');
            button.onclick = () => openTolerance(entity);
            panel.append(button);
            addDimensionStyle(
                panel,
                entity,
                disabled,
                measurements,
                (change) => store.change(change, [entity.id]),
                tell,
            );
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
