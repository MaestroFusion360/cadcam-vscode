import { readPreviewResource } from './worker-task.js';

/**
 * @typedef {{
 *   group: HTMLElement;
 *   previous: HTMLButtonElement;
 *   next: HTMLButtonElement;
 *   page: HTMLInputElement;
 *   pages: HTMLElement;
 * }} PdfControls
 * @typedef {{
 *   initial?: { page?: number; scale?: string };
 *   save(value: { page: number; scale: string }): void;
 * }} PdfViewState
 * @typedef {{ str?: string; transform?: number[]; width?: number; height?: number; hasEOL?: boolean }} PdfTextItem
 * @typedef {{ items: Array<PdfTextItem | null | undefined> }} PdfTextContent
 * @typedef {{ getTextContent(): Promise<PdfTextContent> }} PdfPage
 * @typedef {{ numPages: number; getPage(pageNumber: number): Promise<PdfPage> }} PdfDocument
 * @typedef {{
 *   setDocument(value: PdfDocument | null): void;
 *   currentScaleValue: string;
 *   currentPageNumber: number;
 *   pagesPromise: Promise<unknown>;
 *   updateScale(options: { scaleFactor: number; origin?: [number, number]; drawingDelay?: number }): void;
 *   previousPage(): void;
 *   nextPage(): void;
 *   increaseScale(): void;
 *   decreaseScale(): void;
 * }} PdfViewerHandle
 * @typedef {{
 *   on(name: 'pagesinit', listener: () => void, options?: { signal?: AbortSignal }): void;
 *   on(name: 'pagechanging', listener: (event: { pageNumber: number }) => void, options?: { signal?: AbortSignal }): void;
 *   on(name: 'scalechanging', listener: () => void, options?: { signal?: AbortSignal }): void;
 *   on(name: 'pagerendered', listener: (event: { error: Error | null }) => void, options?: { signal?: AbortSignal }): void;
 * }} PdfEventBus
 * @typedef {{ setViewer(viewer: PdfViewerHandle): void; setDocument(value: PdfDocument | null): void }} PdfLinkService
 * @typedef {{ destroy(): Promise<void> | void }} PdfWorker
 * @typedef {{ promise: Promise<PdfDocument>; destroy(): Promise<void> }} PdfLoadingTask
 * @typedef {{
 *   fit(): void;
 *   zoom(factor: number): void;
 *   readonly pageNumber: number;
 *   exportText(): Promise<string>;
 *   dispose(): void;
 * }} PdfView
 */

/**
 * @param {HTMLElement} viewport
 * @param {string} url
 * @param {string | URL} assets
 * @param {PdfControls} controls
 * @param {AbortSignal} signal
 * @param {PdfViewState} state
 * @param {(error: Error) => void} reportError
 * @returns {Promise<PdfView>}
 */
