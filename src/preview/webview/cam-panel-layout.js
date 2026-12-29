import { camLabel } from './cam-parameters.js';

/**
 * @param {HTMLElement} viewport
 * @param {HTMLElement} panel
 * @param {HTMLElement|null} stockSurface
 * @param {{width?:number}} ui
 */
export function attachPanelResize(viewport, panel, stockSurface, ui) {
    let endDrag = () => {};
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'cam-panel-resize';
    resizeHandle.setAttribute('role', 'separator');
    resizeHandle.setAttribute('aria-orientation', 'vertical');
    resizeHandle.setAttribute('aria-label', camLabel('project.Resize CAM panel', 'Resize CAM panel'));
    resizeHandle.title = camLabel('project.Resize CAM panel', 'Resize CAM panel');
    viewport.append(resizeHandle);
    const placeResize = () => {
        const host = viewport.getBoundingClientRect();
        const rect = panel.getBoundingClientRect();
        if (stockSurface)
            stockSurface.style.left = host.width >= 660 ? Math.min(rect.width + 16, host.width - 300) + 'px' : '';
        resizeHandle.style.left = `${rect.right - host.left + viewport.scrollLeft - 3}px`;
        resizeHandle.style.top = `${rect.top - host.top + viewport.scrollTop}px`;
        resizeHandle.style.height = `${rect.height}px`;
    };
    resizeHandle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return;
        endDrag();
        event.preventDefault();
        const startX = event.clientX;
        const startWidth = panel.getBoundingClientRect().width;
        const maxWidth = Math.max(220, viewport.clientWidth - (viewport.clientWidth >= 660 ? 316 : 24));
        /** @param {PointerEvent} move */
        const resize = (move) => {
            ui.width = Math.round(Math.min(maxWidth, Math.max(220, startWidth + move.clientX - startX)));
            panel.style.width = `${ui.width}px`;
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
