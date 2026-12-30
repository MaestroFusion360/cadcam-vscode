let translate = (message: string, ...args: (string | number)[]) =>
    message.replace(/\{(\d+)\}/g, (original, index: string) => String(args[Number(index)] ?? original));

export function setTranslator(translator: typeof translate) {
    translate = translator;
}

export function t(message: string, ...args: (string | number)[]) {
    return translate(message, ...args);
}
