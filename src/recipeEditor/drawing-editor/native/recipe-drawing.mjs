// @ts-check

/** @typedef {import('../../types.js').Point2} Point2 */
/** @typedef {import('../../types.js').Bounds2} Bounds2 */

// The recipe editor owns its view. Reuse the shipped MLightCAD engine, not the
// engineering Preview panel or a second DXF parser. Only the editable planar
// primitives are adapted into the recipe's existing segment representation.
/**
 * @typedef {{x: number, y: number, z?: number}} CadPoint
 * @typedef {{
 *   dxfTypeName?: string,
 *   objectId?: string,
 *   layer?: string,
 *   geometricExtents?: {isEmpty: () => boolean, min: CadPoint, max: CadPoint},
 *   normal?: Required<CadPoint>,
 *   startPoint?: CadPoint,
 *   endPoint?: CadPoint,
 *   center?: CadPoint,
 *   radius?: number,
 *   numberOfVertices?: number,
 *   getPoint3dAt?: (index: number) => CadPoint,
 *   getBulgeAt?: (index: number) => number,
 *   closed?: boolean,
 *   majorAxis?: CadPoint,
 *   majorAxisRadius?: number,
 *   minorAxisRadius?: number,
 *   startAngle?: number,
 *   endAngle?: number
 * }} CadEntity
 *
 * @typedef {{kind: 'line', start: Point2, end: Point2}} LineSegment
 * @typedef {{kind: 'arc', center: Point2, radius: number, startAngle: number, endAngle: number,
 *   counterClockwise: boolean, start: Point2, end: Point2}} ArcSegment
 * @typedef {{kind: 'ellipse', center: Point2, u: Point2, v: Point2, startAngle: number, endAngle: number,
 *   counterClockwise: boolean, start: Point2, end: Point2}} EllipseSegment
 * @typedef {{handle: string, type: string, layer: string, segments: (LineSegment | ArcSegment | EllipseSegment)[],
 *   native: boolean, localEditable: boolean, locked: boolean, closed: boolean, bounds?: Bounds2}} AdaptedEntity
 * @typedef {{handle: string, native?: boolean, modified?: boolean, actionIndex?: number}} NativeEntityState
 * @typedef {{
 *   cadScene: unknown,
 *   activeLayoutView: {
 *     render: (scene: unknown) => void,
 *     setViewOrientation: (orientation: {directionFromTarget: {x: number, y: number, z: number},
 *       up: {x: number, y: number, z: number}}) => void,
 *     internalCamera: {top: number, bottom: number, updateMatrixWorld: (force?: boolean) => void},
 *     flyTo: (target: {x: number, y: number}, zoom: number) => void,
 *   },
 *   waitUntilIdle: () => Promise<void>,
 *   backgroundColor: number,
 *   mode: unknown,
 *   setEntitySceneVisible: (id: unknown, visible: boolean) => boolean,
 *   unhighlight: (ids: unknown[]) => void,
 *   highlight: (ids: unknown[]) => void,
 *   worldToScreen: (point: {x: number, y: number}) => unknown,
 *   pickFromScreen: (screen: unknown, tolerance: number, includeHidden: boolean) => {id: unknown}[],
 * }} CadView
 * @typedef {{
 *   getLayers: () => {name: string, isOn: boolean, isFrozen: boolean, isLocked?: boolean}[],
 *   setLayerFrozen: (name: string, frozen: boolean) => unknown,
 *   setLayerOn: (name: string, on: boolean) => unknown,
 * }} CadLayerStore
 */
const DEG = 180 / Math.PI;
const units = [
    1,
    25.4,
    304.8,
    1609344,
    1,
    10,
    1000,
    1e6,
    25.4e-6,
    0.0254,
    914.4,
    1e-7,
    1e-6,
    0.001,
    100,
    1e4,
    1e5,
    1e12,
    149597870700000,
    9.46e18,
    3.09e19,
    1200000 / 3937,
    100000 / 3937,
    3600000 / 3937,
    6336000000 / 3937,
];
/**
 * @param {CadPoint | undefined} p
 * @param {number} unit
 * @returns {Point2 | undefined}
 */
