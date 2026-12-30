import type { TextRun } from '@mlightcad/cad-pdf-plugin-headless';
export interface FontObjects {
    has(id: string): boolean;
    get(id: string): { name?: string; data?: Uint8Array<ArrayBuffer> } | undefined;
}
import { readFile } from 'node:fs/promises';
import opentype from 'opentype.js';

function parseFont(bytes: Uint8Array<ArrayBuffer>) {
    return opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
}

function capRatio(font: opentype.Font) {
    const cap = font.tables.os2?.sCapHeight;
    if (cap !== undefined && cap > 0) return cap / font.unitsPerEm;
    for (const char of ['H', 'A', 'Н', 'А']) {
        const glyph = font.charToGlyph(char);
        const top = glyph.getBoundingBox().y2;
        if (glyph.index > 0 && top > 0) return top / font.unitsPerEm;
    }
}

export async function pdfTextMetrics(fontObjects: FontObjects, labels: TextRun[]) {
    // These are also the fallback fonts used by the built-in DXF viewer.
    const substitutes = await Promise.all(
        ['latin', 'cyrillic'].map(async (subset) =>
            parseFont(await readFile(new URL(`./arimo-${subset}-400-normal.woff`, import.meta.url))),
        ),
    );
    const targetCap = capRatio(substitutes[0]);
    if (!targetCap) throw new Error('Missing Arimo capital height');
    const sourceCaps = new Map<string, number>();
    for (const id of new Set(labels.map(({ fontId }) => fontId).filter(Boolean))) {
        if (!id || !fontObjects.has(id)) continue;
        const data = fontObjects.get(id)?.data;
        if (!data?.length) continue;
        try {
            const ratio = capRatio(parseFont(data));
            if (ratio !== undefined && Number.isFinite(ratio) && ratio > 0) sourceCaps.set(id, ratio);
        } catch {
            // Some embedded PDF subsets cannot be parsed as OpenType.
        }
    }

    return (run: TextRun, scale: number) => {
        const height = run.height * scale * (sourceCaps.get(run.fontId ?? '') ?? targetCap);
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
            widthFactor:
                run.width !== undefined && run.width > 0 && naturalWidth > 0
                    ? (run.width * scale) / naturalWidth
                    : run.widthFactor,
        };
    };
}
