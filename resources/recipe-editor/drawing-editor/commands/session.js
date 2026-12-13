// Mutable state of the currently running command. It is deliberately small:
// the document, selection and history live in the drawing store.
export function createCommandSession() {
    let mode = 'Select';
    let points = [];
    let picks = [];
    let textDraft;
    let dimensionOptions;
    let toleranceTarget;

    return {
        get dimensionOptions() {
            return dimensionOptions;
        },
        set dimensionOptions(value) {
            dimensionOptions = value;
        },
        get mode() {
            return mode;
        },
        set mode(value) {
            mode = value;
        },
        get picks() {
            return picks;
        },
        get points() {
            return points;
        },
        get textDraft() {
            return textDraft;
        },
        set textDraft(value) {
            textDraft = value;
        },
        get toleranceTarget() {
            return toleranceTarget;
        },
        set toleranceTarget(value) {
            toleranceTarget = value;
        },
        reset() {
            mode = 'Select';
            points = [];
            picks = [];
            textDraft = undefined;
        },
        resetPoints() {
            points = [];
        },
        setPicks(value) {
            picks = value;
        },
        setPoints(value) {
            points = value;
        },
    };
}
