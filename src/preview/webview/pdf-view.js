import { readPreviewResource } from './worker-task.js';

export async function pdfViewer(viewport, url, assets, controls, signal, state, reportError) {
    const resource = (name) => new URL(name, assets).href;
    const [pdfjs, script] = await Promise.all([
        import(resource('pdf.min.mjs')),
        readPreviewResource(resource('pdf.worker.min.mjs'), signal),
    ]);
    signal.throwIfAborted();
    globalThis.pdfjsLib = pdfjs;
    const { EventBus, LinkTarget, PDFLinkService, PDFViewer } = await import(resource('pdf_viewer.mjs'));
    signal.throwIfAborted();
    const lifecycle = new AbortController();
    const events = { signal: lifecycle.signal };
    const initialized = Promise.withResolvers();
    const workerUrl = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    const { group, previous, next, page, pages } = controls;
    let port;
    let worker;
    let loading;
    let viewer;
    let ready = false;

    function dispose() {
        if (lifecycle.signal.aborted) return;
        lifecycle.abort();
        group.hidden = true;
        viewer?.setDocument(null);
        void Promise.resolve(loading?.destroy())
            .catch((error) => console.error(error))
            .finally(() => {
                worker?.destroy();
                port?.terminate();
            });
        URL.revokeObjectURL(workerUrl);
        signal.removeEventListener('abort', dispose);
    }
    signal.addEventListener('abort', dispose, { once: true });
    try {
        port = new Worker(workerUrl, { type: 'module', name: 'cadcam-pdf' });
        const failed = new Promise((_, reject) => {
            port.addEventListener(
                'error',
                (event) => {
                    const error = new Error(event.message || document.body.dataset.error);
                    worker?.destroy();
                    port.terminate();
                    reject(error);
                    if (ready) reportError(error);
                },
                events,
            );
            lifecycle.signal.addEventListener(
                'abort',
                () => reject(signal.reason ?? new DOMException('PDF preview disposed', 'AbortError')),
                { once: true },
            );
        });
        worker = pdfjs.PDFWorker.create({ port });
        loading = pdfjs.getDocument({
            url,
            worker,
            cMapUrl: resource('cmaps/'),
            cMapPacked: true,
            iccUrl: resource('iccs/'),
            standardFontDataUrl: resource('standard_fonts/'),
            wasmUrl: resource('wasm/'),
            useWorkerFetch: false,
            isEvalSupported: false,
        });
        const documentHandle = await Promise.race([loading.promise, failed]);
        signal.throwIfAborted();
        const eventBus = new EventBus();
        const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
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
                viewer.currentScaleValue = state.initial?.scale ?? 'page-fit';
                viewer.currentPageNumber = Math.min(state.initial?.page ?? 1, documentHandle.numPages);
                const save = () => state.save({ page: viewer.currentPageNumber, scale: viewer.currentScaleValue });
                eventBus.on('pagechanging', save, events);
                eventBus.on('scalechanging', save, events);
                initialized.resolve();
            },
            events,
        );
        eventBus.on('pagechanging', ({ pageNumber }) => showPage(pageNumber), events);
        eventBus.on(
            'pagerendered',
            ({ error }) => {
                if (error) reportError(error);
            },
            events,
        );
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
        await Promise.race([initialized.promise, viewer.pagesPromise, failed]);
        signal.throwIfAborted();
        ready = true;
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
            get pageNumber() {
                return viewer.currentPageNumber;
            },
            exportText,
            dispose,
        };
    } catch (error) {
        dispose();
        throw error;
    }
}
