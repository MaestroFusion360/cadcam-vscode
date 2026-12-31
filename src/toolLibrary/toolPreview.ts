import { millingToolProfile, turningToolPolygon } from '../preview/webview/geometry/tool-geometry.js';
import type { Kind, Tool } from './library';
import { t } from '../libraryUi/localization';
function drawMessage(c: CanvasRenderingContext2D, w: number, h: number, text: string): void {
    c.save();
    c.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--vscode-foreground').trim() || '#ddd';
    c.font = '13px ' + getComputedStyle(document.documentElement).getPropertyValue('--vscode-font-family').trim();
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(text, w / 2, h / 2);
    c.restore();
}
function tracePoint(c: CanvasRenderingContext2D, x: number, y: number): void {
    c.save();
    c.fillStyle = '#e02020';
    c.strokeStyle = '#9d0000';
    c.lineWidth = 1.5;
    c.beginPath();
    c.arc(x, y, 4.5, 0, Math.PI * 2);
    c.fill();
    c.stroke();
    c.beginPath();
    c.moveTo(x - 9, y);
    c.lineTo(x + 9, y);
    c.moveTo(x, y - 9);
    c.lineTo(x, y + 9);
    c.stroke();
    c.restore();
}
function tracePath(c: CanvasRenderingContext2D, points: [number, number][]): void {
    c.beginPath();
    points.forEach(([x, y], index) => (index ? c.lineTo(x, y) : c.moveTo(x, y)));
    c.closePath();
}
function drawMilling(
    c: CanvasRenderingContext2D,
    w: number,
    h: number,
    tool: Tool,
    scaleZoom: number,
    withTrace: boolean,
): void {
    const profile = millingToolProfile(tool);
    if (!profile.length) throw Error('Invalid tool geometry');
    const length = Math.max(...profile.map(([z]) => z));
    const radius = Math.max(...profile.map(([, r]) => r));
    const scale = Math.min((h * 0.76) / Math.max(length, 1), (w * 0.68) / Math.max(2 * radius, 1)) * scaleZoom;
    const height = length * scale;
    const cx = w / 2;
    const cy = h / 2 + height / 2;
    const left = profile.map(([z, r]): [number, number] => [cx - r * scale, cy - z * scale]);
    const right = profile
        .slice()
        .reverse()
        .map(([z, r]): [number, number] => [cx + r * scale, cy - z * scale]);
    const outline = left.concat(right);
    tracePath(c, outline);
    c.lineJoin = 'round';
    c.lineWidth = 2;
    c.strokeStyle = '#9a6500';
    c.fillStyle = '#e3aa37';
    c.fill();
    c.stroke();
    const body = Number(tool.body_length) || 0;
    const flute = Number(tool.flute_length) || 0;
    if (body > 0) {
        c.save();
        c.beginPath();
        c.rect(cx - radius * scale - 2, cy - height - 2, radius * scale * 2 + 4, height - flute * scale + 2);
        c.clip();
        tracePath(c, outline);
        c.fillStyle = '#94999f';
        c.strokeStyle = '#555b62';
        c.fill();
        c.stroke();
        c.restore();
    }
    if (withTrace) tracePoint(c, cx, cy);
    if (scaleZoom <= 1 && w >= 250 && cy + 28 < h && Number(tool.diameter) > 0) {
        const rightEdge = cx + radius * scale;
        const x = rightEdge + 16;
        const y = cy - height;
        c.save();
        c.lineWidth = 1;
        c.strokeStyle = c.fillStyle =
            getComputedStyle(document.documentElement).getPropertyValue('--vscode-descriptionForeground').trim() ||
            '#aaa';
        c.font =
            '12px ' +
            (getComputedStyle(document.documentElement).getPropertyValue('--vscode-font-family').trim() ||
                'sans-serif');
        c.textAlign = 'center';
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(x, cy);
        for (const end of [y, cy]) {
            c.moveTo(rightEdge + 4, end);
            c.lineTo(x + 4, end);
            c.moveTo(x - 3, end + 3);
            c.lineTo(x + 3, end - 3);
        }
        c.stroke();
        c.fillText('Ø' + Number(tool.diameter) + ' ' + t('mm'), cx, cy + 24);
        c.translate(x + 13, h / 2);
        c.rotate(-Math.PI / 2);
        c.fillText('L ' + Number(length.toPrecision(8)) + ' ' + t('mm'), 0, 0);
        c.restore();
    }
}
function drawTurning(
    c: CanvasRenderingContext2D,
    w: number,
    h: number,
    tool: Tool,
    scaleZoom: number,
    withTrace: boolean,
): void {
    const points = turningToolPolygon(tool.insert, 50);
    if (!points.length) throw Error('Invalid tool geometry');
    const projected = points.map(([radius, z]): [number, number] => [z, -radius]);
    const minX = Math.min(...projected.map(([x]) => x));
    const maxX = Math.max(...projected.map(([x]) => x));
    const minY = Math.min(...projected.map(([, y]) => y));
    const maxY = Math.max(...projected.map(([, y]) => y));
    const scale = Math.min(w / Math.max(maxX - minX, 1), h / Math.max(maxY - minY, 1)) * 0.78 * scaleZoom;
    const cx = w / 2 - ((minX + maxX) / 2) * scale;
    const cy = h / 2 - ((minY + maxY) / 2) * scale;
    tracePath(
        c,
        projected.map(([x, y]): [number, number] => [cx + x * scale, cy + y * scale]),
    );
    c.lineJoin = 'round';
    c.lineWidth = 2;
    c.strokeStyle = '#9a6500';
    c.fillStyle = '#e3aa37';
    c.fill();
    c.stroke();
    if (withTrace) tracePoint(c, cx, cy);
}
export function drawCanvas(
    canvas: HTMLCanvasElement,
    kind: Kind,
    tool: Tool | undefined,
    scaleZoom: number,
    withTrace = true,
): void {
    const parent = canvas.parentElement;
    const width = parent?.clientWidth || 0;
    const height = parent?.clientHeight || 0;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
    }
    const c = canvas.getContext('2d');
    if (!c) return;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, width, height);
    if (!tool) {
        if (withTrace) drawMessage(c, width, height, t('Select a tool to preview'));
        return;
    }
    try {
        if (kind === 'milling') drawMilling(c, width, height, tool, scaleZoom, withTrace);
        else drawTurning(c, width, height, tool, scaleZoom, withTrace);
    } catch {
        if (withTrace) drawMessage(c, width, height, t('Invalid tool geometry'));
    }
}
