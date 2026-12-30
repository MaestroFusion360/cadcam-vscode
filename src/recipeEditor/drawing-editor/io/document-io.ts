import { layout } from '../sheets/dxf-layout.js';
import { annotationApp } from '../document/annotation-data.js';
import { required } from '../document/required.js';
import type { DrawingStore, DxfReader, DxfWriter, EntityGeometry, NativeView, Viewport } from '../types.js';

type RetainedEntity = import('../types.js').RetainedEntity;

import { Geometry as G } from '../geometry/geometry.js';
import { clone } from '../../shared/core/math.js';
import { L, template } from '../i18n.js';
import {
    isModelEntity,
    originalDxfText,
    orderedModelEntities,
    mergeDxfDrawing,
    readDxfDocument,
    tagValue,
} from '../document/dxf-document.js';
import { formats, frameKey } from '../sheets/sheets.js';
import { DEFAULT_LAYER } from '../document/document-store.js';
import { aciColor } from '../geometry/aci-colors.js';
import { validateSymbol } from '../geometry/symbols.js';

const SUPPORTED_KINDS = new Set([
    'xline',
    'point',
    'text',
    'ellipse',
    'spline',
    'dimension',
    'hatch',
    'leader',
    'symbol',
    'block',
]);
const CONTOUR_KINDS = new Set(['line', 'arc', 'circle', 'polyline', 'rectangle']);

/**
 * @param {unknown} layer
 * @returns {layer is { color: string, visible: boolean, locked: boolean }}
 */
function isLayer(layer: unknown): layer is { color: string; visible: boolean; locked: boolean } {
    return (
        !!layer &&
        typeof layer === 'object' &&
        'color' in layer &&
        typeof layer.color === 'string' &&
        /^#[0-9a-f]{6}$/i.test(layer.color) &&
        'visible' in layer &&
        typeof layer.visible === 'boolean' &&
        'locked' in layer &&
        typeof layer.locked === 'boolean'
    );
}

/**
 * @param {unknown} value
 * @returns {value is import('../types.js').DrawingDocument}
 */
