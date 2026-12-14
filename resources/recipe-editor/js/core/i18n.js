// @ts-check
/**
 * @param {(key: string) => string | undefined} getLabel
 */
export function createTranslator(getLabel) {
    /**
     * @param {string} key
     * @param {string} [fallback]
     */
    const L = (key, fallback) => getLabel(key) ?? fallback ?? key;
    /**
     * @param {string} key
     * @param {...unknown} args
     */
    const template = (key, ...args) =>
        L(key).replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match));
    return { L, template };
}
