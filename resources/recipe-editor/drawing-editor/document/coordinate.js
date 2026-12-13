export function parseCoordinate(value) {
    const text = value.trim();
    const relative = text.startsWith('@');
    const parts = text.replace(/^@/, '').split(/[,;\s]+/);
    if (parts.length !== 2 || parts.some((part) => !part)) return;
    const point = parts.map(Number);
    if (point.every(Number.isFinite)) return { relative, point };
}
