import { exportSheet } from './drawing-export.js';
import { readPreviewResource } from './worker-task.js';

/**
 * @typedef {{ x: number; y: number; z: number }} Point3d
 * @typedef {{ x: number; y: number }} Point2d
 * @typedef {{
 *   getPoint3dAt?: (index: number) => Point3d | null | undefined;
 *   getBulgeAt?: (index: number) => number;
 *   normal?: Point3d | null;
 *   numberOfVertices?: number;
 *   closed?: boolean;
 * }} SegmentEntity
 * @typedef {{
 *   objectId: string;
 *   layer: string;
 *   dxfTypeName: string;
 *   worldDraw(renderer: unknown): { renderSvg?: unknown } | null | undefined;
 * } & SegmentEntity} DrawingEntity
 * @typedef {{ name: string; isOn: boolean; isFrozen: boolean; isLocked: boolean }} DrawingLayer
 * @typedef {{
 *   getLayers(): DrawingLayer[];
 *   setLayerFrozen(name: string, frozen: boolean): void;
 *   setLayerOn(name: string, on: boolean): void;
 * }} LayerStore
 * @typedef {{ newIterator(): Iterable<DrawingEntity> }} ModelSpace
 * @typedef {{
 *   insunits: number;
 *   tables: { blockTable: { modelSpace: ModelSpace } };
 *   getObjectById(id: string): DrawingEntity | undefined;
 *   extmin?: { x?: number; y?: number } | null;
 *   extmax?: { x?: number; y?: number } | null;
 * }} DrawingDatabase
 * @typedef {{
 *   render(scene: unknown): void;
 *   internalCamera: { zoom: number; updateProjectionMatrix(): void };
 *   center: Point2d;
 *   flyTo(point: Point2d, zoom: number): void;
 * }} LayoutView
 * @typedef {{
 *   dispatch(): void;
 *   addEventListener(listener: () => void): void;
 *   removeEventListener(listener: () => void): void;
 * }} ViewChangedEvent
 * @typedef {{
 *   renderer: { internalRenderer: { domElement: HTMLCanvasElement } };
 *   cadScene: unknown;
 *   backgroundColor: number;
 *   mode: unknown;
 *   activeLayoutView: LayoutView;
 *   canvas: HTMLCanvasElement;
 *   events: { viewChanged: ViewChangedEvent };
 *   waitUntilIdle(): Promise<unknown>;
 *   zoomToFitDrawing(): void;
 *   screenToWorld(point: Point2d): Point2d;
 *   pickFromScreen(point: Point2d, tolerance: number, exclude?: boolean): Array<{ id: string }>;
 *   worldToScreen(point: Point2d): Point2d;
 *   highlight(ids: string[]): void;
 *   unhighlight(ids: string[]): void;
 * }} DrawingView
 * @typedef {{
 *   curView: DrawingView;
 *   curDocument: { layerStore: LayerStore; database: DrawingDatabase };
 *   openDocument(name: string | undefined, bytes: ArrayBufferLike, options: unknown): Promise<boolean | undefined>;
 *   destroy(): unknown;
 * }} DrawingManager
 * @typedef {{
 *   allowed?: Set<string>;
 *   edges?: boolean;
 *   editable?: boolean;
 *   types?: readonly string[];
 * }} PickOptions
 * @typedef {{ id: string; handle: string; x: number; y: number; segment?: number }} EntityPick
 * @typedef {{ x: number; y: number; zoom: number }} DrawingCamera
 * @typedef {{ initial?: DrawingCamera; save(value: DrawingCamera): void }} DrawingCameraState
 * @typedef {{ width?: number; drawingDirection?: unknown; rotation?: number }} MTextLike
 */

/** @type {Promise<unknown>} */
let closing = Promise.resolve();

