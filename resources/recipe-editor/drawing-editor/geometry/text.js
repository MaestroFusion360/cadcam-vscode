// @ts-check
// The box origin is its upper left corner in drawing coordinates.
/**
 * @param {readonly [number, number]} first
 * @param {readonly [number, number]} second
 * @returns {{p: import("../../types.js").Point2, width: number, boxHeight: number}}
 */
export function textArea([x1, y1], [x2, y2]) {
    return { p: [Math.min(x1, x2), Math.max(y1, y2)], width: Math.abs(x2 - x1), boxHeight: Math.abs(y2 - y1) };
}

/**
 * @param {string} text
 */
export function encodeMText(text) {
    return text.replace(/[\\{}]/g, '\\$&').replace(/\r?\n/g, '\\P');
}

/**
 * @param {string} text
 */
export function decodeMText(text) {
    return text.replace(/\\([P\\{}])/g, (_, value) => (value === 'P' ? '\n' : value));
}

/**
 * @param {string} text
 * @param {number | undefined} width
 * @param {(text: string) => number} measure
 */
export function wrapText(text, width, measure) {
    return text.split('\n').flatMap((paragraph) => {
        if (!width || measure(paragraph) <= width) return [paragraph];
        const lines = [];
        let line = '';
        for (const word of paragraph.match(/\s+|\S+/g) ?? []) {
            if (line && measure(line + word) > width) {
                lines.push(line.trimEnd());
                line = '';
            }
            if (!line && !word.trim()) continue;
            for (const letter of word) {
                if (line && measure(line + letter) > width) {
                    lines.push(line.trimEnd());
                    line = '';
                }
                line += letter;
            }
        }
        if (line || !lines.length) lines.push(line.trimEnd());
        return lines;
    });
}

/**
 * @param {{ text: string, underline?: boolean, italic?: boolean, bold?: boolean, gostFont?: string }} entity
 * @returns {string}
 */
export function styledText(entity) {
    let text = encodeMText(entity.text);
    if (entity.underline) text = '\\L' + text + '\\l';
    if (entity.italic) text = '{\\Q12;' + text + '}';
    if (entity.bold) text = '{\\f' + (entity.gostFont || 'Arial').replace(/[{};|\\]/g, '') + '|b1|i0;' + text + '}';
    return text;
}

/**
 * @param {string} raw
 */
export function readStyledText(raw) {
    const bold = /^\{\\f[^;]+\|b1\|i0;([\s\S]*)\}$/.exec(raw);
    const italic = /^\{\\Q12;([\s\S]*)\}$/.exec(bold?.[1] ?? raw);
    const content = italic?.[1] ?? bold?.[1] ?? raw;
    const underline = /^\\L([\s\S]*)\\l$/.exec(content);
    return {
        text: decodeMText(underline?.[1] ?? content),
        ...(bold && { bold: true }),
        ...(italic && { italic: true }),
        ...(underline && { underline: true }),
    };
}
