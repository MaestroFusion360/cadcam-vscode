// Cursor position and the in-progress canvas drag. The snapped position is
// owned by the snap controller, not by the raw pointer.
export function createPointer() {
    /** @type {import("../../types.js").Point2 | null} */
    let rawMouse: import('../../types.js').Point2 | null = null;
    /** @type {import("../../types.js").Point2 | null} */
    let mouse: import('../../types.js').Point2 | null = null;
    /** @type {import("../types.js").DrawingDrag | null} */
    let drag: import('../types.js').DrawingDrag | null = null;

    return {
        get drag() {
            return drag;
        },
        get mouse() {
            return mouse;
        },
        get rawMouse() {
            return rawMouse;
        },
        /**
         * @param {import("../types.js").DrawingDrag | null} value
         */
        setDrag(value: import('../types.js').DrawingDrag | null) {
            drag = value;
        },
        /**
         * @param {import("../../types.js").Point2 | null} value
         */
        setMouse(value: import('../../types.js').Point2 | null) {
            mouse = value;
        },
        /**
         * @param {import("../../types.js").Point2 | null} value
         */
        setRawMouse(value: import('../../types.js').Point2 | null) {
            rawMouse = value;
        },
    };
}
