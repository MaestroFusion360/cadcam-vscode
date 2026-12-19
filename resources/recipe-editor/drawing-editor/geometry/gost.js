// @ts-check
import { ShxFont } from '@mlightcad/shx-parser';

const fonts = new Map();

export function registerDrawingFont(bytes, name, aliases) {
    const font = new ShxFont(bytes);
    for (const alias of aliases) fonts.set(alias.toLowerCase(), font);
}

// KOMPAS unifonts store the engineering diameter at U+2205.
export function gostGlyphs(font, text) {
    const normalized = text
        .replace(/%%c|[\u2300\u00d8]/gi, '\u2205')
        .replace(/%%p/gi, '\u00b1')
        .replace(/%%d/gi, '\u00b0');
    const glyphs = Array.from(normalized, (char) => font.getCharShape(char.codePointAt(0), 1));
    if (glyphs.some((g) => !(g?.lastPoint?.x > 0))) return;
    const advance = glyphs.reduce((sum, g) => sum + g.lastPoint.x, 0);
    const cap = font.getCharShape(72, 1)?.bbox.maxY ?? 0.75;
    if (cap > 0) return { glyphs, advance, cap };
}

export function hasStrokeFont(name) {
    return fonts.has(name.toLowerCase());
}

export function gostText(entity) {
    const font = fonts.get(entity.gostFont?.split(/[\\/]/).at(-1).toLowerCase());
    if (!font || !entity.text || entity.text.includes('\n')) return;
    const run = gostGlyphs(font, entity.text);
    if (!run) return;
    const sy = entity.height / run.cap;
    const sx = sy * (entity.widthFactor ?? 1);
    const shear = Math.tan(entity.oblique ?? 0);
    return { glyphs: run.glyphs, sx, sy, shear, width: run.advance * sx };
}