// DXF $INSUNITS, expressed in millimeters for MiniCAD's recipe coordinates.
const millimetersPerUnit = [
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
 * @param {string | undefined} value
 * @returns {value is string}
 */
function isPresent(value) {
    return value !== undefined && value !== '';
}

/**
 * @param {SegmentEntity} entity
 * @param {number} x
 * @param {number} y
 * @returns {number | undefined}
 */
function nearestSegment(entity, x, y) {
    if (typeof entity.getPoint3dAt !== 'function') return undefined;
    const normal = entity.normal;
    if (normal && (Math.abs(normal.x) > 1e-9 || Math.abs(normal.y) > 1e-9 || Math.abs(normal.z) < 0.999999))
        return undefined;
    const sign = normal && normal.z < 0 ? -1 : 1;
    const count = entity.numberOfVertices;
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 2) return undefined;
    const closed = entity.closed === true;
    let best = Infinity;
    /** @type {number | undefined} */
    let index;
    for (let next = 1; next < count + (closed ? 1 : 0); next++) {
        const a = entity.getPoint3dAt(next - 1);
        const b = entity.getPoint3dAt(next % count);
        if (!a || !b || a.z !== 0 || b.z !== 0) return undefined;
        const bulge = (typeof entity.getBulgeAt === 'function' ? Number(entity.getBulgeAt(next - 1)) || 0 : 0) * sign;
        /** @type {number | undefined} */
        let distance;
        if (Math.abs(bulge) > 1e-9) {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const chord = Math.hypot(dx, dy);
            if (chord > 1e-9) {
                const theta = 4 * Math.atan(bulge);
                const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
                const midpoint = [(a.x + b.x) / 2, (a.y + b.y) / 2];
                const normal = [-dy / chord, dx / chord];
                const offset = Math.sign(bulge) * radius * Math.cos(theta / 2);
                const cx = midpoint[0] + normal[0] * offset;
                const cy = midpoint[1] + normal[1] * offset;
                const start = Math.atan2(a.y - cy, a.x - cx);
                const end = Math.atan2(b.y - cy, b.x - cx);
                const pointAngle = Math.atan2(y - cy, x - cx);
                /** @param {number} value */
                const normalize = (value) => ((value % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
                const sweep = normalize(end - start);
                const current = normalize(pointAngle - start);
                const inside =
                    bulge > 0
                        ? current <= (Math.abs(end - start) >= Math.PI * 2 - 1e-9 ? Math.PI * 2 : sweep) + 1e-9
                        : normalize(start - pointAngle) <=
                          (Math.abs(end - start) >= Math.PI * 2 - 1e-9 ? Math.PI * 2 : normalize(start - end)) + 1e-9;
                if (inside) {
                    const length = Math.hypot(x - cx, y - cy);
                    if (length > 1e-9) {
                        distance =
                            (x - (cx + ((x - cx) / length) * radius)) ** 2 +
                            (y - (cy + ((y - cy) / length) * radius)) ** 2;
                    }
                }
                if (distance === undefined) {
                    distance = Math.min((x - a.x) ** 2 + (y - a.y) ** 2, (x - b.x) ** 2 + (y - b.y) ** 2);
                }
            }
        }
        if (distance === undefined) {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const length = dx * dx + dy * dy;
            const t = length ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length)) : 0;
            distance = (x - (a.x + dx * t)) ** 2 + (y - (a.y + dy * t)) ** 2;
        }
        if (distance < best) {
            best = distance;
            index = next - 1;
        }
    }
    return index;
}

/**
 * @param {HTMLElement} viewport
 * @param {ArrayBufferLike} bytes
 * @param {AbortSignal} signal
 * @param {string | undefined} sourceName
 * @param {DrawingCameraState} [cameraState]
 */
