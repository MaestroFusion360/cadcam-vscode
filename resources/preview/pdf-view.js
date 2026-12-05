export async function pdfViewer(viewport, data, assets, controls, signal, reportError) {
    const resource = (name) => new URL(name, assets).href;
    const [pdfjs, response] = await Promise.all([
        import(resource('pdf.min.mjs')),
        fetch(resource('pdf.worker.min.mjs'), { signal }),
    ]);
    if (!response.ok) throw new Error(document.body.dataset.error);
    globalThis.pdfjsLib = pdfjs;
    const script = await response.arrayBuffer();
    signal.throwIfAborted();

    // VS Code serves local resources to the webview, not to workers created from a Blob.
    const workerUrl = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
    const loading = pdfjs.getDocument({
        data: new Uint8Array(data),
        cMapUrl: resource('cmaps/'),
        cMapPacked: true,
        iccUrl: resource('iccs/'),
        standardFontDataUrl: resource('standard_fonts/'),
        wasmUrl: resource('wasm/'),
        useWorkerFetch: false,
        isEvalSupported: false,
        disableAutoFetch: true,
        enableHWA: true,
    });
    const lifecycle = new AbortController();
    const events = { signal: lifecycle.signal };
    const firstPage = Promise.withResolvers();
    const { group, previous, next, page, pages } = controls;
    let viewer;
    let firstPaint = true;
    function dispose() {
        if (lifecycle.signal.aborted) return;
        lifecycle.abort();
        group.hidden = true;
        viewer?.setDocument(null);
        void loading.destroy().catch(() => undefined);
        URL.revokeObjectURL(workerUrl);
        signal.removeEventListener('abort', dispose);
    }
    signal.addEventListener('abort', dispose, { once: true });
    try {
        const [documentHandle, { EventBus, PDFLinkService, PDFViewer }] = await Promise.all([
            loading.promise,
            import(resource('pdf_viewer.mjs')),
        ]);
        signal.throwIfAborted();
        const eventBus = new EventBus();
        const linkService = new PDFLinkService({ eventBus });
        const container = document.createElement('div');
        container.className = 'pdf-document';
        const pagesElement = document.createElement('div');
        pagesElement.className = 'pdfViewer';
        container.append(pagesElement);
        viewport.replaceChildren(container);
        viewer = new PDFViewer({
            container,
            viewer: pagesElement,
            eventBus,
            linkService,
            imageResourcesPath: resource('images/'),
            annotationMode: pdfjs.AnnotationMode.ENABLE,
            enableAutoLinking: false,
            abortSignal: lifecycle.signal,
        });
        linkService.setViewer(viewer);
        container.addEventListener(
            'wheel',
            (event) => {
                if ((!event.ctrlKey && !event.metaKey) || !event.deltaY) return;
                event.preventDefault();
                const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1;
                const exponent = Math.max(-1, Math.min(1, (-event.deltaY * unit) / 600));
                viewer.updateScale({
                    scaleFactor: Math.exp(exponent),
                    origin: [event.clientX, event.clientY],
                    drawingDelay: 100,
                });
            },
            { ...events, passive: false },
        );
        const showPage = (number) => {
            page.value = String(number);
            previous.disabled = number <= 1;
            next.disabled = number >= documentHandle.numPages;
        };
        page.max = String(documentHandle.numPages);
        const singlePage = documentHandle.numPages === 1;
        page.readOnly = singlePage;
        previous.hidden = singlePage;
        next.hidden = singlePage;
        pages.textContent = `/ ${documentHandle.numPages}`;
        showPage(1);
        eventBus.on(
            'pagesinit',
            () => {
                viewer.currentScaleValue = 'page-fit';
            },
            events,
        );
        eventBus.on('pagechanging', ({ pageNumber }) => showPage(pageNumber), events);
        eventBus.on(
            'pagerendered',
            ({ error, cssTransform, pageNumber }) => {
                if (firstPaint && pageNumber === 1 && !cssTransform) {
                    firstPaint = false;
                    if (error) firstPage.reject(error);
                    else firstPage.resolve();
                } else if (error) {
                    reportError(error);
                }
            },
            events,
        );
        lifecycle.signal.addEventListener('abort', () => firstPage.resolve(), { once: true });
        previous.addEventListener('click', () => viewer.previousPage(), events);
        next.addEventListener('click', () => viewer.nextPage(), events);
        page.addEventListener(
            'change',
            () => {
                const number = Math.trunc(page.valueAsNumber) || viewer.currentPageNumber;
                viewer.currentPageNumber = Math.max(1, Math.min(documentHandle.numPages, number));
                showPage(viewer.currentPageNumber);
            },
            events,
        );
        page.addEventListener(
            'keydown',
            (event) => {
                if (event.key === 'Enter') page.blur();
            },
            events,
        );
        viewer.setDocument(documentHandle);
        linkService.setDocument(documentHandle);
        await firstPage.promise;
        signal.throwIfAborted();
        group.hidden = false;
        async function exportText() {
            const pagesText = [];
            for (let number = 1; number <= documentHandle.numPages; number++) {
                signal.throwIfAborted();
                const sheet = await documentHandle.getPage(number);
                const content = await sheet.getTextContent();
                let text = '';
                let last;
                for (const item of content.items) {
                    if (!item || typeof item.str !== 'string') continue;
                    if (item.hasEOL && !item.str) {
                        text += '\n';
                        last = undefined;
                        continue;
                    }
                    if (!item.str) continue;
                    const transform = item.transform ?? [];
                    const x = transform[4] ?? 0;
                    const y = transform[5] ?? 0;
                    const width = item.width ?? 0;
                    const height = item.height ?? 0;
                    if (last) {
                        const lineHeight = Math.max(height, last.height, 1);
                        if (Math.abs(y - last.y) > lineHeight * 0.5) text += '\n';
                        else if (x > last.x + last.width + 1 && !/\s$/.test(text)) text += ' ';
                    }
                    text += item.str;
                    if (item.hasEOL && !text.endsWith('\n')) text += '\n';
                    last = { x, y, width, height };
                }
                pagesText.push(text.replace(/[ \t]+\n/g, '\n').trim());
                // Let the webview repaint between pages.
                await new Promise((resolve) => setTimeout(resolve));
            }
            return pagesText.filter(Boolean).join('\n\n');
        }
        return {
            fit() {
                viewer.currentScaleValue = 'page-fit';
            },
            zoom(factor) {
                if (factor > 1) viewer.increaseScale();
                else viewer.decreaseScale();
            },
            exportText,
            dispose,
        };
    } catch (error) {
        dispose();
        throw error;
    }
}
