import { raster } from './raster.js';

let closing = Promise.resolve();
let dwgRegistered = false;
let dwgWorkerUrl;

async function ensureDwgConverter(engine, read) {
    if (dwgRegistered) return dwgWorkerUrl;
    const { AcDbDatabaseConverterManager, AcDbFileType, AcDbLibreDwgConverter } = engine;
    // The worker is cross-origin when served from the VS Code resource host.
    // Inline the wasm URL and run the worker from a same-origin Blob URL.
    const wasm = await read('libredwg-web.wasm');
    const wasmUrl = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
    const script = new TextDecoder().decode(await read('libredwg-parser-worker.js'));
    const patched = script.replace(
        /new URL\("libredwg-web\.wasm",\s*import\.meta\.url\)\.href/,
        JSON.stringify(wasmUrl),
    );
    if (patched === script) throw new Error('Unexpected DWG parser worker layout');
    dwgWorkerUrl = URL.createObjectURL(new Blob([patched], { type: 'text/javascript' }));
    AcDbDatabaseConverterManager.instance.register(
        AcDbFileType.DWG,
        new AcDbLibreDwgConverter({
            convertByEntityType: false,
            useWorker: true,
            parserWorkerUrl: dwgWorkerUrl,
        }),
    );
    dwgRegistered = true;
    return dwgWorkerUrl;
}

export async function cncMember(data, name, signal) {
    const { unzipSync } = await import('./vendor/dxf/unzip.min.js');
    signal.throwIfAborted();
    const contents = unzipSync(new Uint8Array(data), {
        filter: (file) => file.name === name && file.originalSize <= 512 * 1024 * 1024,
    });
    return contents[name];
}

async function dxfBytes(data, signal) {
    if (document.body.dataset.drawingArchive !== 'true') return data;
    try {
        const drawing = await cncMember(data, 'drawing.dxf', signal);
        if (!drawing?.length) throw new Error('Missing drawing.dxf');
        return drawing.buffer.slice(drawing.byteOffset, drawing.byteOffset + drawing.byteLength);
    } catch (error) {
        throw new Error(document.body.dataset.cncError, { cause: error });
    }
}

export async function drawingViewer(viewport, data, signal) {
    const assets = new URL('./cad/', import.meta.url);
    const resource = (file) => new URL(file, assets).href;
    const read = async (file) => {
        const response = await fetch(resource(file), { signal });
        if (!response.ok) throw new Error(`${file}: ${response.status}`);
        return response.arrayBuffer();
    };
    const [engine, bytes, latin, cyrillic, textWorker] = await Promise.all([
        import(resource('cad.js')),
        dxfBytes(data, signal),
        read('arimo-latin-400-normal.woff'),
        read('arimo-cyrillic-400-normal.woff'),
        read('mtext-renderer-worker.js'),
        closing,
    ]);
    signal.throwIfAborted();
    if (new TextDecoder().decode(bytes.slice(0, 22)).startsWith('AutoCAD Binary DXF')) {
        throw new Error(document.body.dataset.dxfBinary);
    }
    const host = document.createElement('div');
    host.className = 'cad-drawing';
    viewport.replaceChildren(host);
    const workerUrl = URL.createObjectURL(new Blob([textWorker], { type: 'text/javascript' }));
    let manager;
    let pending = Promise.resolve();
    let disposed = false;
    function dispose() {
        if (disposed) return;
        disposed = true;
        host.remove();
        signal.removeEventListener('abort', dispose);
        closing = pending
            .catch(() => undefined)
            .then(() => manager?.destroy())
            .catch((error) => console.error(error))
            .finally(() => URL.revokeObjectURL(workerUrl));
    }
    signal.addEventListener('abort', dispose, { once: true });

    try {
        const { AcApDocManager, AcApOpenViewMode, AcApSettingManager, AcEdOpenMode, AcEdViewMode, FontManager } =
            engine;
        const sourceName =
            document.body.dataset.drawingArchive === 'true'
                ? `${document.body.dataset.filename}.dxf`
                : (document.body.dataset.sourceName ?? `${document.body.dataset.filename}.dxf`);
        const dwgWorker = sourceName.toLowerCase().endsWith('.dwg')
            ? await ensureDwgConverter(engine, read)
            : undefined;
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
            webworkerFileUrls: {
                mtextRender: workerUrl,
                ...(dwgWorker ? { dwgParser: dwgWorker } : {}),
            },
        });
        const fontManager = FontManager.instance;
        fontManager.enableFontCache = false;
        fontManager.setDefaultFonts(['arimo-latin', 'arimo-cyrillic']);
        fontManager.setSymbolFonts(['arimo-latin']);
        const style = getComputedStyle(document.body).getPropertyValue('--vscode-editor-background').trim();
        const background = /^#[\da-f]{6}$/i.test(style) ? Number.parseInt(style.slice(1), 16) : 0x1e1e1e;
        pending = (async () => {
            await fontManager.cacheFont(latin, 'arimo-latin.woff', ['arial', 'txt']);
            await fontManager.cacheFont(cyrillic, 'arimo-cyrillic.woff');
            signal.throwIfAborted();
            return manager.openDocument(sourceName, bytes, {
                mode: AcEdOpenMode.Read,
                openViewMode: AcApOpenViewMode.Extents,
                progressiveRendering: false,
                drawNoPlotLayers: true,
                sysVars: { modelbkcolor: engine.layoutBackgroundColorFromRgb(background), ucsicon: 0 },
            });
        })();
        if (!(await pending)) {
            throw new Error(
                sourceName.toLowerCase().endsWith('.dwg')
                    ? document.body.dataset.dwgError
                    : document.body.dataset.dxfError,
            );
        }
        signal.throwIfAborted();

        const view = manager.curView;
        const { layerStore, database } = manager.curDocument;
        view.backgroundColor = background;
        view.mode = AcEdViewMode.PAN;
        const layers = new Map(layerStore.getLayers().map((layer) => [layer.name, layer.isOn && !layer.isFrozen]));
        const redraw = () => view.activeLayoutView.render(view.cadScene);
        function zoom(factor) {
            const camera = view.activeLayoutView.internalCamera;
            camera.zoom *= factor;
            camera.updateProjectionMatrix();
            redraw();
        }
        view.canvas.addEventListener('dblclick', () => view.zoomToFitDrawing());
        return {
            layers,
            setLayer(name, visible) {
                if (visible && layerStore.getLayers().find((layer) => layer.name === name)?.isFrozen) {
                    layerStore.setLayerFrozen(name, false);
                }
                layerStore.setLayerOn(name, visible);
                return layerStore.getLayers().some((layer) => layer.name === name && layer.isOn && !layer.isFrozen);
            },
            fit: () => view.zoomToFitDrawing(),
            zoom,
            capture() {
                const renderer = view.renderer.internalRenderer;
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
