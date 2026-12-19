// @ts-check
/** @import { DrawingStore, DxfReader, DxfWriter, EntityGeometry, NativeView, Viewport } from '../types.js' */

/** @typedef {import('../types.js').RetainedEntity} RetainedEntity */

import { Geometry as G } from '../geometry/geometry.js';
import { clone } from '../../js/core/math.js';
import { L, template } from '../i18n.js';
import { isModelEntity, mergeDxfDrawing, readDxfDocument, tagValue } from '../document/dxf-document.js';
import { DEFAULT_LAYER } from '../document/document-store.js';

const LAYER_COLORS = ['#e4e6eb', '#e65353', '#e6cc53', '#57d676', '#5ad5d5', '#557de6', '#cc64d5'];
const SUPPORTED_KINDS = new Set(['point', 'text', 'ellipse', 'spline', 'dimension', 'hatch', 'leader']);

// Opens, validates and exports drawing documents. The store keeps the editable
// state; this module owns the file formats and the source DXF bookkeeping.
/**
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {EntityGeometry} deps.entities
 * @param {DxfReader} deps.reader
 * @param {DxfWriter} deps.writer
 * @param {NativeView} deps.nativeView
 * @param {Viewport} deps.viewport
 * @param {() => void} deps.cancel
 * @param {() => void} deps.refresh
 */
export function createDocumentIo({ store, entities, reader, writer, nativeView, viewport, cancel, refresh }) {
    function validate(value) {
        if (
            !value ||
            !Array.isArray(value.entities) ||
            !value.layers ||
            typeof value.layers !== 'object' ||
            Array.isArray(value.layers) ||
            !Object.hasOwn(value.layers, '0')
        )
            throw Error(L('Invalid document'));
        const ids = new Set();
        for (const layer of Object.values(value.layers)) {
            if (
                !layer ||
                typeof layer !== 'object' ||
                !/^#[0-9a-f]{6}$/i.test(layer.color) ||
                typeof layer.visible !== 'boolean' ||
                typeof layer.locked !== 'boolean'
            )
                throw Error(L('Invalid layer'));
        }
        const point = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
        for (const entity of value.entities) {
            if (!entity || !Number.isSafeInteger(entity.id) || entity.id < 1 || ids.has(entity.id))
                throw Error(L('Invalid document'));
            ids.add(entity.id);
            if (entity.kind === 'point' && !point(entity.p)) throw Error(L('Invalid document'));
            if (
                entity.kind === 'ellipse' &&
                (!point(entity.center) ||
                    !point(entity.major) ||
                    Math.hypot(...entity.major) <= G.TOL ||
                    !(entity.ratio > 0 && entity.ratio <= 1))
            )
                throw Error(L('Invalid document'));
            if (
                entity.kind === 'spline' &&
                (!Array.isArray(entity.points) || entity.points.length < 4 || !entity.points.every(point))
            )
                throw Error(L('Invalid document'));
            if (entity.kind === 'text' && (!point(entity.p) || !Number.isFinite(entity.height) || entity.height <= 0))
                throw Error(L('Invalid document'));
            if (entity.vertices) {
                const shape = entities.contour(entity);
                if ([...shape.segments()].some((segment) => G.segment_length(segment) < 1e-8))
                    throw Error(L('Zero-length geometry'));
            } else if (!SUPPORTED_KINDS.has(entity.kind)) throw Error(template('Unsupported entity {0}', entity.kind));
            if (!Object.hasOwn(value.layers, entity.layer)) throw Error(L('Invalid layer'));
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
        /** @type {RetainedEntity[]} */
        const retained = [];
        for (const record of source.entities.filter(isModelEntity)) {
            const layer = tagValue(record.tags, 8)?.trim() || '0';
            layers[layer] ??= { ...defaultLayer };
            const shape = reader.readShape(record, source.textStyles);
            if (shape) {
                documentEntities.push({ ...shape, id: record.id, layer });
            } else {
                retained.push({ layer, type: record.type });
                const reference = reader.referenceDrawing(source, record);
                if (reference?.incomplete) retained.at(-1).incomplete = true;
                if (reference && (reference.paths.length || reference.texts.length)) references.push(reference);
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
