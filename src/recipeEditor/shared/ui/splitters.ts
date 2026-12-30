import { element } from '../core/dom.js';

const MIN_LEFT = 148;
const MIN_RIGHT = 196;
const MIN_CANVAS = 220;
const SPLITTER = 6;
const STEP = 16;

type LayoutWidths = { left?: number | null; right?: number | null };

/**
 * @param {string} storageKey
 * @returns {LayoutWidths}
 */
function load(storageKey: string): LayoutWidths {
    try {
        const raw = globalThis.localStorage?.getItem(storageKey);
        if (!raw) return {};
        const value = JSON.parse(raw);
        /** @param {unknown} item */
        const width = (item: unknown) =>
            typeof item === 'number' && Number.isFinite(item) && item > 0 ? item : undefined;
        return {
            ...(width(value?.left) !== undefined ? { left: width(value.left) } : {}),
            ...(width(value?.right) !== undefined ? { right: width(value.right) } : {}),
        };
    } catch {
        return {};
    }
}

/**
 * @param {LayoutWidths} state
 * @param {string} storageKey
 */
function save(state: LayoutWidths, storageKey: string) {
    try {
        const stored: LayoutWidths = {};
        if (state.left != null) stored.left = state.left;
        if (state.right != null) stored.right = state.right;
        if (!Object.keys(stored).length) globalThis.localStorage?.removeItem(storageKey);
        else globalThis.localStorage?.setItem(storageKey, JSON.stringify(stored));
    } catch {
        /* The layout still works for this session. */
    }
}

/**
 * Makes the two panel gaps draggable and remembers their widths.
 *
 * @param {object} [deps]
 * @param {string} [deps.storageKey]
 * @param {string} [deps.workspaceId]
 * @param {string} [deps.leftPanelId]
 * @param {string} [deps.rightPanelId]
 * @param {string} [deps.leftHandleId]
 * @param {string} [deps.rightHandleId]
 */
