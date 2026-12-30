import { required } from '../document/required.js';
// LibreCAD stores bulges on the destination vertex. Convert them to short
// chords for the stroke renderer only. The source LFF and DXF are unchanged.
type Point2 = import('../../types.js').Point2;

/**
 * @param {Point2[]} path
 * @param {number} x
 * @param {number} y
 * @param {number} bulge
 */
function addVertex(path: Point2[], x: number, y: number, bulge: number) {
    if (path.length && Math.abs(bulge) > 1e-6) {
        const [u, v] = required(path[path.length - 1]);
        const k = (1 / bulge - bulge) / 4;
        const cx = (u + x) / 2 - k * (y - v);
        const cy = (v + y) / 2 + k * (x - u);
        const sweep = 4 * Math.atan(bulge);
        const count = Math.ceil(Math.abs(sweep) * 12);
        for (let i = 1; i < count; i++) {
            const a = (sweep * i) / count;
            path.push([
                cx + (u - cx) * Math.cos(a) - (v - cy) * Math.sin(a),
                cy + (u - cx) * Math.sin(a) + (v - cy) * Math.cos(a),
            ]);
        }
    }
    path.push([x, y]);
}

// MLightCAD accepts SHX stroke programs. Build a Unicode program in memory
// so the preview, drawing editor and PDF export use identical advances.
/**
 * @param {ArrayBuffer} data
 * @returns {ArrayBuffer}
 */
export function libreCadFont(data: ArrayBuffer): ArrayBuffer {
    /** @type {Map<number, Point2[][]>} */
    const glyphs: Map<number, Point2[][]> = new Map();
    let spacing = 0;
    let space = 0;
    /** @type {Point2[][] | undefined} */
    let glyph: Point2[][] | undefined;
    for (const raw of new TextDecoder().decode(data).split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        if (line.startsWith('#')) {
            const value = Number(line.split(':')[1]);
            if (Number.isFinite(value)) {
                if (/^#\s*LetterSpacing:/i.test(line)) spacing = value;
                if (/^#\s*WordSpacing:/i.test(line)) space = value;
            }
        } else if (line.startsWith('[')) {
            const code = parseInt(line.slice(1), 16);
            glyph = undefined;
            if (code > 32 && code <= 65535) {
                glyph = [];
                glyphs.set(code, glyph);
            }
        } else if (glyph && line.startsWith('C')) {
            const parent = glyphs.get(parseInt(line.slice(1), 16));
            if (parent && parent !== glyph) glyph.push(...parent);
        } else if (glyph) {
            /** @type {Point2[]} */
            const path: Point2[] = [];
            for (const vertex of line.split(';')) {
                const [x, y, a] = vertex.split(',');
                if (Number.isFinite(Number(x)) && Number.isFinite(Number(y)))
                    addVertex(path, Number(x), Number(y), Number(a?.replace(/^A/, '')) || 0);
            }
            if (path.length > 1) glyph.push(path);
        }
    }
    if (!glyphs.size) throw new Error('Empty LibreCAD font');
    const capital = glyphs.get(65) || glyphs.get(72) || glyphs.values().next().value;
    if (!capital) throw new Error('Empty LibreCAD font');
    const cap = capital.flat().reduce((h, p) => Math.max(h, p[1]), 0) || 9;
    const unit = 120 / cap;
    const bytes = [...new TextEncoder().encode('AutoCAD-86 unifont 1.0\r\n'), 26];
    /**
     * @param {number} n
     * @returns {number[]}
     */
    const word = (n: number): number[] => [n & 255, n >> 8];
    const info = [76, 70, 70, 0, 120, 40, 0, 0, 0, 0];
    bytes.push(...word(glyphs.size + 2), 0, 0, ...word(info.length), ...info);
    glyphs.set(32, []);
    for (const [code, paths] of glyphs) {
        const program = [0];
        let u = 0,
            v = 0,
            right = 0;
        /**
         * @param {number} x
         * @param {number} y
         */
        function move(x: number, y: number) {
            const dx = Math.round(x * unit) - u,
                dy = Math.round(y * unit) - v;
            const steps = Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / 127);
            if (steps > 256) throw new Error('Invalid LFF coordinate');
            for (let i = 1; i <= steps; i++) {
                /**
                 * @param {number} delta
                 * @returns {number}
                 */
                const step = (delta: number): number =>
                    Math.round((delta * i) / steps) - Math.round((delta * (i - 1)) / steps);
                program.push(8, step(dx), step(dy));
            }
            u += dx;
            v += dy;
        }
        for (const path of paths) {
            program.push(2);
            move(required(path[0])[0], required(path[0])[1]);
            program.push(1);
            for (const [x, y] of path) {
                move(x, y);
                right = Math.max(right, x);
            }
        }
        program.push(2);
        move(code === 32 ? space || cap / 2 : right + spacing, 0);
        program.push(0);
        if (program.length > 65535) throw new Error('Oversized LFF glyph');
        bytes.push(...word(code), ...word(program.length));
        for (const byte of program) bytes.push(byte);
    }
    return Uint8Array.from(bytes).buffer;
}
