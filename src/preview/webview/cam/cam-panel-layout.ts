import { camLabel } from './cam-parameters.js';

export function attachPanelResize(
    viewport: HTMLElement,
    panel: HTMLElement,
    stockSurface: HTMLElement | null,
    ui: { width?: number },
) {
    let endDrag = () => {};
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'cam-panel-resize';
    resizeHandle.setAttribute('role', 'separator');
    resizeHandle.setAttribute('aria-orientation', 'vertical');
    resizeHandle.setAttribute('aria-label', camLabel('project.Resize CAM panel', 'Resize CAM panel'));
    resizeHandle.title = camLabel('project.Resize CAM panel', 'Resize CAM panel');
    resizeHandle.tabIndex = 0;
    viewport.append(resizeHandle);
    const minWidth = 220;
    const maxWidth = () => Math.max(minWidth, viewport.clientWidth - (viewport.clientWidth >= 660 ? 316 : 24));
    const clamp = (width: number) => Math.round(Math.min(maxWidth(), Math.max(minWidth, width)));

    const placeResize = () => {
        if (ui.width !== undefined) panel.style.width = clamp(ui.width) + 'px';
        const host = viewport.getBoundingClientRect();
        const rect = panel.getBoundingClientRect();
        resizeHandle.setAttribute('aria-valuemin', String(minWidth));
        resizeHandle.setAttribute('aria-valuemax', String(maxWidth()));
        resizeHandle.setAttribute('aria-valuenow', String(clamp(rect.width)));
        if (stockSurface)
            stockSurface.style.left = host.width >= 660 ? Math.min(rect.width + 16, host.width - 300) + 'px' : '';
        // Keep the entire resize target outside the panel's scrollbar.
        resizeHandle.style.left = `${rect.right - host.left + viewport.scrollLeft}px`;
        resizeHandle.style.top = `${rect.top - host.top + viewport.scrollTop}px`;
        resizeHandle.style.height = `${rect.height}px`;
    };
    resizeHandle.addEventListener('keydown', (event) => {
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        const width = panel.getBoundingClientRect().width;
        const step = event.shiftKey ? 64 : 16;
        switch (event.key) {
            case 'Home':
                ui.width = minWidth;
                break;
            case 'End':
                ui.width = maxWidth();
                break;
            case 'ArrowLeft':
                ui.width = clamp(width - step);
                break;
            case 'ArrowRight':
                ui.width = clamp(width + step);
                break;
            default:
                return;
        }
        event.preventDefault();
        placeResize();
    });
    resizeHandle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        endDrag();
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = panel.getBoundingClientRect().width;
        const resize = (move: PointerEvent) => {
            ui.width = clamp(startWidth + move.clientX - startX);
            placeResize();
        };
        const stop = () => {
            window.removeEventListener('pointermove', resize);
            window.removeEventListener('pointerup', stop);
            window.removeEventListener('pointercancel', stop);
        };
        endDrag = stop;
        window.addEventListener('pointermove', resize);
        window.addEventListener('pointerup', stop);
        window.addEventListener('pointercancel', stop);
    });
    resizeHandle.addEventListener('dblclick', () => {
        ui.width = undefined;
        panel.style.width = '';
        placeResize();
    });
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(placeResize) : undefined;
    resizeObserver?.observe(panel);
    resizeObserver?.observe(viewport);
    window.addEventListener('resize', placeResize);
    if (ui.width) panel.style.width = `${ui.width}px`;
    placeResize();

    return () => {
        endDrag();
        window.removeEventListener('resize', placeResize);
        resizeObserver?.disconnect();
        resizeHandle.remove();
    };
}
