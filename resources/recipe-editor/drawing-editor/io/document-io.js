import { Geometry as G } from '../geometry/geometry.js';
import { clone } from '../../js/core/math.js';
import { L, template } from '../i18n.js';
import { isModelEntity, mergeDxfDrawing, readDxfDocument, tagValue } from '../document/dxf-document.js';
import { DEFAULT_LAYER } from '../document/document-store.js';

const LAYER_COLORS = ['#e4e6eb', '#e65353', '#e6cc53', '#57d676', '#5ad5d5', '#557de6', '#cc64d5'];
const SUPPORTED_KINDS = new Set(['point', 'text', 'ellipse', 'spline', 'dimension', 'hatch', 'leader']);

// Opens, validates and exports drawing documents. The store keeps the editable
// state; this module owns the file formats and the source DXF bookkeeping.
export function createDocumentIo({ store, entities, reader, writer, nativeView, viewport, cancel, refresh }) {
    function validate(value) {
        if (!value || !Array.isArray(value.entities) || !value.layers) throw Error(L('Invalid document'));
        for (const entity of value.entities) {
            if (entity.vertices) {
                const shape = entities.contour(entity);
                if ([...shape.segments()].some((segment) => G.segment_length(segment) < 1e-8))
                    throw Error(L('Zero-length geometry'));
            } else if (!SUPPORTED_KINDS.has(entity.kind)) throw Error(template('Unsupported entity {0}', entity.kind));
            if (!value.layers[entity.layer]) throw Error(L('Invalid layer'));
        }
    }

    function fit() {
        viewport.fit([...store.entities(), ...store.references()].filter(store.visible));
    }

    function load(value, drawing) {
        validate(value);
        store.load(value, drawing);
        nativeView.open(drawing);
        cancel();
        refresh();
        fit();
    }

    function openDxf(text) {
        const source = readDxfDocument(text);
        const defaultLayer = { ...DEFAULT_LAYER };
        const layers = Object.assign(Object.create(null), { 0: defaultLayer });
        for (const { tags } of source.layerTable?.entries ?? []) {
            const name = tagValue(tags, 2)?.trim();
            if (!name) continue;
            const trueColor = tagValue(tags, 420);
            const color = Number(tagValue(tags, 62) ?? 7);
            const flags = Number(tagValue(tags, 70) ?? 0);
            layers[name] = {
                color: trueColor
                    ? '#' + Number(trueColor).toString(16).padStart(6, '0')
                    : (LAYER_COLORS[Math.abs(color)] ?? defaultLayer.color),
                visible: color >= 0 && !(flags & 1),
                locked: Boolean(flags & 4),
            };
        }
        const documentEntities = [];
        const references = [];
        const retained = [];
        for (const record of source.entities.filter(isModelEntity)) {
            const layer = tagValue(record.tags, 8)?.trim() || '0';
            layers[layer] ??= { ...defaultLayer };
            const shape = reader.readShape(record);
            if (shape) {
                documentEntities.push({ ...shape, id: record.id, layer });
            } else {
                retained.push({ layer, type: record.type });
                const reference = reader.referenceDrawing(source, record);
                if (reference) references.push(reference);
            }
        }
        const document = { entities: documentEntities, layers, units: source.units };
        load(document, { source, initial: clone(document), references, retained });
    }

    function exportDxf() {
        const imported = store.imported;
        return imported ? mergeDxfDrawing(imported.source, imported.initial, store.document, writer) : writer();
    }

    function editableFile() {
        return {
            format: 'MiniCAD-JS',
            version: 1,
            ...(store.imported ? { dxf: exportDxf() } : clone(store.document)),
        };
    }

    function openJson(value) {
        if (value?.format === 'MiniCAD-JS' && value.version === 1 && typeof value.dxf === 'string') openDxf(value.dxf);
        else load(value);
    }

    return { editableFile, exportDxf, fit, load, openDxf, openJson };
}
