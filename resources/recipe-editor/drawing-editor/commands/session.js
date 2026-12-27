// @ts-check
// Mutable state of the currently running command. It is deliberately small:
// the document, selection and history live in the drawing store.
export function createCommandSession() {
    let mode = 'Select';
    /** @type {import("../../types.js").Point2[]} */
    let points = [];
    /** @type {import("../types.js").DrawingHit[]} */
    let picks = [];
    /** @type {import("../types.js").TextDraft | undefined} */
    /** @type {import("../types.js").TextDraft | undefined} */
    let textDraft;
    /** @type {import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation} | undefined} */
    let dimensionOptions;
    /** @type {(import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation}) | undefined} */
    let dimensionDefaults;
    /** @type {import("../types.js").DimensionStyle | undefined} */
    let dimensionStyle;
    /** @type {number | undefined} */
    let toleranceTarget;
    /** @type {{ a: import("../../types.js").Point2, b: import("../../types.js").Point2 } | undefined} */
    let measurement;
    /** @type {import("../types.js").DrawingEntity | undefined} */
    let creation;
    /** @type {import("../types.js").DrawingEntity | undefined} */
    let propertyPreview;

    return {
        /** @type {import("../types.js").TextAppearance} */
        textAppearance: { bold: false, italic: false, underline: false },
        /** @type {import('../types.js').DraftSymbol & {id:number} | undefined} */
        draftTarget: undefined,
        /** @type {number|undefined} */
        repositionId: undefined,
        get dimensionDefaults() {
            return dimensionDefaults;
        },
        /** @param {(import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation}) | undefined} value */
        set dimensionDefaults(value) {
            dimensionDefaults = value;
        },
        get dimensionOptions() {
            return dimensionOptions;
        },
        /**
         * @param {import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation} | undefined} value
         */
        set dimensionOptions(value) {
            dimensionOptions = value;
        },
        get dimensionStyle() {
            return dimensionStyle;
        },
        /**
         * @param {import("../types.js").DimensionStyle | undefined} value
         */
        set dimensionStyle(value) {
            dimensionStyle = value;
        },
        get mode() {
            return mode;
        },
        /**
         * @param {string} value
         */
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
        /**
         * @param {import("../types.js").TextDraft | undefined} value
         */
        set textDraft(value) {
            textDraft = value;
        },
        get toleranceTarget() {
            return toleranceTarget;
        },
        /**
         * @param {number | undefined} value
         */
        set toleranceTarget(value) {
            toleranceTarget = value;
        },
        get measurement() {
            return measurement;
        },
        /**
         * @param {{ a: import("../../types.js").Point2, b: import("../../types.js").Point2 } | undefined} value
         */
        set measurement(value) {
            measurement = value;
        },
        get creation() {
            return creation;
        },
        /** @param {import("../types.js").DrawingEntity | undefined} value */
        set creation(value) {
            creation = value;
        },
        get propertyPreview() {
            return propertyPreview;
        },
        /** @param {import("../types.js").DrawingEntity | undefined} value */
        set propertyPreview(value) {
            propertyPreview = value;
        },
        reset() {
            this.draftTarget = undefined;
            this.repositionId = undefined;
            mode = 'Select';
            points = [];
            picks = [];
            textDraft = undefined;
            measurement = undefined;
            creation = undefined;
            propertyPreview = undefined;
        },
        resetPoints() {
            points = [];
        },
        /**
         * @param {import("../types.js").DrawingHit[]} value
         */
        setPicks(value) {
            picks = value;
        },
        /**
         * @param {import("../../types.js").Point2[]} value
         */
        setPoints(value) {
            points = value;
        },
    };
}