const xy = (p, unit) => (p && Number.isFinite(p.x) && Number.isFinite(p.y) ? [p.x * unit, p.y * unit] : undefined);
/**
 * @param {CadPoint | undefined} p
 * @returns {boolean}
 */
const inXY = (p) => !!p && (p.z === undefined || p.z === 0);
/**
 * @param {Point2} p
 * @param {Point2} center
 */
const angle = (p, center) => Math.atan2(p[1] - center[1], p[0] - center[0]) * DEG;
/**
 * @param {Point2} start
 * @param {Point2} end
 * @returns {LineSegment}
 */
const line = (start, end) => ({ kind: 'line', start, end });
/**
 * @param {Required<CadPoint> | undefined} normal
 */
const planar = (normal) =>
    !normal || (Math.abs(normal.x) < 1e-9 && Math.abs(normal.y) < 1e-9 && Math.abs(normal.z) > 0.999999);

/**
 * @param {Point2} start
 * @param {Point2} end
 * @param {number} bulge
 * @returns {LineSegment | ArcSegment}
 */
export function bulgeSegment(start, end, bulge) {
    const dx = end[0] - start[0],
        dy = end[1] - start[1];
    const chord = Math.hypot(dx, dy);
    if (!chord || !Number.isFinite(bulge) || Math.abs(bulge) < 1e-12) return line(start, end);
    const offset = (chord * (1 - bulge * bulge)) / (4 * bulge);
    /** @type {Point2} */
    const center = [(start[0] + end[0]) / 2 - (dy / chord) * offset, (start[1] + end[1]) / 2 + (dx / chord) * offset];
    return {
        kind: 'arc',
        center,
        radius: Math.hypot(start[0] - center[0], start[1] - center[1]),
        startAngle: angle(start, center),
        endAngle: angle(end, center),
        counterClockwise: bulge > 0,
        start,
        end,
    };
}

// No group codes or DXF text parsing. Unsupported entity classes remain in
// MLightCAD and are never approximated as editable edges.
/**
 * @param {CadEntity} entity
 * @param {number} [unit]
 * @param {boolean} [locked]
 * @returns {AdaptedEntity}
 */
