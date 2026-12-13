import { clamp } from '../../js/core/math.js';

const MIN_ZOOM = 0.0001;
const MAX_ZOOM = 5000;

// Maps model coordinates to the drawing canvas and owns pan, zoom and fit.
export function createViewport({ canvas, context, unionBounds, onChange = () => {} }) {
    let zoom = 4;
    let ox = 0;
    let oy = 0;
    let width = 0;
    let height = 0;

    const screen = (point) => [ox + point[0] * zoom, oy - point[1] * zoom];

    const world = (point) => [(point[0] - ox) / zoom, (oy - point[1]) / zoom];

    function canvasPoint(event) {
        const rect = canvas.getBoundingClientRect();
        return [event.clientX - rect.left, event.clientY - rect.top];
    }

    function resize() {
        const rect = canvas.getBoundingClientRect();
        const ratio = devicePixelRatio || 1;
        if (!width) {
            ox = rect.width / 2;
            oy = rect.height / 2;
        }
        width = rect.width;
        height = rect.height;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        onChange();
    }

    function fit(entities) {
        if (!entities.length) {
            zoom = 4;
            ox = width / 2;
            oy = height / 2;
        } else {
            const [left, bottom, right, top] = unionBounds(entities);
            zoom = clamp(
                Math.min((width - 100) / Math.max(right - left, 1), (height - 100) / Math.max(top - bottom, 1)),
                MIN_ZOOM,
                MAX_ZOOM,
            );
            ox = width / 2 - ((left + right) / 2) * zoom;
            oy = height / 2 + ((bottom + top) / 2) * zoom;
        }
        onChange();
    }

    function zoomAt(canvasPosition, deltaY) {
        const anchor = world(canvasPosition);
        zoom = clamp(zoom * Math.exp(-deltaY * 0.0015), MIN_ZOOM, MAX_ZOOM);
        ox = canvasPosition[0] - anchor[0] * zoom;
        oy = canvasPosition[1] + anchor[1] * zoom;
    }

    function setOffset(x, y) {
        ox = x;
        oy = y;
    }

    return {
        canvasPoint,
        fit,
        get height() {
            return height;
        },
        get ox() {
            return ox;
        },
        get oy() {
            return oy;
        },
        resize,
        screen,
        setOffset,
        get width() {
            return width;
        },
        world,
        zoomAt,
        get zoom() {
            return zoom;
        },
    };
}
