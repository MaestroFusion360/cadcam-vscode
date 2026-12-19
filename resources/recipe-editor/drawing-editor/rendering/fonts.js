import { loadDrawingFonts } from '../geometry/font-programs.js';
import { registerDrawingFont } from '../geometry/gost.js';

const loaded = new Set();
export function loadFonts(source) {
    return loadDrawingFonts(registerDrawingFont, undefined, source.toLowerCase(), loaded);
}

export function strokeRun(context, run, zoom, pen, baseline) {
    const { glyphs, sx, sy, shear } = run;
    for (const glyph of glyphs) {
        for (const path of glyph.polylines) {
            for (const [index, point] of path.entries()) {
                const y = point.y * sy;
                const x = pen + point.x * sx + shear * y;
                if (index === 0) context.moveTo(x * zoom, (baseline - y) * zoom);
                else context.lineTo(x * zoom, (baseline - y) * zoom);
            }
        }
        pen += glyph.lastPoint.x * sx;
    }
}
