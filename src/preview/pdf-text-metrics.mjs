import { readFile } from 'node:fs/promises';
import opentype from 'opentype.js';

function parseFont(bytes) {
    return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function capRatio(font) {
    const cap = font.tables.os2?.sCapHeight;
    if (cap > 0) return cap / font.unitsPerEm;
    for (const char of ['H', 'A', 'Н', 'А']) {
        const glyph = font.charToGlyph(char);
        const top = glyph.getBoundingBox().y2;
        if (glyph.index > 0 && top > 0) return top / font.unitsPerEm;
    }
}

export async function pdfTextMetrics(fontObjects, labels) {
    // These are also the fallback fonts used by the built-in DXF viewer.
    const substitutes = await Promise.all(
        ['latin', 'cyrillic'].map(async (subset) =>
            parseFont(await readFile(new URL(`./arimo-${subset}-400-normal.woff`, import.meta.url))),
        ),
    );
    const targetCap = capRatio(substitutes[0]);
    const sourceCaps = new Map();
    for (const id of new Set(labels.map(({ fontId }) => fontId).filter(Boolean))) {
        if (!fontObjects.has(id)) continue;
        const data = fontObjects.get(id)?.data;
        if (!data?.length) continue;
        try {
            const ratio = capRatio(parseFont(data));
            if (Number.isFinite(ratio) && ratio > 0) sourceCaps.set(id, ratio);
        } catch {
            // Some embedded PDF subsets cannot be parsed as OpenType.
        }
    }

    return (run, scale) => {
        const height = run.height * scale * (sourceCaps.get(run.fontId) ?? targetCap);
        let advance = 0;
        for (const char of run.text) {
            const font = substitutes.find((font) => font.charToGlyphIndex(char) > 0);
            if (!font) {
                advance = 0;
                break;
            }
            advance += font.charToGlyph(char).advanceWidth / font.unitsPerEm;
        }
        const naturalWidth = (advance * height) / targetCap;
        return {
            height,
            widthFactor: run.width > 0 && naturalWidth > 0 ? (run.width * scale) / naturalWidth : run.widthFactor,
        };
    };
}
