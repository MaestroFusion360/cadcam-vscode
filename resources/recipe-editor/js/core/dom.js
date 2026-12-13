export const element = (id) => document.getElementById(id);

export function numberField(id) {
    const value = String(element(id).value).trim();
    return value ? Number(value) : NaN;
}

export function setStatus(text, kind = '') {
    const target = element('status');
    target.textContent = text;
    target.classList.toggle('error', kind === 'error');
    target.classList.toggle('ok', kind === 'ok');
}

export function localizeElements(translate) {
    for (const node of document.querySelectorAll('[data-i18n]')) {
        const key = node.dataset.i18n;
        if (key) node.textContent = translate(key);
    }
    for (const node of document.querySelectorAll('[data-i18n-title]')) {
        const key = node.dataset.i18nTitle;
        if (key) node.title = translate(key);
    }
    for (const node of document.querySelectorAll('[data-i18n-aria]')) {
        const key = node.dataset.i18nAria;
        if (key) node.setAttribute('aria-label', translate(key));
    }
    for (const node of document.querySelectorAll('[data-i18n-placeholder]')) {
        const key = node.dataset.i18nPlaceholder;
        if (key) node.placeholder = translate(key);
    }
}
