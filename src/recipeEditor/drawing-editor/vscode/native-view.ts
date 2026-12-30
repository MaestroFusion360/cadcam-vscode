import { isModelEntity, originalDxfText, tagValue } from '../document/dxf-document.js';

type LoadedDrawing = {
    handles: Map<number, string>;
    rendered: Set<string>;
    originals: Map<number, string>;
    units: number;
};

/**
 * @param {HTMLElement} host
 * @param {(drawing: import("../types.js").ImportedDrawing) => void} onReady
 */
export function createNativeDrawingView(
    host: HTMLElement,
    onReady: (drawing: import('../types.js').ImportedDrawing) => void,
) {
    /** @type {import("../types.js").NativeDrawingResources | undefined} */
    let resources: import('../types.js').NativeDrawingResources | undefined;
    /** @type {Awaited<ReturnType<typeof import("../native/recipe-drawing.mjs").createRecipeDrawing>> | undefined} */
    let renderer: Awaited<ReturnType<typeof import('../native/recipe-drawing.mjs').createRecipeDrawing>> | undefined;
    /** @type {import("../types.js").ImportedDrawing | undefined} */
    let current: import('../types.js').ImportedDrawing | undefined;
    /** @type {LoadedDrawing | undefined} */
    let loaded: LoadedDrawing | undefined;
    let queue = Promise.resolve();

    /**
     * @param {import("../types.js").ImportedDrawing} [drawing]
     */
    function open(drawing?: import('../types.js').ImportedDrawing) {
        current = drawing;
        loaded = undefined;
        host.classList.remove('ready');
        if (!drawing || !resources) return;
        // The editable canvas owns the complete sheet assembly, including nested ATTRIBs.
        const frames = new Set(drawing.references?.flatMap((r) => (r.frame ? [r.frame.id] : [])));
        if (frames.size && !drawing.source.entities.some((r) => isModelEntity(r) && !frames.has(r.id))) return;
        queue = queue
            .then(async () => {
                if (current !== drawing) return;
                if (!resources) throw Error('Native drawing resources are unavailable.');
                const { adapter, engine } = resources;
                if (!renderer) {
                    /** @type {typeof import("../native/recipe-drawing.mjs")} */
                    const { createRecipeDrawing }: typeof import('../native/recipe-drawing.mjs') = await import(
                        adapter
                    );
                    renderer = await createRecipeDrawing(host, engine, { background: 0x181a1d });
                }
                const bytes = new TextEncoder().encode(originalDxfText(drawing.source)).buffer;
                const view = await renderer.open(bytes);
                if (current !== drawing) return;
                const handles = new Map(
                    drawing.source.entities
                        .filter((record) => isModelEntity(record) && !frames.has(record.id))
                        .flatMap((record) => {
                            const handle = tagValue(record.tags, 5)?.trim().toUpperCase();
                            return handle ? [[record.id, handle]] : [];
                        }),
                );
                loaded = {
                    handles,
                    rendered: new Set(view.entities.map(({ handle }) => handle)),
                    originals: new Map(drawing.initial.entities.map((entity) => [entity.id, JSON.stringify(entity)])),
                    units: view.unit,
                };
                host.classList.add('ready');
                onReady(drawing);
            })
            .catch((error) => {
                console.error('Could not render the imported drawing:', error);
                if (current === drawing) {
                    loaded = undefined;
                    host.classList.remove('ready');
                }
            });
    }

    /**
     * @param {import("../types.js").DrawingDocument} document
     * @param {ReadonlySet<number>} selected
     * @param {Pick<import("../types.js").Viewport, "width" | "height" | "ox" | "oy" | "zoom">} viewport
     * @param {(id:number) => string | undefined} [snapshot]
     */
    function sync(
        document: import('../types.js').DrawingDocument,
        selected: ReadonlySet<number>,
        viewport: Pick<import('../types.js').Viewport, 'width' | 'height' | 'ox' | 'oy' | 'zoom'>,
        snapshot?: (id: number) => string | undefined,
    ) {
        if (document.drawOrder) {
            host.classList.remove('ready');
            return undefined;
        }
        if (!loaded || !current || !renderer || !viewport.width || !viewport.height) return undefined;
        host.classList.add('ready');
        const { handles, rendered, originals, units } = loaded;
        const hiddenLayers = new Set(
            Object.entries(document.layers)
                .filter(([, layer]) => layer.visible === false)
                .map(([name]) => name),
        );
        const native = new Set<string>();
        const drawn = new Set<number>();
        const selection = new Set<string>();
        for (const [id, handle] of handles) {
            if (!originals.has(id)) native.add(handle);
        }
        for (const entity of document.entities) {
            // Keep text on the editable canvas. It applies the TEXT entity's
            // width factor and group-51 oblique angle, matching the text dialog
            // and MiniCAD; the native layer only draws the surrounding geometry.
            // Use the editable overlay for MiniCAD's selection colors and line widths.
            // Points use a fixed screen radius even when zooming imported drawings.
            if (entity.kind === 'text' || entity.kind === 'point' || entity.kind === 'xline' || selected.has(entity.id))
                continue;
            const handle = handles.get(entity.id);
            if (
                !handle ||
                !rendered.has(handle) ||
                (snapshot ? snapshot(entity.id) : JSON.stringify(entity)) !== originals.get(entity.id) ||
                document.layers[entity.layer]?.color !== current.initial.layers[entity.layer]?.color
            )
                continue;
            native.add(handle);
            drawn.add(entity.id);
        }
        const { width, height, ox, oy, zoom } = viewport;
        renderer.sync(
            { entities: [...native].map((handle) => ({ handle, native: true })) },
            hiddenLayers,
            selection,
            { x: ((width / 2 - ox) * units) / zoom, y: ((oy - height / 2) * units) / zoom },
            zoom / units,
            width,
            height,
        );
        return drawn;
    }

    /** @param {import("../types.js").NativeDrawingResources | undefined} value */
    function configure(value: import('../types.js').NativeDrawingResources | undefined) {
        resources = value;
    }

    return {
        configure,
        open,
        sync,
    };
}
