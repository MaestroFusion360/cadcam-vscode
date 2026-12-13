export function createTranslator(getLabel) {
    const L = (key, fallback) => getLabel(key) ?? fallback ?? key;
    const template = (key, ...args) =>
        L(key).replace(/\{(\d+)\}/g, (match, index) => String(args[Number(index)] ?? match));
    return { L, template };
}
