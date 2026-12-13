// Cursor position and the in-progress canvas drag. The snapped position is
// owned by the snap controller, not by the raw pointer.
export function createPointer() {
    let rawMouse = null;
    let mouse = null;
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
        setDrag(value) {
            drag = value;
        },
        setMouse(value) {
            mouse = value;
        },
        setRawMouse(value) {
            rawMouse = value;
        },
    };
}
