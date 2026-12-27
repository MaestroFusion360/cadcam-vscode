import { encodeJpeg, raster } from './raster.js';

/**
 * @typedef {{ x?: number; y?: number }} DrawingExtent
 * @typedef {{ extmin?: DrawingExtent | null; extmax?: DrawingExtent | null }} DrawingExtents
 * @typedef {{ kind: 'svg'; bytes: ArrayBuffer } | { kind: 'jpeg'; bytes: ArrayBuffer; width: number; height: number; widthMm: number; heightMm: number }} SheetExport
 */

/**
 * @param {DrawingExtents} database
 * @param {number} unit
 * @param {number[]} fallback
 */
export function drawingSheet({ extmin, extmax }, unit, fallback) {
    const [left, top, w, h] = fallback;
    const minX = extmin?.x;
    const minY = extmin?.y;
    const maxX = extmax?.x;
    const maxY = extmax?.y;
    let x = minX,
        y = maxY === undefined ? undefined : -maxY;
    let width = maxX === undefined || minX === undefined ? undefined : maxX - minX,
        height = maxY === undefined || minY === undefined ? undefined : maxY - minY;
    // Ignore unset or stale header extents when they disagree with the rendered drawing.
    if (
        x === undefined ||
        y === undefined ||
        width === undefined ||
        height === undefined ||
        ![x, y, width, height].every(Number.isFinite) ||
        width <= 0 ||
        height <= 0 ||
        // A4 frames leave a 20 mm binding margin on a 210 mm sheet (185 mm of visible frame).
        Math.abs(left - x) > Math.max(width, w) * 0.1 ||
        Math.abs(top - y) > h * 0.1 ||
        Math.abs(left + w - x - width) > w * 0.1 ||
        Math.abs(top + h - y - height) > h * 0.1
    ) {
        [x, y, width, height] = fallback;
    }
    let widthMm = width * unit,
        heightMm = height * unit;
    for (const [a, b] of [
        [841, 1189],
        [594, 841],
        [420, 594],
        [297, 420],
        [210, 297],
        [148, 210],
        [105, 148],
    ]) {
        const [sheetWidth, sheetHeight] = widthMm < heightMm ? [a, b] : [b, a];
        if (Math.abs(widthMm - sheetWidth) < 0.25 && Math.abs(heightMm - sheetHeight) < 0.25) {
            widthMm = sheetWidth;
            heightMm = sheetHeight;
            break;
        }
    }
    return { widthMm, heightMm, viewBox: [x, y, width, height] };
}

/**
 * @param {string} markup
 * @param {DrawingExtents} database
 * @param {number} unit
 * @param {string} target
 * @returns {Promise<SheetExport>}
 */
export async function exportSheet(markup, database, unit, target) {
    const svg = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
    if (svg.localName !== 'svg') throw new Error(document.body.dataset.error);
    const viewBoxAttribute = svg.getAttribute('viewBox');
    if (viewBoxAttribute === null) throw new Error(document.body.dataset.error);
    const fallback = viewBoxAttribute.trim().split(/\s+/).map(Number);
    const { widthMm, heightMm, viewBox } = drawingSheet(database, unit, fallback);
    svg.setAttribute('width', widthMm + 'mm');
    svg.setAttribute('height', heightMm + 'mm');
    svg.setAttribute('viewBox', viewBox.join(' '));
    svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    // The renderer resolves some ByLayer colours using the dark interactive view.
    const background = svg.firstElementChild;
    if (background?.localName === 'rect') background.remove();
    for (const attr of ['stroke', 'fill']) {
        for (const node of svg.querySelectorAll('[' + attr + '="#ffffff" i]')) node.setAttribute(attr, '#000000');
    }
    if (background?.localName === 'rect') {
        ['x', 'y', 'width', 'height'].forEach((key, i) => background.setAttribute(key, String(viewBox[i])));
        svg.prepend(background);
    }
    // A screen hairline is one CSS pixel. Give it a physical width before rasterization.
    for (const line of svg.querySelectorAll('[vector-effect="non-scaling-stroke"][stroke-width="1"]')) {
        line.removeAttribute('vector-effect');
        line.setAttribute('stroke-width', String(Math.min(0.25, Math.max(widthMm, heightMm) / 200) / unit));
    }
    const source = new XMLSerializer().serializeToString(svg);
    if (target === 'svg') return { kind: 'svg', bytes: new TextEncoder().encode(source).buffer };
    const url = URL.createObjectURL(new Blob([source], { type: 'image/svg+xml' }));
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const { canvas, context } = raster(widthMm, heightMm, 300 / 25.4);
        if (!context) throw new Error(document.body.dataset.error);
        context.drawImage(image, 0, 0, widthMm, heightMm);
        const jpeg = await encodeJpeg(canvas);
        return { kind: 'jpeg', bytes: jpeg.bytes, width: jpeg.width, height: jpeg.height, widthMm, heightMm };
    } finally {
        URL.revokeObjectURL(url);
    }
}
