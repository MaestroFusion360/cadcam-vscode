// Mutable state of the currently running command. It is deliberately small:
// the document, selection and history live in the drawing store.
export function createCommandSession() {
    let mode = 'Select';
    /** @type {import("../../types.js").Point2[]} */
    let points: import('../../types.js').Point2[] = [];
    /** @type {import("../types.js").DrawingHit[]} */
    let picks: import('../types.js').DrawingHit[] = [];
    /** @type {import("../types.js").TextDraft | undefined} */
    /** @type {import("../types.js").TextDraft | undefined} */
    let textDraft: import('../types.js').TextDraft | undefined;
    /** @type {import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation} | undefined} */
    let dimensionOptions:
        | (import('../types.js').DimensionTolerance & {
              override?: string;
              annotation?: import('../types.js').Annotation;
          })
        | undefined;
    /** @type {(import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation}) | undefined} */
    let dimensionDefaults:
        | (import('../types.js').DimensionTolerance & {
              override?: string;
              annotation?: import('../types.js').Annotation;
          })
        | undefined;
    /** @type {import("../types.js").DimensionStyle | undefined} */
    let dimensionStyle: import('../types.js').DimensionStyle | undefined;
    /** @type {number | undefined} */
    let toleranceTarget: number | undefined;
    /** @type {{ a: import("../../types.js").Point2, b: import("../../types.js").Point2 } | undefined} */
    let measurement: { a: import('../../types.js').Point2; b: import('../../types.js').Point2 } | undefined;
    /** @type {import("../types.js").DrawingEntity | undefined} */
    let creation: import('../types.js').DrawingEntity | undefined;
    /** @type {import("../types.js").DrawingEntity | undefined} */
    let propertyPreview: import('../types.js').DrawingEntity | undefined;

    return {
        /** @type {import("../types.js").TextAppearance} */
        textAppearance: { bold: false, italic: false, underline: false } as import('../types.js').TextAppearance,
        /** @type {import('../types.js').DraftSymbol & {id:number} | undefined} */
        draftTarget: undefined as (import('../types.js').DraftSymbol & { id: number }) | undefined,
        /** @type {number|undefined} */
        repositionId: undefined as number | undefined,
        get dimensionDefaults() {
            return dimensionDefaults;
        },
        /** @param {(import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation}) | undefined} value */
        set dimensionDefaults(
            value:
                | (import('../types.js').DimensionTolerance & {
                      override?: string;
                      annotation?: import('../types.js').Annotation;
                  })
                | undefined,
        ) {
            dimensionDefaults = value;
        },
        get dimensionOptions() {
            return dimensionOptions;
        },
        /**
         * @param {import("../types.js").DimensionTolerance & {override?: string, annotation?: import("../types.js").Annotation} | undefined} value
         */
        set dimensionOptions(
            value:
                | (import('../types.js').DimensionTolerance & {
                      override?: string;
                      annotation?: import('../types.js').Annotation;
                  })
                | undefined,
        ) {
            dimensionOptions = value;
        },
        get dimensionStyle() {
            return dimensionStyle;
        },
        /**
         * @param {import("../types.js").DimensionStyle | undefined} value
         */
        set dimensionStyle(value: import('../types.js').DimensionStyle | undefined) {
            dimensionStyle = value;
        },
        get mode() {
            return mode;
        },
        /**
         * @param {string} value
         */
        set mode(value: string) {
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
        set textDraft(value: import('../types.js').TextDraft | undefined) {
            textDraft = value;
        },
        get toleranceTarget() {
            return toleranceTarget;
        },
        /**
         * @param {number | undefined} value
         */
        set toleranceTarget(value: number | undefined) {
            toleranceTarget = value;
        },
        get measurement() {
            return measurement;
        },
        /**
         * @param {{ a: import("../../types.js").Point2, b: import("../../types.js").Point2 } | undefined} value
         */
        set measurement(value: { a: import('../../types.js').Point2; b: import('../../types.js').Point2 } | undefined) {
            measurement = value;
        },
        get creation() {
            return creation;
        },
        /** @param {import("../types.js").DrawingEntity | undefined} value */
        set creation(value: import('../types.js').DrawingEntity | undefined) {
            creation = value;
        },
        get propertyPreview() {
            return propertyPreview;
        },
        /** @param {import("../types.js").DrawingEntity | undefined} value */
        set propertyPreview(value: import('../types.js').DrawingEntity | undefined) {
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
        setPicks(value: import('../types.js').DrawingHit[]) {
            picks = value;
        },
        /**
         * @param {import("../../types.js").Point2[]} value
         */
        setPoints(value: import('../../types.js').Point2[]) {
            points = value;
        },
    };
}
