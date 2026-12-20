// @ts-check
/** @import { EntityGeometry } from '../types.js' */
import { clamp } from '../../js/core/math.js';

const MIN_ZOOM = 0.0001;
const MAX_ZOOM = 5000;

// Maps model coordinates to the drawing canvas and owns pan, zoom and fit.
/**
 * @param {object} deps
 * @param {HTMLCanvasElement} deps.canvas
 * @param {CanvasRenderingContext2D} deps.context
 * @param {EntityGeometry["unionBounds"]} deps.unionBounds
 * @param {() => void} deps.onChange
 */
export function createViewport({ canvas, context, unionBounds, onChange = () => {} }) {
    let zoom = 4;
    let ox = 0;
    let oy = 0;
    let width = 0;
    let height = 0;
    let pendingView = false;

    /**
     * @param {readonly number[]} point
     * @returns {import("../../types.js").Point2}
     */
    const screen = (point) => [ox + point[0] * zoom, oy - point[1] * zoom];

    /**
     * @param {readonly number[]} point
     * @returns {import("../../types.js").Point2}
     */
    const world = (point) => [(point[0] - ox) / zoom, (oy - point[1]) / zoom];

    /**
     * @param {Pick<MouseEvent, "clientX" | "clientY">} event
     * @returns {import("../../types.js").Point2}
     */
    function canvasPoint(event) {
        const rect = canvas.getBoundingClientRect();
        return [event.clientX - rect.left, event.clientY - rect.top];
    }

    function resize() {
        const rect = canvas.getBoundingClientRect();
        const ratio = devicePixelRatio || 1;
        if (!width) {
            if (!pendingView) {
                ox = rect.width / 2;
                oy = rect.height / 2;
            }
            pendingView = false;
        }
        width = rect.width;
        height = rect.height;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        onChange();
    }

    /**
     * @param {Parameters<EntityGeometry["unionBounds"]>[0]} entities
     */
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

    /**
     * @param {readonly number[]} canvasPosition
     * @param {number} deltaY
     */
    function zoomAt(canvasPosition, deltaY) {
        const anchor = world(canvasPosition);
        zoom = clamp(zoom * Math.exp(-deltaY * 0.0015), MIN_ZOOM, MAX_ZOOM);
        ox = canvasPosition[0] - anchor[0] * zoom;
        oy = canvasPosition[1] + anchor[1] * zoom;
    }

    /**
     * @param {number} x
     * @param {number} y
     */
    function setOffset(x, y) {
        ox = x;
        oy = y;
    }

    /**
     * @param {{ zoom: number, ox: number, oy: number }} view
     */
    function setView(view) {
        if (!Number.isFinite(view.zoom) || view.zoom <= 0 || !Number.isFinite(view.ox) || !Number.isFinite(view.oy))
            return;
        zoom = clamp(view.zoom, MIN_ZOOM, MAX_ZOOM);
        ox = view.ox;
        oy = view.oy;
        if (width) onChange();
        else pendingView = true;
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
        setView,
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
