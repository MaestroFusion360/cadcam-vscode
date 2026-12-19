export function diagnosticsResize(handle, panel, controls, state, save) {
    let drag;
    let preferredHeight = Number.isFinite(state.diagnosticsHeight) ? state.diagnosticsHeight : undefined;

    function limits() {
        const height = document.body.clientHeight;
        const controlsHeight = controls.reduce((sum, element) => sum + element.offsetHeight, 0);
        const available = height - controlsHeight - handle.offsetHeight - 80;
        const max = Math.max(0, Math.min(Math.floor(height * 0.65), available));
        return { min: Math.min(32, max), max };
    }

    function layout() {
        if (handle.hidden) return;
        const { min, max } = limits();
        if (preferredHeight !== undefined) {
            panel.dataset.resized = '';
            panel.style.height = `${Math.max(min, Math.min(max, preferredHeight))}px`;
        }
        handle.setAttribute('aria-valuemin', String(min));
        handle.setAttribute('aria-valuemax', String(max));
        handle.setAttribute('aria-valuenow', String(Math.max(min, Math.min(max, panel.offsetHeight))));
    }

    function setHeight(height) {
        const { min, max } = limits();
        preferredHeight = Math.max(min, Math.min(max, height));
        layout();
    }

    function persist() {
        if (preferredHeight === undefined) return;
        state.diagnosticsHeight = preferredHeight;
        save();
    }

    handle.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 || drag) return;
        handle.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, y: event.clientY, height: panel.offsetHeight };
    });
    handle.addEventListener('pointermove', (event) => {
        if (drag?.id === event.pointerId) setHeight(drag.height + drag.y - event.clientY);
    });
    handle.addEventListener('lostpointercapture', (event) => {
        if (drag?.id !== event.pointerId) return;
        drag = undefined;
        persist();
    });
    handle.addEventListener('keydown', (event) => {
        const { min, max } = limits();
        const heights = {
            ArrowUp: panel.offsetHeight + 16,
            ArrowDown: panel.offsetHeight - 16,
            Home: min,
            End: max,
        };
        if (!Object.hasOwn(heights, event.key)) return;
        event.preventDefault();
        setHeight(heights[event.key]);
        persist();
    });
    const observer = new ResizeObserver(layout);
    for (const element of [document.body, ...controls]) observer.observe(element);
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true });

    return (visible) => {
        handle.hidden = !visible;
        if (visible) layout();
        else {
            delete panel.dataset.resized;
            panel.style.height = '';
        }
    };
}
