import type { EntityGeometry } from '../types.js';
import { clamp } from '../../shared/core/math.js';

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
export function createViewport({
    canvas,
    context,
    unionBounds,
    onChange = () => {},
}: {
    canvas: HTMLCanvasElement;
    context: CanvasRenderingContext2D;
    unionBounds: EntityGeometry['unionBounds'];
    onChange: () => void;
}) {
    let zoom = 4;
    let ox = 0;
    let oy = 0;
    let width = 0;
    let height = 0;
    let pendingView = false;
    /** @type {import('../../types.js').Point2 | undefined} */
    let page: import('../../types.js').Point2 | undefined;
    /** @type {Parameters<EntityGeometry["unionBounds"]>[0] | undefined} */
    let pendingFit: Parameters<EntityGeometry['unionBounds']>[0] | undefined;

    /**
     * @param {readonly number[]} point
     * @returns {import("../../types.js").Point2}
     */
    const screen = (point: readonly number[]): import('../../types.js').Point2 => [
        ox + point[0] * zoom,
        oy - point[1] * zoom,
    ];

    /**
     * @param {readonly number[]} point
     * @returns {import("../../types.js").Point2}
     */
    const world = (point: readonly number[]): import('../../types.js').Point2 => [
        (point[0] - ox) / zoom,
        (oy - point[1]) / zoom,
    ];

    /**
     * @param {Pick<MouseEvent, "clientX" | "clientY">} event
     * @returns {import("../../types.js").Point2}
     */
    function canvasPoint(event: Pick<MouseEvent, 'clientX' | 'clientY'>): import('../../types.js').Point2 {
        const rect = canvas.getBoundingClientRect();
        return [event.clientX - rect.left, event.clientY - rect.top];
    }

    function resize() {
        const rect = canvas.getBoundingClientRect();
        const ratio = devicePixelRatio || 1;
        if (!rect.width || !rect.height) return;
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
        if (page) return fitPage(page);
        if (pendingFit) return fit(pendingFit);
        onChange();
    }

    /**
     * @param {Parameters<EntityGeometry["unionBounds"]>[0]} entities
     */
    function fit(entities: Parameters<EntityGeometry['unionBounds']>[0]) {
        resetFit();
        if (!width || !height) {
            pendingFit = entities;
            return;
        }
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

    function resetFit() {
        page = undefined;
        pendingFit = undefined;
        pendingView = false;
    }

    /** @param {import('../../types.js').Point2} size */
    function fitPage(size: import('../../types.js').Point2) {
        resetFit();
        page = size;
        if (!width || !height) return;
        const margin = Math.min(24, width / 10, height / 10);
        zoom = clamp(Math.min((width - 2 * margin) / size[0], (height - 2 * margin) / size[1]), MIN_ZOOM, MAX_ZOOM);
        ox = margin;
        oy = height - margin;
        onChange();
    }

    /**
     * @param {readonly number[]} canvasPosition
     * @param {number} deltaY
     */
    function zoomAt(canvasPosition: readonly number[], deltaY: number) {
        resetFit();
        const anchor = world(canvasPosition);
        zoom = clamp(zoom * Math.exp(-deltaY * 0.0015), MIN_ZOOM, MAX_ZOOM);
        ox = canvasPosition[0] - anchor[0] * zoom;
        oy = canvasPosition[1] + anchor[1] * zoom;
    }

    /**
     * @param {number} x
     * @param {number} y
     */
    function setOffset(x: number, y: number) {
        resetFit();
        ox = x;
        oy = y;
    }

    /**
     * @param {{ zoom: number, ox: number, oy: number }} view
     */
    function setView(view: { zoom: number; ox: number; oy: number }) {
        if (!Number.isFinite(view.zoom) || view.zoom <= 0 || !Number.isFinite(view.ox) || !Number.isFinite(view.oy))
            return;
        resetFit();
        zoom = clamp(view.zoom, MIN_ZOOM, MAX_ZOOM);
        ox = view.ox;
        oy = view.oy;
        if (width) onChange();
        else pendingView = true;
    }

    return {
        canvasPoint,
        fit,
        fitPage,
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
