/**
 * @param {(key: string) => string | undefined} getLabel
 */
export function createTranslator(getLabel: (key: string) => string | undefined) {
    /**
     * @param {string} key
     * @param {string} [fallback]
     */
    const L = (key: string, fallback?: string) => getLabel(key) ?? fallback ?? key;
    /**
     * @param {string} key
     * @param {...unknown} args
     */
    const template = (key: string, ...args: unknown[]) =>
        L(key).replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match));
    return { L, template };
}
