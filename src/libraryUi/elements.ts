export function el<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text = '', cls = '') {
    const e = document.createElement(tag);
    e.className = cls;
    e.textContent = text;
    parent.append(e);
    return e;
}
export function button(parent: HTMLElement, label: string, click: () => void, cls = '') {
    const b = el(parent, 'button', label, cls);
    b.type = 'button';
    b.onclick = click;
    return b;
}
