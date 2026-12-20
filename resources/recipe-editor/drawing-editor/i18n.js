// @ts-check
import { localizeElements } from '../js/core/dom.js';
import { createTranslator } from '../js/core/i18n.js';

/** @type {Record<string, string>} */
let labels = Object.create(null);

// The host sends one label map created from the VS Code l10n bundle. Keys are
// the English source strings, so a missing translation falls back to English.
/**
 * @param {Record<string, string> | null | undefined} value
 */
export function setLabels(value) {
    labels = value && typeof value === 'object' ? value : Object.create(null);
}

export const { L, template } = createTranslator((key) => (Object.hasOwn(labels, key) ? labels[key] : undefined));

export function applyStaticLabels() {
    localizeElements(L);
}
