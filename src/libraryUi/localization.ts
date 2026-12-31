const translations = JSON.parse(document.getElementById('translations')?.textContent ?? '{}') as Record<string, string>;
export const t = (message: string): string => (Object.hasOwn(translations, message) ? translations[message] : message);
