export function traceGestures(
    canvas: HTMLCanvasElement,
    rotate: (dx: number, dy: number) => void,
    pick: (event: PointerEvent) => void,
    signal: AbortSignal,
) {
    let drag: { id: number; x: number; y: number; moved: boolean } | undefined;
    function start(event: PointerEvent) {
        drag = undefined;
        if (!event.isPrimary || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    }
    function move(event: PointerEvent) {
        if (!drag || drag.id !== event.pointerId) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) <= 4) return;
        drag.moved = true;
        drag.x = event.clientX;
        drag.y = event.clientY;
        const scale = Math.PI / Math.max(1, canvas.clientHeight);
        rotate(dx * scale, dy * scale);
    }
    function end(event: PointerEvent) {
        if (!drag || drag.id !== event.pointerId) return;
        const click =
            event.type === 'pointerup' &&
            !drag.moved &&
            Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= 4;
        drag = undefined;
        if (click) pick(event);
    }
    canvas.addEventListener('pointerdown', start, { signal });
    canvas.addEventListener('pointermove', move, { signal });
    canvas.addEventListener('pointerup', end, { signal });
    canvas.addEventListener('pointercancel', end, { signal });
    canvas.addEventListener('lostpointercapture', end, { signal });
}