export function bindSplitters({
    storageKey = 'cadcam.drawing.layout',
    workspaceId = 'recipe-workspace',
    leftPanelId = 'recipe-left-panel',
    rightPanelId = 'recipe-right-panel',
    leftHandleId = 'left-splitter',
    rightHandleId = 'right-splitter',
}: {
    storageKey?: string;
    workspaceId?: string;
    leftPanelId?: string;
    rightPanelId?: string;
    leftHandleId?: string;
    rightHandleId?: string;
} = {}) {
    const workspace = element(workspaceId);
    const leftPanel = element(leftPanelId);
    const rightPanel = element(rightPanelId);
    const leftHandle = element(leftHandleId);
    const rightHandle = element(rightHandleId);
    if (!workspace || !leftPanel || !rightPanel || !leftHandle || !rightHandle)
        return { reset: () => {}, left: () => undefined, right: () => undefined };

    /** @type {LayoutWidths} */
    const state: LayoutWidths = load(storageKey);
    if (!Object.keys(state).length) {
        state.left = null;
        state.right = null;
    }

    /** @param {HTMLElement} node */
    const measure = (node: HTMLElement) => {
        const rect = node.getBoundingClientRect?.();
        return rect && Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 0;
    };
    const workspaceWidth = () => {
        const rect = workspace.getBoundingClientRect?.();
        return rect && Number.isFinite(rect.width) && rect.width > 0 ? rect.width : Number(workspace.clientWidth) || 0;
    };
    /** @param {number} value @param {number} minimum @param {number} maximum */
    const clamp = (value: number, minimum: number, maximum: number) =>
        Math.max(minimum, Math.min(value, Math.max(minimum, maximum)));

    /** @param {HTMLElement} node @param {string} name @param {number | null} value */
    function css(node: HTMLElement, name: string, value: number | null) {
        if (!node?.style) return;
        if (value == null) node.style.removeProperty?.(name);
        else node.style.setProperty?.(name, `${Math.round(value)}px`);
    }

    function fit() {
        const total = workspaceWidth();
        const available = total - 2 * SPLITTER - MIN_CANVAS;
        let left = state.left ?? null;
        let right = state.right ?? null;
        if (total > 0 && left != null && right != null && left + right > available) {
            const excess = left + right - available;
            const leftRoom = Math.max(0, left - MIN_LEFT);
            const rightRoom = Math.max(0, right - MIN_RIGHT);
            const room = leftRoom + rightRoom;
            if (room > 0) {
                left -= (excess * leftRoom) / room;
                right -= (excess * rightRoom) / room;
            }
        }
        if (total > 0 && left != null) left = clamp(left, MIN_LEFT, available - (right ?? MIN_RIGHT));
        if (total > 0 && right != null) right = clamp(right, MIN_RIGHT, available - (left ?? MIN_LEFT));
        css(workspace, '--recipe-left-width', left);
        css(workspace, '--recipe-right-width', right);
        if (left != null) leftHandle.setAttribute?.('aria-valuenow', String(Math.round(left)));
        if (right != null) rightHandle.setAttribute?.('aria-valuenow', String(Math.round(right)));
    }

    /** @param {'left' | 'right'} side */
    function bounds(side: 'left' | 'right') {
        const total = workspaceWidth();
        const other =
            side === 'left'
                ? (state.right ?? (measure(rightPanel) || MIN_RIGHT))
                : (state.left ?? (measure(leftPanel) || MIN_LEFT));
        const available = total - 2 * SPLITTER - MIN_CANVAS - other;
        return side === 'left' ? [MIN_LEFT, available] : [MIN_RIGHT, available];
    }

    /** @param {'left' | 'right'} side @param {number} value */
    function resize(side: 'left' | 'right', value: number) {
        const [minimum, maximum] = bounds(side);
        const next = clamp(value, minimum, maximum);
        if (side === 'left') state.left = next;
        else state.right = next;
        fit();
        save(state, storageKey);
    }

    /** @param {HTMLElement} handle @param {'left' | 'right'} side */
    function drag(handle: HTMLElement, side: 'left' | 'right') {
        /** @type {{ pointerId: number, x: number, initial: number | null | undefined } | null} */
        let active: { pointerId: number; x: number; initial: number | null | undefined } | null = null;
        handle.addEventListener('pointerdown', (event) => {
            if (event.button !== undefined && event.button !== 0) return;
            event.preventDefault?.();
            state.left = Math.round(measure(leftPanel)) || state.left || null;
            state.right = Math.round(measure(rightPanel)) || state.right || null;
            active = {
                pointerId: event.pointerId,
                x: event.clientX ?? 0,
                initial: side === 'left' ? state.left : state.right,
            };
            handle.setPointerCapture?.(event.pointerId);
            handle.classList?.toggle('dragging', true);
        });
        handle.addEventListener('pointermove', (event) => {
            if (!active || (event.pointerId !== undefined && event.pointerId !== active.pointerId)) return;
            const delta = (event.clientX ?? 0) - active.x;
            const start = active.initial ?? (side === 'left' ? state.left : state.right) ?? 0;
            resize(side, side === 'left' ? start + delta : start - delta);
        });
        /** @param {PointerEvent} event */
        const stop = (event: PointerEvent) => {
            if (!active) return;
            active = null;
            handle.releasePointerCapture?.(event.pointerId);
            handle.classList?.toggle('dragging', false);
        };
        handle.addEventListener('pointerup', stop);
        handle.addEventListener('pointercancel', stop);
        handle.addEventListener('dblclick', () => {
            if (side === 'left') state.left = null;
            else state.right = null;
            fit();
            save(state, storageKey);
        });
        handle.addEventListener('keydown', (event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault?.();
            state.left = Math.round(measure(leftPanel)) || state.left || null;
            state.right = Math.round(measure(rightPanel)) || state.right || null;
            const current = side === 'left' ? (state.left ?? 0) : (state.right ?? 0);
            const delta = event.key === 'ArrowLeft' ? -STEP : STEP;
            resize(side, side === 'left' ? current + delta : current - delta);
        });
    }

    drag(leftHandle, 'left');
    drag(rightHandle, 'right');
    if (typeof globalThis.ResizeObserver === 'function') {
        new globalThis.ResizeObserver(fit).observe(workspace);
    } else {
        globalThis.window?.addEventListener?.('resize', fit);
    }
    fit();

    return {
        reset: () => {
            state.left = null;
            state.right = null;
            fit();
            save(state, storageKey);
        },
        left: () => state.left,
        right: () => state.right,
    };
}
