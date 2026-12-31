export function detailSplitter(main: HTMLElement, splitter: HTMLElement, form: HTMLElement) {
    const STORAGE_KEY = 'cadcam.cuttingData.detailWidth';
    const MIN_FORM = 300;
    const MIN_LIST = 280;
    let drag: { x: number; width: number } | undefined;
    const readWidth = () => {
        try {
            return Number(localStorage.getItem(STORAGE_KEY));
        } catch {
            return NaN;
        }
    };
    const maxWidth = () => Math.max(MIN_FORM, main.clientWidth - MIN_LIST - splitter.getBoundingClientRect().width);
    function applyWidth(width: number, persist = true) {
        const clamped = Math.round(Math.min(Math.max(width, MIN_FORM), maxWidth()));
        main.style.setProperty('--detail-width', clamped + 'px');
        splitter.setAttribute('aria-valuemin', String(MIN_FORM));
        splitter.setAttribute('aria-valuemax', String(Math.round(maxWidth())));
        splitter.setAttribute('aria-valuenow', String(clamped));
        if (persist)
            try {
                localStorage.setItem(STORAGE_KEY, String(clamped));
            } catch {
                /* Storage can be unavailable in restricted webviews. */
            }
    }
    const saved = readWidth();
    if (Number.isFinite(saved) && saved > 0) applyWidth(saved, false);
    else splitter.setAttribute('aria-valuenow', String(Math.round(form.getBoundingClientRect().width)));
    splitter.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        drag = { x: e.clientX, width: form.getBoundingClientRect().width };
        splitter.setPointerCapture(e.pointerId);
        splitter.classList.add('dragging');
        document.body.classList.add('resizing');
        e.preventDefault();
    });
    splitter.addEventListener('pointermove', (e) => {
        if (drag) applyWidth(drag.width - (e.clientX - drag.x));
    });
    const endDrag = (e: PointerEvent) => {
        if (!drag) return;
        drag = undefined;
        splitter.classList.remove('dragging');
        document.body.classList.remove('resizing');
        if (splitter.hasPointerCapture(e.pointerId)) splitter.releasePointerCapture(e.pointerId);
    };
    splitter.addEventListener('pointerup', endDrag);
    splitter.addEventListener('pointercancel', endDrag);
    splitter.addEventListener('lostpointercapture', () => {
        drag = undefined;
        splitter.classList.remove('dragging');
        document.body.classList.remove('resizing');
    });
    splitter.addEventListener('keydown', (e) => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        if (e.key === 'Home') applyWidth(MIN_FORM);
        else if (e.key === 'End') applyWidth(maxWidth());
        else applyWidth(form.getBoundingClientRect().width + (e.key === 'ArrowLeft' ? 16 : -16));
    });
    splitter.addEventListener('dblclick', () => {
        main.style.removeProperty('--detail-width');
        try {
            localStorage.removeItem(STORAGE_KEY);
        } catch {
            /* Storage can be unavailable in restricted webviews. */
        }
        splitter.setAttribute('aria-valuenow', String(Math.round(form.getBoundingClientRect().width)));
    });
    new ResizeObserver(() => {
        if (main.style.getPropertyValue('--detail-width')) applyWidth(form.getBoundingClientRect().width, false);
    }).observe(main);
}