export async function pdfViewer(viewport, url, assets, controls, signal, state, reportError) {
    /** @type {(name: string) => string} */
    const resource = (name) => new URL(name, assets).href;
    const [pdfjs, script] = await Promise.all([
        import(resource('pdf.min.mjs')),
        readPreviewResource(resource('pdf.worker.min.mjs'), signal),
    ]);
    signal.throwIfAborted();
    Reflect.set(globalThis, 'pdfjsLib', pdfjs);
    const { EventBus, LinkTarget, PDFLinkService, PDFViewer } = await import(resource('pdf_viewer.mjs'));
    signal.throwIfAborted();
    const lifecycle = new AbortController();
    const events = { signal: lifecycle.signal };
    /** @type {PromiseWithResolvers<void>} */
    const initialized = Promise.withResolvers();
    const workerUrl = URL.createObjectURL(new Blob([script], { type: 'text/javascript' }));
    const { group, previous, next, page, pages } = controls;
    /** @type {Worker | undefined} */
    let port;
    /** @type {PdfWorker | undefined} */
    let worker;
    /** @type {PdfLoadingTask | undefined} */
    let loading;
    /** @type {PdfViewerHandle | undefined} */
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
        const workerPort = new Worker(workerUrl, { type: 'module', name: 'cadcam-pdf' });
        port = workerPort;
        /** @type {Promise<never>} */
        const failed = new Promise((_, reject) => {
            workerPort.addEventListener(
                'error',
                (event) => {
                    const error = new Error(event.message || document.body.dataset.error);
                    worker?.destroy();
                    workerPort.terminate();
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
        worker = pdfjs.PDFWorker.create({ port: workerPort });
        /** @type {PdfLoadingTask} */
        const loadingTask = pdfjs.getDocument({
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
        loading = loadingTask;
        const documentHandle = await Promise.race([loadingTask.promise, failed]);
        signal.throwIfAborted();
        /** @type {PdfEventBus} */
        const eventBus = new EventBus();
        /** @type {PdfLinkService} */
        const linkService = new PDFLinkService({ eventBus, externalLinkTarget: LinkTarget.BLANK });
        const container = document.createElement('div');
        container.className = 'pdf-document';
        const pagesElement = document.createElement('div');
        pagesElement.className = 'pdfViewer';
        container.append(pagesElement);
        viewport.replaceChildren(container);
        /** @type {PdfViewerHandle} */
        const createdViewer = new PDFViewer({
            container,
            viewer: pagesElement,
            eventBus,
            linkService,
            imageResourcesPath: resource('images/'),
            annotationMode: pdfjs.AnnotationMode.ENABLE,
            enableAutoLinking: false,
            abortSignal: lifecycle.signal,
        });
        viewer = createdViewer;
        linkService.setViewer(createdViewer);
        container.addEventListener(
            'wheel',
            (event) => {
                if ((!event.ctrlKey && !event.metaKey) || !event.deltaY) return;
                event.preventDefault();
                const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? container.clientHeight : 1;
                const exponent = Math.max(-1, Math.min(1, (-event.deltaY * unit) / 600));
                createdViewer.updateScale({
                    scaleFactor: Math.exp(exponent),
                    origin: [event.clientX, event.clientY],
                    drawingDelay: 100,
                });
            },
            { ...events, passive: false },
        );
        /** @param {number} number */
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
                createdViewer.currentScaleValue = state.initial?.scale ?? 'page-fit';
                createdViewer.currentPageNumber = Math.min(state.initial?.page ?? 1, documentHandle.numPages);
                const save = () =>
                    state.save({ page: createdViewer.currentPageNumber, scale: createdViewer.currentScaleValue });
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
        previous.addEventListener('click', () => createdViewer.previousPage(), events);
        next.addEventListener('click', () => createdViewer.nextPage(), events);
        page.addEventListener(
            'change',
            () => {
                const number = Math.trunc(page.valueAsNumber) || createdViewer.currentPageNumber;
                createdViewer.currentPageNumber = Math.max(1, Math.min(documentHandle.numPages, number));
                showPage(createdViewer.currentPageNumber);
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
        createdViewer.setDocument(documentHandle);
        linkService.setDocument(documentHandle);
        await Promise.race([initialized.promise, createdViewer.pagesPromise, failed]);
        signal.throwIfAborted();
        ready = true;
        group.hidden = false;
        async function exportText() {
            /** @type {string[]} */
            const pagesText = [];
            for (let number = 1; number <= documentHandle.numPages; number++) {
                signal.throwIfAborted();
                const sheet = await documentHandle.getPage(number);
                const content = await sheet.getTextContent();
                let text = '';
                /** @type {{ x: number; y: number; width: number; height: number } | undefined} */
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
                createdViewer.currentScaleValue = 'page-fit';
            },
            /** @param {number} factor */
            zoom(factor) {
                if (factor > 1) createdViewer.increaseScale();
                else createdViewer.decreaseScale();
            },
            get pageNumber() {
                return createdViewer.currentPageNumber;
            },
            exportText,
            dispose,
        };
    } catch (error) {
        dispose();
        throw error;
    }
}
