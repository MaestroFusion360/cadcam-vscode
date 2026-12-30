import { loadDrawingFonts } from '../geometry/font-programs.js';
import { gostText, registerDrawingFont } from '../geometry/gost.js';

/** @type {Set<string>} */
const loaded: Set<string> = new Set();
/** @param {string} source */
export function loadFonts(source: string) {
    return loadDrawingFonts(registerDrawingFont, undefined, source.toLowerCase(), loaded);
}

/**
 * @param {CanvasRenderingContext2D} context
 * @param {NonNullable<ReturnType<typeof gostText>>} run
 * @param {number} zoom
 * @param {number} pen
 * @param {number} baseline
 */
export function strokeRun(
    context: CanvasRenderingContext2D,
    run: NonNullable<ReturnType<typeof gostText>>,
    zoom: number,
    pen: number,
    baseline: number,
) {
    context.lineCap = 'round';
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

// The same lines and stacked deviations are used by the dialog and drawing.
/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {{ text?: string, stack?: Partial<NonNullable<import('../types.js').TextShape['stack']>> }} label
 * @param {string | undefined} font
 * @param {number} height
 */
export function drawInscription(
    ctx: CanvasRenderingContext2D,
    label: { text?: string; stack?: Partial<NonNullable<import('../types.js').TextShape['stack']>> },
    font: string | undefined,
    height: number,
    align = 'left',
    maxWidth = Infinity,
) {
    ctx.save();
    const [main, ...notes] = (label.text ?? '').split('\n');
    const stack = label.stack;
    /** @param {string} text @param {number} size */
    function segment(text: string, size: number) {
        const run = gostText({ text, height: size, gostFont: font });
        ctx.font = size + 'px sans-serif';
        const width = run?.width ?? ctx.measureText(text).width;
        return {
            width,
            /** @param {number} x @param {number} y */
            draw(x: number, y: number) {
                if (!text) return;
                if (run) {
                    ctx.beginPath();
                    ctx.lineWidth = Math.max(0.7, size / 12);
                    strokeRun(ctx, run, 1, x, y + size / 2);
                    ctx.stroke();
                } else {
                    ctx.font = size + 'px sans-serif';
                    ctx.textAlign = 'left';
                    ctx.textBaseline = 'middle';
                    ctx.fillText(text, x, y);
                }
            },
        };
    }
    const body = segment(main, height);
    const small = height * (stack?.scale ?? 0.7);
    const upper = segment(stack?.top ?? '', small);
    const lower = segment(stack?.bottom ?? '', small);
    const end = segment(stack?.end ?? '', height);
    const column = Math.max(upper.width, lower.width);
    const width = body.width + column + end.width;
    const rows = notes.map((text) => segment(text, height));
    const widest = rows.reduce((w, row) => Math.max(w, row.width), width);
    const scale = Math.min(1, maxWidth / (widest || 1));
    ctx.scale(scale, scale);
    const x = align === 'center' ? -width / 2 : 0;
    body.draw(x, 0);
    upper.draw(x + body.width, -small * 0.68);
    lower.draw(x + body.width, small * 0.68);
    end.draw(x + body.width + column, 0);
    rows.forEach((row, index) => row.draw(align === 'center' ? -row.width / 2 : 0, (index + 1) * height * 1.6));
    ctx.restore();
}
