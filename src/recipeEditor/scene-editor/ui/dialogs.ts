import { element } from '../../shared/core/dom.js';

// Confirmation modal used by destructive actions and a shared focus trap.
export function createDialogs() {
    /** @type {(() => void) | null} */
    let pendingConfirm: (() => void) | null = null;
    /** @type {Element | null} */
    let previousFocus: Element | null = null;

    /**
     * @param {string} message
     * @param {() => void} action
     */
    function confirmDialog(message: string, action: () => void) {
        pendingConfirm = action;
        if (element('confirm').hidden) previousFocus = document.activeElement;
        element('confirm-title').textContent = message;
        element('confirm').hidden = false;
        element('confirm-cancel').focus();
    }

    /** @param {boolean} run */
    function closeConfirm(run: boolean) {
        const action = pendingConfirm;
        pendingConfirm = null;
        element('confirm').hidden = true;
        if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus();
        previousFocus = null;
        if (run && action) action();
    }

    /**
     * @param {Element} node
     * @returns {node is HTMLElement}
     */
    function isFocusable(node: Element): node is HTMLElement {
        if (!(node instanceof HTMLElement)) return false;
        const disabled = 'disabled' in node && Boolean(node.disabled);
        return !disabled && node.offsetParent !== null;
    }

    /**
     * @param {HTMLElement} container
     * @param {KeyboardEvent} event
     */
    function trapFocus(container: HTMLElement, event: KeyboardEvent) {
        const focusable = [
            ...container.querySelectorAll('button, input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        ].filter(isFocusable);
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
