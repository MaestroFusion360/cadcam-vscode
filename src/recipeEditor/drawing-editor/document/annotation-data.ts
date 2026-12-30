import { required } from '../document/required.js';
import { L } from '../i18n.js';
export const annotationApp = 'MINICAD_ANNOTATION';

/**
 * @param {import("../types.js").DxfTag[]} tags
 */
export function annotationData(tags: import('../types.js').DxfTag[]) {
    const start = tags.findIndex(([code, value]) => code === 1001 && value.trim() === annotationApp);
    if (start === -1) return;
    let json = '';
    for (let i = start + 1; i < tags.length && required(tags[i])[0] === 1000; i++) json += required(tags[i])[1];
    try {
        const data = JSON.parse(json);
        if (data.version === 1 && data.parameters && typeof data.parameters === 'object') return data;
    } catch {
        // Keep malformed annotations in the original DXF.
    }
}

/**
 * @param {string} kind
 * @param {object} parameters
 * @returns {import("../types.js").DxfTag[]}
 */
export function annotationTags(kind: string, parameters: object): import('../types.js').DxfTag[] {
    const json = JSON.stringify({ kind, parameters, version: 1 }).replace(
        /[\u0080-\uffff]/g,
        (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
    );
    if (json.length > 12000) throw Error(L('Annotation text is too long'));
    return [
        [1001, annotationApp],
        ...(json.match(/.{1,240}/g) ?? []).map((chunk) => [1000, chunk] as import('../types.js').DxfTag),
    ];
}
