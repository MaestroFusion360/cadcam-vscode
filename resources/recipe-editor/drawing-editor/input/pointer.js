// @ts-check
// Cursor position and the in-progress canvas drag. The snapped position is
// owned by the snap controller, not by the raw pointer.
export function createPointer() {
    /** @type {import("../../types.js").Point2 | null} */
    let rawMouse = null;
    /** @type {import("../../types.js").Point2 | null} */
    let mouse = null;
    /** @type {import("../types.js").DrawingDrag | null} */
    let drag = null;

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
        setDrag(value) {
            drag = value;
        },
        /**
         * @param {import("../../types.js").Point2 | null} value
         */
        setMouse(value) {
            mouse = value;
        },
        /**
         * @param {import("../../types.js").Point2 | null} value
         */
        setRawMouse(value) {
            rawMouse = value;
        },
    };
}
