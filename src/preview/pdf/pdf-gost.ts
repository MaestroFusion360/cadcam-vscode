import type { TextRun } from '@mlightcad/cad-pdf-plugin-headless';
import { libreCadFont } from '../../../resources/recipe-editor/drawing-editor/geometry/lff.js';
import { readFile, readdir } from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gostGlyphs } from '../../../resources/recipe-editor/drawing-editor/geometry/gost.js';
import { ShxFont } from '@mlightcad/shx-parser';

const bundled = fileURLToPath(new URL('../../../resources/fonts/', import.meta.url));

export async function loadGostFont(style: string, directories: string[] = []) {
    const available = [];
    for (const directory of directories.length ? directories : [bundled]) {
        try {
            available.push({ directory, files: await readdir(directory) });
        } catch {
            // A missing custom folder must not hide the bundled OpenGost fallback.
        }
    }
    for (const { directory, files } of available) {
        const file = files.find((name) => name.toUpperCase() === style.toUpperCase() + '.SHX');
        if (!file) continue;
        const bytes = await readFile(path.join(directory, file));
        return new ShxFont(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    }
    const fallback = 'lc_opengost-' + style[5].toLowerCase() + 'r.lff';
    for (const { directory, files } of available) {
        const file = files.find((name) => name.toLowerCase() === fallback);
        if (!file) continue;
        const data = await readFile(path.join(directory, file));
        return new ShxFont(libreCadFont(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)));
    }
}

export function gostLayout(
    font: ShxFont | undefined,
    run: TextRun,
    height: number,
    scale: number,
    angle: number,
    asStrokes?: boolean,
) {
    if (!font) return;
    const layout = gostGlyphs(font, run.text);
    if (!layout || !run.width || !(run.width > 0)) return;
    const { glyphs, advance, cap } = layout;
    const sx = (run.width * scale) / advance;
    const sy = height / cap;
    if (!asStrokes) return { widthFactor: sx / sy };
    const cos = Math.cos(run.rotation);
    const sin = Math.sin(run.rotation);
    const shear = Math.tan(angle);
    const lines = [];
    let offset = 0;
    for (const glyph of glyphs) {
        for (const points of glyph.polylines) {
            if (points.length < 2) continue;
            lines.push(
                points.map(({ x, y }) => {
                    const v = y * sy;
                    const u = (offset + x) * sx + v * shear;
                    return {
                        x: run.position.x * scale + u * cos - v * sin,
                        y: run.position.y * scale + u * sin + v * cos,
                    };
                }),
            );
        }
        offset += glyph.lastPoint.x;
    }
    return { lines };
}
