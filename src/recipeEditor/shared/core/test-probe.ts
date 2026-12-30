import type { DebugHostMessage } from './messages.js';

/**
 * Executes a test-only DOM action requested by the extension host.
 * Only enabled when the host explicitly opts in with `debug: true` in `init`.
 *
 * @param {DebugHostMessage} request
 */
export function performDebugAction(request: DebugHostMessage) {
    if (request.action === 'click') {
        const target = request.selector ? document.querySelector(request.selector) : null;
        if (target instanceof HTMLElement) target.click();
        return;
    }
    if (request.action === 'set-value') {
        const target = request.selector ? document.querySelector(request.selector) : null;
        if (
            request.value !== undefined &&
            (target instanceof HTMLInputElement ||
                target instanceof HTMLSelectElement ||
                target instanceof HTMLTextAreaElement)
        ) {
            target.value = request.value;
            target.dispatchEvent(new Event('input', { bubbles: true }));
            target.dispatchEvent(new Event('change', { bubbles: true }));
        }
        return;
    }
    if (request.action === 'click-at') {
        const target = request.selector ? document.querySelector(request.selector) : null;
        if (target instanceof HTMLElement && typeof request.x === 'number' && typeof request.y === 'number') {
            const rect = target.getBoundingClientRect();
            const init = {
                bubbles: true,
                cancelable: true,
                clientX: rect.left + request.x,
                clientY: rect.top + request.y,
                button: 0,
                buttons: 1,
                pointerId: 1,
                pointerType: 'mouse',
                isPrimary: true,
            };
            target.dispatchEvent(new PointerEvent('pointerdown', init));
            target.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }));
        }
        return;
    }
    if (request.action === 'wheel') {
        const target = request.selector ? document.querySelector(request.selector) : null;
        if (target instanceof HTMLElement) {
            const rect = target.getBoundingClientRect();
            target.dispatchEvent(
                new WheelEvent('wheel', {
                    deltaY: request.deltaY ?? -100,
                    clientX: rect.left + rect.width / 2,
                    clientY: rect.top + rect.height / 2,
                    bubbles: true,
                    cancelable: true,
                }),
            );
        }
        return;
    }
    if (request.action === 'press-key') {
        const target = request.selector ? document.querySelector(request.selector) : document.activeElement;
        if (target instanceof HTMLElement) {
            target.focus();
            target.dispatchEvent(
                new KeyboardEvent('keydown', {
                    key: request.key ?? '',
                    code: request.code,
                    ctrlKey: request.ctrlKey === true,
                    shiftKey: request.shiftKey === true,
                    altKey: request.altKey === true,
                    metaKey: request.metaKey === true,
                    bubbles: true,
                    cancelable: true,
                }),
            );
        }
    }
}
