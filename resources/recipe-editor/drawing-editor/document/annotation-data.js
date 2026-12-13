import { L } from '../i18n.js';
export const annotationApp = 'MINICAD_ANNOTATION';

export function annotationData(tags) {
    const start = tags.findIndex(([code, value]) => code === 1001 && value.trim() === annotationApp);
    if (start === -1) return;
    let json = '';
    for (let i = start + 1; i < tags.length && tags[i][0] === 1000; i++) json += tags[i][1];
    try {
        const data = JSON.parse(json);
        if (data.version === 1 && data.parameters && typeof data.parameters === 'object') return data;
    } catch {
        // Keep malformed annotations in the original DXF.
    }
}

export function annotationTags(kind, parameters) {
    const json = JSON.stringify({ kind, parameters, version: 1 }).replace(
        /[^\x00-\x7f]/g,
        (char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'),
    );
    if (json.length > 12000) throw Error(L('Annotation text is too long'));
    return [[1001, annotationApp], ...json.match(/.{1,240}/g).map((chunk) => [1000, chunk])];
}