export async function drawingViewer(viewport, bytes, signal, sourceName, cameraState) {
    const assets = new URL('./cad/', import.meta.url);
    /** @type {(file: string) => URL} */
    const resource = (file) => new URL(file, assets);
    /** @type {(file: string) => Promise<ArrayBuffer>} */
    const read = (file) => readPreviewResource(resource(file), signal);
    /** @type {(bytes: BlobPart, type: string) => string} */
    const blob = (bytes, type) => URL.createObjectURL(new Blob([bytes], { type }));
    const dwg = /\.dwg$/i.test(sourceName ?? '');
    const [engine, latin, cyrillic, dwgAssets] = await Promise.all([
        import(resource('cad.js').href),
        read('arimo-latin-400-normal.woff'),
        read('arimo-cyrillic-400-normal.woff'),
        dwg ? Promise.all([read('libredwg-parser-worker.js'), read('libredwg-web.wasm')]) : undefined,
        closing,
    ]);
    signal.throwIfAborted();

    const host = document.createElement('div');
    host.className = 'cad-drawing';
    viewport.replaceChildren(host);
    /** @type {string[]} */
    const urls = [];
    /**
     * @param {BlobPart} bytes
     * @param {string} [type]
     * @returns {string}
     */
    function workerUrl(bytes, type = 'text/javascript') {
        const url = blob(bytes, type);
        urls.push(url);
        return url;
    }
    const { AcDbDatabaseConverterManager, AcDbFileType, AcDbLibreDwgConverter } = engine;
    /** @type {DrawingManager | undefined} */
    let manager;
    /** @type {DrawingView['renderer']['internalRenderer'] | undefined} */
    let renderer;
    /** @type {Promise<boolean | undefined> | undefined} */
    let pending;
    let disposed = false;
    function dispose() {
        if (disposed) return;
        disposed = true;
        host.remove();
        signal.removeEventListener('abort', dispose);
        closing = Promise.resolve(pending)
            .catch(() => undefined)
            .then(() => manager?.destroy())
            .catch((error) => console.error(error))
            .finally(() => {
                if (dwg) AcDbDatabaseConverterManager.instance.unregister(AcDbFileType.DWG);
                for (const url of urls) URL.revokeObjectURL(url);
            });
    }
    signal.addEventListener('abort', dispose, { once: true });

    try {
        const { AcApDocManager, AcApOpenViewMode, AcApSettingManager, AcEdOpenMode, AcEdViewMode, FontManager } =
            engine;
        /** @type {Record<string, string>} */
        const webworkerFileUrls = {};
        if (dwgAssets) {
            const [script, wasm] = dwgAssets;
            const wasmUrl = workerUrl(wasm, 'application/wasm');
            const source = new TextDecoder()
                .decode(script)
                .replace('"__CADCAM_DWG_WASM_URL__"', JSON.stringify(wasmUrl));
            webworkerFileUrls.dwgParser = workerUrl(source);
            AcDbDatabaseConverterManager.instance.register(
                AcDbFileType.DWG,
                new AcDbLibreDwgConverter({
                    convertByEntityType: false,
                    useWorker: true,
                    parserWorkerUrl: webworkerFileUrls.dwgParser,
                }),
            );
        }
        AcApSettingManager.instance.apply(
            { isShowCommandLine: false, isShowCoordinate: false, isShowViewCubeCompass: false },
            { persist: false },
        );
        /** @type {DrawingManager} */
        const drawingManager = AcApDocManager.createInstance({
            container: host,
            autoResize: true,
            useMainThreadDraw: true,
            baseUrl: assets.href,
            builtinOpenFileDialog: false,
            disableExport: true,
            notificationCenter: false,
            simpleUi: false,
            webworkerFileUrls,
        });
        manager = drawingManager;
        renderer = drawingManager.curView?.renderer.internalRenderer;
        const fontManager = FontManager.instance;
        // The layout's drawing extents omit the scene-wide glyph batch. Keep text in its entities for Fit.
        engine.AcTrMTextRenderer.getInstance().setMeshGlyphInstancing(false);
        fontManager.enableFontCache = false;
        fontManager.setDefaultFonts(['arimo-latin', 'arimo-cyrillic']);
        fontManager.setSymbolFonts(['arimo-latin']);
        const style = getComputedStyle(document.body).getPropertyValue('--vscode-editor-background').trim();
        const background = /^#[\da-f]{6}$/i.test(style) ? Number.parseInt(style.slice(1), 16) : 0x1e1e1e;
        pending = (async () => {
            await fontManager.cacheFont(latin, 'arimo-latin.woff', ['arial', 'txt']);
            await fontManager.cacheFont(cyrillic, 'arimo-cyrillic.woff');
            await engine.loadDrawingFonts(
                /**
                 * @param {ArrayBuffer} data
                 * @param {string} name
                 * @param {string[]} aliases
                 * @returns {unknown}
                 */
                (data, name, aliases) => fontManager.cacheFont(data, name, aliases),
                signal,
                dwg ? undefined : new TextDecoder().decode(bytes).toLowerCase(),
            );
            signal.throwIfAborted();
            const opened = await drawingManager.openDocument(sourceName, bytes, {
                mode: AcEdOpenMode.Read,
                openViewMode: AcApOpenViewMode.Extents,
                progressiveRendering: false,
                drawNoPlotLayers: true,
                sysVars: { modelbkcolor: engine.layoutBackgroundColorFromRgb(background), ucsicon: 0 },
            });
            if (opened && !signal.aborted) await drawingManager.curView.waitUntilIdle();
            return opened;
        })();
        if (!(await pending)) {
            throw new Error(dwg ? document.body.dataset.dwgError : document.body.dataset.dxfError);
        }
        signal.throwIfAborted();

        const view = drawingManager.curView;
        renderer = view.renderer.internalRenderer;
        const { layerStore, database } = drawingManager.curDocument;
        const modelSpace = database.tables.blockTable.modelSpace;
        const unit = millimetersPerUnit[database.insunits] ?? 1;
        view.backgroundColor = background;
        view.mode = AcEdViewMode.PAN;
        /** @type {Map<string, boolean>} */
        const layers = new Map();
        for (const layer of layerStore.getLayers()) layers.set(layer.name, layer.isOn && !layer.isFrozen);
        const redraw = () => view.activeLayoutView.render(view.cadScene);
        /** @type {Set<string>} */
        let highlighted = new Set();
        /** @type {Map<string, string> | undefined} */
        let drawingIds;
        /** @param {number} factor */
        function zoom(factor) {
            const camera = view.activeLayoutView.internalCamera;
            camera.zoom = Math.max(0.001, Math.min(1000, camera.zoom * factor));
            camera.updateProjectionMatrix();
            redraw();
            view.events.viewChanged.dispatch();
        }
        function fit() {
            view.zoomToFitDrawing();
            view.events.viewChanged.dispatch();
        }
        view.canvas.addEventListener('dblclick', fit, { signal });
        if (cameraState) {
            const layout = view.activeLayoutView;
            const initial = cameraState.initial;
            if (initial && [initial.x, initial.y, initial.zoom].every(Number.isFinite) && initial.zoom > 0) {
                layout.flyTo({ x: initial.x, y: initial.y }, initial.zoom);
                redraw();
            }
            const save = () => {
                const { x, y } = view.activeLayoutView.center;
                cameraState.save({ x, y, zoom: view.activeLayoutView.internalCamera.zoom });
            };
            view.events.viewChanged.addEventListener(save);
            signal.addEventListener('abort', () => view.events.viewChanged.removeEventListener(save), { once: true });
            save();
        }
        return {
            layers,
            /**
             * @param {string} name
             * @param {boolean} visible
             * @returns {boolean}
             */
            setLayer(name, visible) {
                if (visible && layerStore.getLayers().find((layer) => layer.name === name)?.isFrozen) {
                    layerStore.setLayerFrozen(name, false);
                }
                layerStore.setLayerOn(name, visible);
                return layerStore.getLayers().some((layer) => layer.name === name && layer.isOn && !layer.isFrozen);
            },
            /**
             * @param {Point2d} screen
             * @param {PickOptions} [options]
             * @returns {Point2d | EntityPick | undefined}
             */
            pick(screen, options) {
                const { x, y } = view.screenToWorld(screen);
                const point = { x: x * unit, y: y * unit };
                if (!options) return point;
                const hits = view.pickFromScreen(screen, 8, false);
                for (const { id } of hits) {
                    const entity = database.getObjectById(id);
                    const key = id.toUpperCase();
                    if (options.allowed && !options.allowed.has(key)) continue;
                    const type = entity?.dxfTypeName;
                    if (
                        options.editable &&
                        layerStore.getLayers().find(({ name }) => name === entity?.layer)?.isLocked
                    ) {
                        continue;
                    }
                    if (options.types && (type === undefined || !options.types.includes(type))) continue;
                    let segment;
                    if (entity && options.edges && (type === 'LWPOLYLINE' || type === 'POLYLINE')) {
                        segment = nearestSegment(entity, x, y);
                        if (segment === undefined) continue;
                    }
                    return { id, handle: key, ...point, segment };
                }
            },
            /** @param {string[]} handles @returns {string[]} */
            drawingIds(handles) {
                if (!drawingIds) {
                    const ids = new Map();
                    for (const entity of modelSpace.newIterator())
                        ids.set(entity.objectId.toUpperCase(), entity.objectId);
                    drawingIds = ids;
                }
                const ids = drawingIds;
                return handles.map((handle) => ids.get(handle)).filter(isPresent);
            },
            /** @param {Iterable<string>} ids */
            highlight(ids) {
                const next = new Set(ids);
                const removed = [...highlighted].filter((id) => !next.has(id));
                const added = [...next].filter((id) => !highlighted.has(id));
                if (removed.length) view.unhighlight(removed);
                if (added.length) view.highlight(added);
                if (removed.length || added.length) redraw();
                highlighted = next;
            },
            canvas: renderer.domElement,
            /** @param {() => void} callback @returns {() => void} */
            onViewChange(callback) {
                const event = view.events.viewChanged;
                event.addEventListener(callback);
                return () => event.removeEventListener(callback);
            },
            /**
             * @param {number} x
             * @param {number} y
             * @returns {Point2d}
             */
            worldToScreen(x, y) {
                const point = view.worldToScreen({ x: x / unit, y: y / unit });
                return { x: point.x, y: point.y };
            },
            fit,
            zoom,
            /** @param {string} target */
            async exportDrawing(target) {
                const { AcApSvgConvertor, AcSvgRenderer } = await engine.svgExportEngine();
                signal.throwIfAborted();
                AcSvgRenderer.prepareExport();
                // AcDbText uses bottom-to-top for baseline placement. The SVG plugin
                // interprets it as vertical writing, unlike the interactive renderer.
                const flow = engine.AcGiMTextFlowDirection;
                class SheetRenderer extends AcSvgRenderer {
                    /**
                     * @param {MTextLike} text
                     * @param {unknown} style
                     * @param {unknown} delay
                     * @returns {unknown}
                     */
                    mtext(text, style, delay) {
                        if (text.width === Infinity && text.drawingDirection === flow.BOTTOM_TO_TOP) {
                            // The SVG plugin negates rotation before the global Y inversion.
                            text = { ...text, rotation: -(text.rotation ?? 0), drawingDirection: flow.LEFT_TO_RIGHT };
                        }
                        return super.mtext(text, style, delay);
                    }
                }
                const renderer = new SheetRenderer();
                new AcApSvgConvertor().configureRenderer(renderer, { doc: drawingManager.curDocument, view });
                renderer.currentBackgroundColor = 0xffffff;
                renderer.changeForeground(0);
                const visibleLayers = new Set(
                    layerStore
                        .getLayers()
                        .filter((layer) => layer.isOn && !layer.isFrozen)
                        .map((layer) => layer.name),
                );
                /** @type {Array<{ renderSvg?: unknown }>} */
                const roots = [];
                for (const entity of database.tables.blockTable.modelSpace.newIterator()) {
                    if (!visibleLayers.has(entity.layer)) continue;
                    const shape = entity.worldDraw(renderer);
                    if (shape?.renderSvg) roots.push(shape);
                }
                return exportSheet(await renderer.exportAsync(roots), database, unit, target);
            },
            dispose,
        };
    } catch (error) {
        dispose();
        throw error;
    }
}