function isDocument(value: unknown): value is import('../types.js').DrawingDocument {
    return (
        !!value &&
        (typeof value === 'object' || typeof value === 'function') &&
        'entities' in value &&
        Array.isArray(value.entities) &&
        'layers' in value &&
        !!value.layers &&
        typeof value.layers === 'object' &&
        !Array.isArray(value.layers) &&
        Object.hasOwn(value.layers, '0')
    );
}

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
export function createDocumentIo({
    store,
    entities,
    reader,
    writer,
    nativeView,
    viewport,
    cancel,
    refresh,
}: {
    store: DrawingStore;
    entities: EntityGeometry;
    reader: DxfReader;
    writer: DxfWriter;
    nativeView: NativeView;
    viewport: Viewport;
    cancel: () => void;
    refresh: () => void;
}) {
    /**
     * @param {unknown} value
     * @returns {import('../types.js').DrawingDocument}
     */
    function validate(value: unknown): import('../types.js').DrawingDocument {
        if (!isDocument(value)) throw Error(L('Invalid document'));
        const ids = new Set();
        for (const layer of Object.values(value.layers)) {
            if (!isLayer(layer)) throw Error(L('Invalid layer'));
        }
        /**
         * @param {unknown} p
         * @returns {boolean}
         */
        const point = (p: unknown): boolean => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
        /**
         * @param {import('../types.js').Shape} shape
         */
        const contour = (shape: import('../types.js').Shape) => {
            if (
                !shape ||
                !CONTOUR_KINDS.has(shape.kind) ||
                !Array.isArray(shape.vertices) ||
                shape.vertices.length < 2 ||
                typeof shape.closed !== 'boolean' ||
                !shape.vertices.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
            )
                throw Error(L('Invalid document'));
            if ([...entities.contour(shape).segments()].some((segment) => G.segment_length(segment) < 1e-8))
                throw Error(L('Zero-length geometry'));
        };
        for (const entity of value.entities) {
            if (!entity || !Number.isSafeInteger(entity.id) || entity.id < 1 || ids.has(entity.id))
                throw Error(L('Invalid document'));
            ids.add(entity.id);
            if (
                entity.kind === 'xline' &&
                (!point(entity.p) ||
                    !point(entity.direction) ||
                    Math.abs(Math.hypot(...entity.direction) - 1) > 1e-8 ||
                    (entity.segmentLength !== undefined &&
                        (!Number.isFinite(entity.segmentLength) || entity.segmentLength <= G.TOL)))
            )
                throw Error(L('Invalid document'));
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
            if (
                entity.kind === 'text' &&
                (!point(entity.p) ||
                    typeof entity.text !== 'string' ||
                    !Number.isFinite(entity.height) ||
                    entity.height <= 0)
            )
                throw Error(L('Invalid document'));
            if (entity.kind === 'dimension') {
                if (
                    !['horizontal', 'vertical', 'aligned', 'radius', 'diameter', 'angular'].includes(entity.dim) ||
                    !point(entity.a) ||
                    !point(entity.b) ||
                    !point(entity.p) ||
                    G.dist(entity.a, entity.b) <= G.TOL ||
                    (entity.dim === 'angular' &&
                        (!point(entity.center) ||
                            [entity.a, entity.b, entity.p].some((p) => G.dist(p, entity.center) <= G.TOL)))
                )
                    throw Error(L('Invalid document'));
            }
            if (
                entity.kind === 'leader' &&
                (!Array.isArray(entity.points) ||
                    entity.points.length < (entity.arrowLength === undefined ? 2 : 3) ||
                    !entity.points.every(point) ||
                    typeof entity.text !== 'string' ||
                    !Number.isFinite(entity.height) ||
                    entity.height <= 0)
            )
                throw Error(L('Invalid document'));
            if (entity.kind === 'hatch') {
                if (!Array.isArray(entity.loops) || !entity.loops.length) throw Error(L('Invalid document'));
                for (const loop of entity.loops) {
                    contour(loop);
                    if (!loop.closed) throw Error(L('Invalid document'));
                }
                if (entity.spacing !== undefined && (!Number.isFinite(entity.spacing) || entity.spacing <= 0))
                    throw Error(L('Invalid document'));
            }
            if (entity.kind === 'block') {
                if (
                    !point(entity.p) ||
                    typeof entity.name !== 'string' ||
                    !entity.name.trim() ||
                    !Number.isFinite(entity.scale) ||
                    entity.scale <= G.TOL ||
                    !Array.isArray(entity.members) ||
                    !entity.members.length
                )
                    throw Error(L('Invalid document'));
                const pending = [...entity.members];
                let processed = 0;
                for (let cursor = 0; cursor < pending.length; cursor++) {
                    if (++processed > 100000) throw Error(L('Invalid document'));
                    const member = required(pending[cursor]);
                    if (member.kind === 'block') pending.push(...member.members);
                    if (!Object.hasOwn(value.layers, member.layer)) throw Error(L('Invalid layer'));
                    if ('vertices' in member) contour(member);
                    else if (
                        !['point', 'ellipse', 'spline', 'text', 'hatch', 'block'].includes(member.kind) ||
                        !entities.bounds(member).every(Number.isFinite)
                    )
                        throw Error(L('Invalid document'));
                }
            }
            if (entity.kind === 'symbol') {
                if (!point(entity.p)) throw Error(L('Invalid document'));
                validateSymbol(entity);
            }
            if (CONTOUR_KINDS.has(entity.kind)) contour(entity);
            else if (!SUPPORTED_KINDS.has(entity.kind)) throw Error(template('Unsupported entity {0}', entity.kind));
            if (!Object.hasOwn(value.layers, entity.layer)) throw Error(L('Invalid layer'));
            // Exercise the same geometry used by fitting before replacing the store.
            if (!entities.bounds(entity).every(Number.isFinite)) throw Error(L('Invalid document'));
        }
        return value;
    }

    function fit() {
        const sheet = store.references().find((r) => r.frame && store.visible(r));
        if (sheet?.frame) return viewport.fitPage(sheet.frame.size);
        viewport.fit(
            [...store.entities(), ...store.references()].filter(
                (entity) => entity.kind !== 'xline' && store.visible(entity),
            ),
        );
    }

    /**
     * @param {unknown} value
     * @param {import('../types.js').ImportedDrawing} [drawing]
     */
    function load(value: unknown, drawing?: import('../types.js').ImportedDrawing) {
        const document = validate(value);
        const previous = store.imported;
        const { zoom, ox, oy } = viewport;
        try {
            store.load(document, drawing, () => {
                nativeView.open(drawing);
                refresh();
                fit();
                cancel();
            });
        } catch (error) {
            nativeView.open(previous);
            viewport.setView({ zoom, ox, oy });
            refresh();
            throw error;
        }
    }

    /**
     * @param {string} text
     */
    function parseDxf(text: string) {
        const source = readDxfDocument(text);
        const defaultLayer = { ...DEFAULT_LAYER };
        /** @type {Record<string, import('../types.js').Layer>} */
        const layers: Record<string, import('../types.js').Layer> = Object.assign(Object.create(null), {
            0: defaultLayer,
        });
        for (const { tags } of source.layerTable?.entries ?? []) {
            const name = tagValue(tags, 2)?.trim();
            if (!name) continue;
            const trueColor = tagValue(tags, 420);
            const color = Number(tagValue(tags, 62) ?? 7);
            const flags = Number(tagValue(tags, 70) ?? 0);
            layers[name] = {
                color: trueColor
                    ? '#' + Number(trueColor).toString(16).padStart(6, '0')
                    : Math.abs(color) === 7
                      ? defaultLayer.color
                      : (aciColor(Math.abs(color)) ?? defaultLayer.color),
                visible: color >= 0 && !(flags & 1),
                locked: Boolean(flags & 4),
            };
        }
        /** @type {import('../types.js').DrawingEntity[]} */
        const documentEntities: import('../types.js').DrawingEntity[] = [];
        /** @type {import('../types.js').DrawingReference[]} */
        const references: import('../types.js').DrawingReference[] = [];
        /** @type {RetainedEntity[]} */
        const retained: RetainedEntity[] = [];
        for (const record of orderedModelEntities(source)) {
            const layer = tagValue(record.tags, 8)?.trim() || '0';
            layers[layer] ??= { ...defaultLayer };
            const frame = record.type === 'INSERT' ? frameKey(record.tags) : '';
            const shape = frame
                ? undefined
                : (reader.readWood(source, record) ??
                  reader.readUserBlock(source, record) ??
                  reader.readShape(record, source.textStyles));
            if (shape) {
                documentEntities.push({ ...shape, id: record.id, layer });
            } else {
                retained.push({ layer, type: record.type });
                const reference = reader.referenceDrawing(source, record);
                if (reference && frame && !reference.incomplete) {
                    const format = frame.replace(/2$/, '') as keyof typeof formats;
                    const [w, h] = formats[format];
                    const sx = Number(tagValue(record.tags, 41) ?? 1),
                        sy = Number(tagValue(record.tags, 42) ?? 1);
                    if (
                        sx > 0 &&
                        sy > 0 &&
                        Number.isFinite(sx + sy) &&
                        ![10, 20, 50].some((code) => Number(tagValue(record.tags, code) ?? 0) !== 0)
                    )
                        reference.frame = { id: record.id, size: [w * sx, h * sy] };
                }
                if (reference?.incomplete) required(retained[retained.length - 1]).incomplete = true;
                if (reference?.orderIncomplete) required(retained[retained.length - 1]).orderIncomplete = true;
                if (reference && (reference.paths.length || reference.texts.length))
                    references.push({ ...reference, id: record.id });
            }
        }
        const ids = new Map(source.entities.map((record) => [tagValue(record.tags, 5), record.id]));
        for (const entity of documentEntities) {
            if (entity.kind !== 'dimension') continue;
            const binding = entity.annotation?.source_binding;
            if (binding && Array.isArray(binding.handles) && binding.handles.every((key) => ids.has(key))) {
                entity.sources = binding.handles.map((key, i) => ({
                    id: required(ids.get(key)),
                    index: binding.indices?.[i] ?? 0,
                }));
            }
        }
        const modelOrder = orderedModelEntities(source).map((record) => record.id);
        const physical = source.entities.filter(isModelEntity).map((record) => record.id);
        const drawOrder =
            retained.length === references.length &&
            !retained.some((r) => r.incomplete || r.orderIncomplete) &&
            modelOrder.some((id, i) => id !== physical[i])
                ? modelOrder
                : undefined;
        const document = { entities: documentEntities, layers, units: source.units, ...(drawOrder && { drawOrder }) };
        return { source, initial: document, references, retained };
    }

    /** @param {string} text */
    function openDxf(text: string) {
        const drawing = parseDxf(text);
        load(clone(drawing.initial), drawing);
    }

    // A title edit in a frame BLOCK leaves model entity IDs and the geometry journal intact.
    /** @param {string} text */
    function replaceFrame(text: string) {
        const drawing = parseDxf(text);
        nativeView.open(drawing);
        store.replaceReferences(drawing);
    }

    function exportDxf() {
        const imported = store.imported;
        const text = imported ? mergeDxfDrawing(imported.source, imported.initial, store.document, writer) : writer();
        if (
            !store
                .entities()
                .some(
                    (e) =>
                        e.centerline ||
                        (e.kind === 'hatch' && e.pattern) ||
                        (e.kind === 'symbol' && e.family === 'macro' && e.parameters.tool === 'thread'),
                ) &&
            !Object.keys(store.document.linetypes ?? {}).length
        )
            return text;
        const db = layout(text);
        for (const [name, tags] of Object.entries(store.document.linetypes ?? {}))
            db.symbol('LTYPE', name, [[100, 'AcDbLinetypeTableRecord'], ...tags]);
        db.symbol('APPID', annotationApp, [
            [100, 'AcDbRegAppTableRecord'],
            [2, annotationApp],
            [70, '0'],
        ]);
        db.symbol('LTYPE', 'DASHDOT', [
            [100, 'AcDbLinetypeTableRecord'],
            [2, 'DASHDOT'],
            [70, '0'],
            [3, 'Dash dot'],
            [72, '65'],
            [73, '4'],
            [40, '19.5'],
            [49, '15'],
            [74, '0'],
            [49, '-1.5'],
            [74, '0'],
            [49, '1.5'],
            [74, '0'],
            [49, '-1.5'],
            [74, '0'],
        ]);
        return db.serialize();
    }

    function editableFile(draft = false) {
        return {
            format: 'MiniCAD-JS',
            version: 1,
            ...(store.imported
                ? draft
                    ? { dxf: originalDxfText(store.imported.source), editing: clone(store.document) }
                    : { dxf: exportDxf() }
                : clone(store.document)),
        };
    }

    /**
     * @param {unknown} value
     */
    function openJson(value: unknown) {
        if (
            value &&
            (typeof value === 'object' || typeof value === 'function') &&
            'format' in value &&
            value.format === 'MiniCAD-JS' &&
            'version' in value &&
            value.version === 1 &&
            'dxf' in value &&
            typeof value.dxf === 'string'
        ) {
            if ('editing' in value && value.editing) load(value.editing, parseDxf(value.dxf));
            else openDxf(value.dxf);
        } else load(value);
    }

    return { editableFile, exportDxf, fit, load, openDxf, openJson, replaceFrame };
}