export function adaptEntity(entity, unit = 1, locked = false) {
    const type = String(entity.dxfTypeName ?? '').toUpperCase();
    const handle = String(entity.objectId ?? '').toUpperCase();
    /** @type {AdaptedEntity} */
    const result = {
        handle,
        type,
        layer: entity.layer || '0',
        segments: [],
        native: true,
        localEditable: false,
        locked,
        closed: false,
    };
    try {
        const box = entity.geometricExtents;
        if (box && !box.isEmpty()) {
            const min = xy(box.min, unit),
                max = xy(box.max, unit);
            if (min && max) result.bounds = [...min, ...max];
        }
    } catch {
        /* Some annotation classes have no geometric extents. */
    }
    try {
        const normal = entity.normal;
        if (!planar(normal)) return result;
        const sign = (normal?.z ?? Number.NaN) < 0 ? -1 : 1;
        if (type === 'LINE') {
            if (!inXY(entity.startPoint) || !inXY(entity.endPoint)) return result;
            const start = xy(entity.startPoint, unit),
                end = xy(entity.endPoint, unit);
            if (start && end) result.segments = [line(start, end)];
        } else if (type === 'CIRCLE' || type === 'ARC') {
            if (!inXY(entity.center) || (type === 'ARC' && (!inXY(entity.startPoint) || !inXY(entity.endPoint))))
                return result;
            const center = xy(entity.center, unit),
                radius = (entity.radius ?? Number.NaN) * unit;
            if (!center || !Number.isFinite(radius) || radius <= 0) return result;
            const full = type === 'CIRCLE';
            /** @type {Point2 | undefined} */
            const start = full ? [center[0] + radius, center[1]] : xy(entity.startPoint, unit);
            const end = full ? start : xy(entity.endPoint, unit);
            if (!start || !end) return result;
            const a = angle(start, center);
            result.segments = [
                {
                    kind: 'arc',
                    center,
                    radius,
                    startAngle: a,
                    endAngle: full ? a + 360 : angle(end, center),
                    counterClockwise: sign > 0,
                    start,
                    end,
                },
            ];
            result.closed = full;
        } else if (type === 'LWPOLYLINE' || type === 'POLYLINE') {
            // getPoint3dAt is the WCS API used by MLightCAD's own dimension tools.
            // Never use raw OCS vertices or invent a segment index for unsupported polylines.
            const count = entity.numberOfVertices;
            const getPoint = entity.getPoint3dAt;
            if (
                typeof count !== 'number' ||
                !Number.isSafeInteger(count) ||
                count < 2 ||
                typeof getPoint !== 'function'
            )
                return result;
            const world = Array.from({ length: count }, (_, i) => getPoint.call(entity, i));
            if (!world.every(inXY)) return result;
            /** @type {Point2[]} */
            const points = [];
            for (const point of world) {
                const mapped = xy(point, unit);
                if (!mapped) return result;
                points.push(mapped);
            }
            /** @type {(LineSegment | ArcSegment)[]} */
            const segments = [];
            for (let i = 0; i < count - (entity.closed ? 0 : 1); i++) {
                segments.push(bulgeSegment(points[i], points[(i + 1) % count], (entity.getBulgeAt?.(i) ?? 0) * sign));
            }
            result.segments = segments;
            result.closed = !!entity.closed;
        } else if (type === 'ELLIPSE') {
            if (!inXY(entity.center) || !inXY(entity.majorAxis)) return result;
            const center = xy(entity.center, unit),
                axis = xy(entity.majorAxis, 1);
            const major = (entity.majorAxisRadius ?? Number.NaN) * unit,
                minor = (entity.minorAxisRadius ?? Number.NaN) * unit;
            if (!center || !axis || !Number.isFinite(major) || !Number.isFinite(minor) || major <= 0 || minor <= 0)
                return result;
            const length = Math.hypot(...axis);
            if (!length) return result;
            /** @type {Point2} */
            const u = [(axis[0] / length) * major, (axis[1] / length) * major];
            /** @type {Point2} */
            const v = [(-axis[1] / length) * minor * sign, (axis[0] / length) * minor * sign];
            const startAngle = (entity.startAngle ?? Number.NaN) * DEG;
            let endAngle = (entity.endAngle ?? Number.NaN) * DEG;
            if (!Number.isFinite(startAngle) || !Number.isFinite(endAngle)) return result;
            if (Math.abs(endAngle - startAngle) < 1e-9) endAngle = startAngle + 360;
            /** @type {(a: number) => Point2} */
            const point = (a) => [
                center[0] + u[0] * Math.cos(a / DEG) + v[0] * Math.sin(a / DEG),
                center[1] + u[1] * Math.cos(a / DEG) + v[1] * Math.sin(a / DEG),
            ];
            result.segments = [
                {
                    kind: 'ellipse',
                    center,
                    u,
                    v,
                    startAngle,
                    endAngle,
                    counterClockwise: true,
                    start: point(startAngle),
                    end: point(endAngle),
                },
            ];
            result.closed = Math.abs(endAngle - startAngle) >= 360 - 1e-9;
        }
        result.localEditable = result.segments.length > 0;
    } catch {
        result.segments = [];
        result.localEditable = false;
    }
    return result;
}

/**
 * @param {string} encoded
 */
function bytes(encoded) {
    const decoded = atob(encoded);
    return Uint8Array.from(decoded, (value) => value.charCodeAt(0)).buffer;
}

/**
 * @param {HTMLElement} host
 * @param {string} uri
 * @param {{background?: number}} [options]
 */
