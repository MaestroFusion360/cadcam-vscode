// The box origin is its upper left corner in drawing coordinates.
export function textArea([x1, y1], [x2, y2]) {
    return { p: [Math.min(x1, x2), Math.max(y1, y2)], width: Math.abs(x2 - x1), boxHeight: Math.abs(y2 - y1) };
}

export function encodeMText(text) {
    return text.replace(/[\\{}]/g, '\\$&').replace(/\r?\n/g, '\\P');
}

export function decodeMText(text) {
    return text.replace(/\\([P\\{}])/g, (_, value) => (value === 'P' ? '\n' : value));
}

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
