/**
 * @typedef {object} Raster
 * @property {HTMLCanvasElement} canvas
 * @property {CanvasRenderingContext2D} context
 * @property {number} scale
 */

/**
 * @param {number} width
 * @param {number} height
 * @param {number} [ratio]
 * @param {number} [maxSize]
 * @returns {Raster}
 */
export function raster(width, height, ratio = 3, maxSize = 16384) {
    const scale = Math.min(ratio, maxSize / Math.max(width, height), Math.sqrt(24_000_000 / (width * height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('2D canvas context unavailable');
    context.scale(canvas.width / width, canvas.height / height);
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    return { canvas, context, scale };
}

/**
 * @param {HTMLCanvasElement} canvas
 * @returns {Promise<{ kind: 'jpeg'; bytes: ArrayBuffer; width: number; height: number }>}
 */
export async function encodeJpeg(canvas) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error(document.body.dataset.error);
    return { kind: 'jpeg', bytes: await blob.arrayBuffer(), width: canvas.width, height: canvas.height };
}