export async function createRecipeDrawing(host, uri, options = {}) {
    const assets = new URL('.', uri);
    /** @param {string} name */
    const font = async (name) => {
        const response = await fetch(new URL(name, assets));
        if (!response.ok) throw new Error(`Font ${name}: ${response.status}`);
        return response.arrayBuffer();
    };
    const [engine, latin, cyrillic] = await Promise.all([
        import(uri),
        font('arimo-latin-400-normal.woff'),
        font('arimo-cyrillic-400-normal.woff'),
    ]);
    engine.AcApSettingManager.instance.apply(
        { isShowCommandLine: false, isShowCoordinate: false, isShowViewCubeCompass: false },
        { persist: false },
    );
    const manager = engine.AcApDocManager.createInstance({
        container: host,
        autoResize: true,
        useMainThreadDraw: true,
        baseUrl: assets.href,
        builtinOpenFileDialog: false,
        disableExport: true,
        notificationCenter: false,
        simpleUi: false,
        webworkerFileUrls: {},
    });
    const fonts = engine.FontManager.instance;
    try {
        engine.AcTrMTextRenderer.getInstance().setMeshGlyphInstancing(false);
        fonts.enableFontCache = false;
        fonts.setDefaultFonts(['arimo-latin', 'arimo-cyrillic']);
        fonts.setSymbolFonts(['arimo-latin']);
        await fonts.cacheFont(latin, 'arimo-latin.woff', ['arial', 'txt']);
        await fonts.cacheFont(cyrillic, 'arimo-cyrillic.woff');
    } catch (error) {
        await manager.destroy();
        throw error;
    }
    /**
     * @param {ArrayBuffer} fontData
     * @param {string} name
     * @param {string[]} aliases
     */
    const cacheFont = (fontData, name, aliases) => fonts.cacheFont(fontData, name, aliases);
    /** @type {CadView | undefined} */
    let view;
    /** @type {CadLayerStore | undefined} */
    let store;
    /** @type {number | undefined} */
    let unit;
    /** @type {Map<string, unknown>} */
    let roots = new Map();
    /** @type {AdaptedEntity[]} */
    let entities = [];
    /** @type {Map<string, {visible: boolean, locked: boolean}>} */
    let layers = new Map();
    /** @type {Set<string>} */
    let loadedDrawingFonts = new Set();
    /** @type {Set<string>} */
    let hidden = new Set();
    /** @type {Set<unknown>} */
    let highlighted = new Set();
    let cameraKey = '';
    let opened = false;
    const redraw = () => {
        if (view) view.activeLayoutView.render(view.cadScene);
    };
    return {
        /**
         * @param {ArrayBuffer | string} data
         */
        async open(data) {
            if (opened) await manager.closeDocument();
            opened = false;
            const color = getComputedStyle(document.body).getPropertyValue('--vscode-editor-background').trim();
            const background =
                options.background ?? (/^#[\da-f]{6}$/i.test(color) ? parseInt(color.slice(1), 16) : 0x1e1e1e);
            // The native layer owns unchanged imported entities. Load the same
            // GOST SHX/LFF fonts as the preview and text dialog before opening
            // the DXF, so imported text keeps its font, width and slant.
            const dxfText = typeof data === 'string' ? data : new TextDecoder().decode(data);
            await engine.loadDrawingFonts(cacheFont, undefined, dxfText.toLowerCase(), loadedDrawingFonts);
            if (
                !(await manager.openDocument('drawing.dxf', typeof data === 'string' ? bytes(data) : data, {
                    mode: engine.AcEdOpenMode.Read,
                    openViewMode: engine.AcApOpenViewMode.Extents,
                    progressiveRendering: false,
                    drawNoPlotLayers: true,
                    sysVars: { modelbkcolor: engine.layoutBackgroundColorFromRgb(background), ucsicon: 0 },
                }))
            )
                throw new Error('MLightCAD could not open the drawing.');
            opened = true;
            view = manager.curView;
            if (!view) throw new Error('MLightCAD could not open the drawing.');
            await view.waitUntilIdle();
            view.backgroundColor = background;
            view.mode = engine.AcEdViewMode.PAN;
            // Recipe coordinates are always the XY plan, not a saved tilted CAD view.
            view.activeLayoutView.setViewOrientation({
                directionFromTarget: { x: 0, y: 0, z: 1 },
                up: { x: 0, y: 1, z: 0 },
            });
            const { database, layerStore } = manager.curDocument;
            store = layerStore;
            if (!store) throw new Error('MLightCAD could not open the drawing.');
            const drawingUnit = units[database.insunits] ?? 1;
            unit = drawingUnit;
            layers = new Map();
            for (const layer of store.getLayers()) {
                layers.set(layer.name, {
                    visible: layer.isOn && !layer.isFrozen,
                    locked: !!layer.isLocked,
                });
            }
            roots = new Map();
            entities = [];
            for (const entity of database.tables.blockTable.modelSpace.newIterator()) {
                const adapted = adaptEntity(entity, drawingUnit, layers.get(entity.layer)?.locked);
                if (!adapted.handle) continue;
                roots.set(adapted.handle, entity.objectId);
                entities.push(adapted);
            }
            hidden = new Set();
            highlighted = new Set();
            cameraKey = '';
            return { entities, unit: drawingUnit, layers: [...layers].map(([name, value]) => ({ name, ...value })) };
        },
        /**
         * @param {{entities: NativeEntityState[]}} result
         * @param {ReadonlySet<string>} hiddenLayers
         * @param {ReadonlySet<string>} selection
         * @param {{x: number,y: number}} pan
         * @param {number} scale
         * @param {number} width
         * @param {number} height
         */
        sync(result, hiddenLayers, selection, pan, scale, width, height) {
            if (!opened || !view || !store || unit === undefined || !width || !height) return;
            let changed = false;
            // Restore only the native objects that were suppressed by our recipe.
            // Geometry removed/modified by local actions is represented by the overlay.
            const present = new Set(
                result.entities
                    .filter((e) => e.native && !e.modified && e.actionIndex === undefined)
                    .map((e) => e.handle),
            );
            for (const [handle, id] of roots) {
                const suppress = !present.has(handle);
                if (suppress === hidden.has(handle)) continue;
                if (view.setEntitySceneVisible(id, !suppress)) {
                    if (suppress) hidden.add(handle);
                    else hidden.delete(handle);
                    changed = true;
                }
            }
            for (const [name, value] of layers) {
                const visible = !hiddenLayers.has(name);
                if (visible === value.visible) continue;
                if (visible && store.getLayers().find((layer) => layer.name === name)?.isFrozen)
                    store.setLayerFrozen(name, false);
                store.setLayerOn(name, visible);
                value.visible = visible;
                changed = true;
            }
            const next = new Set(
                [...selection]
                    .filter((handle) => present.has(handle))
                    .map((handle) => roots.get(handle))
                    .filter(Boolean),
            );
            const removed = [...highlighted].filter((id) => !next.has(id));
            const added = [...next].filter((id) => !highlighted.has(id));
            if (removed.length) view.unhighlight(removed);
            if (added.length) view.highlight(added);
            highlighted = next;
            const key = [pan.x, pan.y, scale, width, height].join(',');
            if (cameraKey !== key) {
                const layout = view.activeLayoutView;
                const camera = layout.internalCamera;
                const zoom = (scale * unit * (camera.top - camera.bottom)) / height;
                layout.flyTo({ x: pan.x / unit, y: pan.y / unit }, zoom);
                camera.updateMatrixWorld(true);
                cameraKey = key;
                changed = true;
            }
            if (changed || removed.length || added.length) redraw();
        },
        /**
         * @param {{x: number,y: number}} point
         */
        pick(point) {
            if (!opened || !view || unit === undefined) return [];
            const screen = view.worldToScreen({ x: point.x / unit, y: point.y / unit });
            return view.pickFromScreen(screen, 8, false).map(({ id }) => String(id).toUpperCase());
        },
        async dispose() {
            await manager.destroy();
        },
    };
}
