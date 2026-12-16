// @ts-check
import { element } from '../../js/core/dom.js';

// Confirmation modal used by destructive actions and a shared focus trap.
export function createDialogs() {
    let pendingConfirm = null;
    let previousFocus = null;

    function confirmDialog(message, action) {
        pendingConfirm = action;
        if (element('confirm').hidden) previousFocus = document.activeElement;
        element('confirm-title').textContent = message;
        element('confirm').hidden = false;
        element('confirm-cancel').focus();
    }

    function closeConfirm(run) {
        const action = pendingConfirm;
        pendingConfirm = null;
        element('confirm').hidden = true;
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
        previousFocus = null;
        if (run && action) action();
    }

    function trapFocus(container, event) {
        const focusable = [
            ...container.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        ].filter((node) => !node.disabled && node.offsetParent !== null);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!container.contains(document.activeElement)) {
            event.preventDefault();
            first.focus();
            return;
        }
        if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }

    return { closeConfirm, confirmDialog, trapFocus };
}
