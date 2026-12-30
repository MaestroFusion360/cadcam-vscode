import { addControlIcon } from './control-icons.js';

/**
 * @param {string} label
 * @param {string} icon
 */
export function createToolButton(label: string, icon: string) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    addControlIcon(button, icon);
    return button;
}
