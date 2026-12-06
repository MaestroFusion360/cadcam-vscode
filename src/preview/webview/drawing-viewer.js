import { raster } from './raster.js';
import { readPreviewResource } from './worker-task.js';

let closing = Promise.resolve();

export async function drawingViewer(viewport, bytes, signal, sourceName) {
    const assets = new URL('./cad/', import.meta.url);
    const resource = (file) => new URL(file, assets);
    const read = (file) => readPreviewResource(resource(file), signal);
    const blob = (bytes, type) => URL.createObjectURL(new Blob([bytes], { type }));
    const dwg = /\.dwg$/i.test(sourceName);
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
    const urls = [];
    function workerUrl(bytes, type = 'text/javascript') {
        const url = blob(bytes, type);
        urls.push(url);
        return url;
    }
    const { AcDbDatabaseConverterManager, AcDbFileType, AcDbLibreDwgConverter } = engine;
    let manager;
    let renderer;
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
        manager = AcApDocManager.createInstance({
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
        renderer = manager.curView?.renderer.internalRenderer;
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
            signal.throwIfAborted();
            const opened = await manager.openDocument(sourceName, bytes, {
                mode: AcEdOpenMode.Read,
                openViewMode: AcApOpenViewMode.Extents,
                progressiveRendering: false,
                drawNoPlotLayers: true,
                sysVars: { modelbkcolor: engine.layoutBackgroundColorFromRgb(background), ucsicon: 0 },
            });
            if (opened && !signal.aborted) await manager.curView.waitUntilIdle();
            return opened;
        })();
        if (!(await pending)) {
            throw new Error(dwg ? document.body.dataset.dwgError : document.body.dataset.dxfError);
        }
        signal.throwIfAborted();

        const view = manager.curView;
        renderer = view.renderer.internalRenderer;
        const { layerStore, database } = manager.curDocument;
        view.backgroundColor = background;
        view.mode = AcEdViewMode.PAN;
        const layers = new Map(layerStore.getLayers().map((layer) => [layer.name, layer.isOn && !layer.isFrozen]));
        const redraw = () => view.activeLayoutView.render(view.cadScene);
        function zoom(factor) {
            const camera = view.activeLayoutView.internalCamera;
            camera.zoom = Math.max(0.001, Math.min(1000, camera.zoom * factor));
            camera.updateProjectionMatrix();
            redraw();
        }
        view.canvas.addEventListener('dblclick', () => view.zoomToFitDrawing(), { signal });
        return {
            layers,
            setLayer(name, visible) {
                if (visible && layerStore.getLayers().find((layer) => layer.name === name)?.isFrozen) {
                    layerStore.setLayerFrozen(name, false);
                }
                layerStore.setLayerOn(name, visible);
                return layerStore.getLayers().some((layer) => layer.name === name && layer.isOn && !layer.isFrozen);
            },
            pick(screenX, screenY) {
                const hits = view.pickFromScreen({ x: screenX, y: screenY }, 8, false);
                const ids = [...new Set(hits.map((hit) => hit.id))];
                const world = view.screenToWorld({ x: screenX, y: screenY });
                const segments = {};
                for (const id of ids) {
                    const entity = database.getObjectById(id);
                    if (typeof entity?.getPoint2dAt !== 'function' || !entity.numberOfVertices) continue;
                    let best = Infinity;
                    let index;
                    const count = entity.numberOfVertices;
                    for (let next = 1; next < count + (entity.closed ? 1 : 0); next++) {
                        const a = entity.getPoint2dAt(next - 1);
                        const b = entity.getPoint2dAt(next % count);
                        const dx = b.x - a.x;
                        const dy = b.y - a.y;
                        const length = dx * dx + dy * dy;
                        const t = length
                            ? Math.max(0, Math.min(1, ((world.x - a.x) * dx + (world.y - a.y) * dy) / length))
                            : 0;
                        const distance = (world.x - (a.x + dx * t)) ** 2 + (world.y - (a.y + dy * t)) ** 2;
                        if (distance < best) {
                            best = distance;
                            index = next - 1;
                        }
                    }
                    if (index !== undefined) segments[id] = index;
                }
                return { ids, x: world.x, y: world.y, segments };
            },
            highlight(ids) {
                view.selectionSet.clear();
                if (ids.length) view.selectionSet.add(ids);
            },
            clearHighlight() {
                view.selectionSet.clear();
            },
            canvas: renderer.domElement,
            worldToScreen(x, y) {
                const point = view.worldToScreen({ x, y });
                return { x: point.x, y: point.y };
            },
            fit: () => view.zoomToFitDrawing(),
            zoom,
            capture() {
                const canvas = renderer.domElement;
                const width = Math.max(1, canvas.clientWidth);
                const height = Math.max(1, canvas.clientHeight);
                const output = raster(width, height, 3, renderer.capabilities.maxTextureSize);
                const pixelRatio = renderer.getPixelRatio();
                try {
                    renderer.setPixelRatio(output.scale);
                    redraw();
                    output.context.drawImage(canvas, 0, 0, width, height);
                } finally {
                    renderer.setPixelRatio(pixelRatio);
                    redraw();
                }
                return output.canvas;
            },
            async exportSvg() {
                const { AcApSvgConvertor, AcSvgRenderer } = await engine.svgExportEngine();
                signal.throwIfAborted();
                AcSvgRenderer.prepareExport();
                const renderer = new AcSvgRenderer();
                new AcApSvgConvertor().configureRenderer(renderer, { doc: manager.curDocument, view });
                renderer.currentBackgroundColor = 0xffffff;
                renderer.changeForeground(0);
                const visibleLayers = new Set(
                    layerStore
                        .getLayers()
                        .filter((layer) => layer.isOn && !layer.isFrozen)
                        .map((layer) => layer.name),
                );
                const roots = [];
                for (const entity of database.tables.blockTable.modelSpace.newIterator()) {
                    if (!visibleLayers.has(entity.layer)) continue;
                    const shape = entity.worldDraw(renderer);
                    if (shape?.renderSvg) roots.push(shape);
                }
                return new TextEncoder().encode(await renderer.exportAsync(roots)).buffer;
            },
            dispose,
        };
    } catch (error) {
        dispose();
        throw error;
    }
}
