// @ts-check
/** @import { Label, Status } from '../../types.js' */
import { element } from '../../js/core/dom.js';

// Copies the inspection report to the clipboard, with an execCommand fallback
// for webviews where the async clipboard permission is unavailable.
/**
 * @param {object} deps
 * @param {Label} deps.L
 * @param {Status} deps.status
 */
export function createJsonPanel({ L, status }) {
    async function copyJson() {
        const json = element('json');
        try {
            await navigator.clipboard.writeText(json.value);
            status(L('Recipe JSON copied.'), 'ok');
        } catch {
            try {
                json.focus();
                json.select();
                document.execCommand('copy');
                status(L('Recipe JSON copied.'), 'ok');
            } catch {
                status(L('Copy failed.'), 'error');
            }
        }
    }

    return { copyJson };
}
