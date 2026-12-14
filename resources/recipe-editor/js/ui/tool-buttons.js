// @ts-check
import { addControlIcon } from './control-icons.js';

export function createToolButton(label, icon, icons) {
    const button = document.createElement('button');
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label', label);
    addControlIcon(button, icon, icons);
    return button;
}
