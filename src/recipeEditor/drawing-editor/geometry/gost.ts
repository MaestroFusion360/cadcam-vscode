import { ShxFont } from '@mlightcad/shx-parser';

/** @type {Map<string, ShxFont>} */
const fonts: Map<string, ShxFont> = new Map();

/** @param {ArrayBuffer} bytes @param {string} _name @param {string[]} aliases */
export function registerDrawingFont(bytes: ArrayBuffer, _name: string, aliases: string[]) {
    const font = new ShxFont(bytes);
    for (const alias of aliases) fonts.set(alias.toLowerCase(), font);
}

// KOMPAS unifonts store the engineering diameter at U+2205.
/** @param {ShxFont} font @param {string} text */
export function gostGlyphs(font: ShxFont, text: string) {
    const normalized = text
        .replace(/%%c|[\u2300\u00d8]/gi, '\u2205')
        .replace(/%%p/gi, '\u00b1')
        .replace(/%%d/gi, '\u00b0');
    const glyphs = [];
    for (const char of normalized) {
        const code = char.codePointAt(0);
        const glyph = code === undefined ? undefined : font.getCharShape(code, 1);
        if (!glyph?.lastPoint || !(glyph.lastPoint.x > 0)) return;
        glyphs.push({ polylines: glyph.polylines, lastPoint: glyph.lastPoint });
    }
    const advance = glyphs.reduce((sum, g) => sum + g.lastPoint.x, 0);
    const cap = font.getCharShape(72, 1)?.bbox.maxY ?? 0.75;
    if (cap > 0) return { glyphs, advance, cap };
}

/** @param {string} name */
export function hasStrokeFont(name: string) {
    return fonts.has(name.toLowerCase());
}

/** @param {{ gostFont?: string, text?: string, height: number, widthFactor?: number, oblique?: number }} entity */
export function gostText(entity: {
    gostFont?: string;
    text?: string;
    height: number;
    widthFactor?: number;
    oblique?: number;
}) {
    const name = entity.gostFont?.split(/[\\/]/).at(-1);
    const font = name === undefined ? undefined : fonts.get(name.toLowerCase());
    if (!font || !entity.text || entity.text.includes('\n')) return;
    const run = gostGlyphs(font, entity.text);
    if (!run) return;
    const sy = entity.height / run.cap;
    const sx = sy * (entity.widthFactor ?? 1);
    const shear = Math.tan(entity.oblique ?? 0);
    return { glyphs: run.glyphs, sx, sy, shear, width: run.advance * sx };
}
