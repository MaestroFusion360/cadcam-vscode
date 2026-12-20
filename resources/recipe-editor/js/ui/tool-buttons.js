// @ts-check
import { addControlIcon } from './control-icons.js';

/**
 * @param {string} label
 * @param {string} icon
 */
export function createToolButton(label, icon) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    addControlIcon(button, icon);
    return button;
}
