// One tab stop per list. Arrows move focus, Enter activates the focused row.
export function navigateRows(container: HTMLElement, selector: string) {
    const rows = () => [...container.querySelectorAll<HTMLElement>(selector)];
    function activate(row: HTMLElement) {
        for (const item of rows()) item.tabIndex = item === row ? 0 : -1;
    }
    container.addEventListener('focusin', (event) => {
        if (event.target instanceof HTMLElement && event.target.matches(selector)) activate(event.target);
    });
    container.addEventListener('keydown', (event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const row = event.target;
        if (!(row instanceof HTMLElement) || !row.matches(selector)) return;
        const items = rows();
        const index = items.indexOf(row);
        const next = new Map([
            ['ArrowDown', index + 1],
            ['ArrowUp', index - 1],
            ['Home', 0],
            ['End', items.length - 1],
        ]);
        const target = next.get(event.key);
        if (target === undefined) return;
        event.preventDefault();
        items[target]?.focus();
    });
    return () => {
        const items = rows();
        const selected = items.find(
            (item) => item.getAttribute('aria-selected') === 'true' || item.getAttribute('aria-pressed') === 'true',
        );
        if (items.length) activate(selected ?? items[0]);
    };
}

export function libraryShortcuts(search: HTMLInputElement, save: () => void) {
    document.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey) return;
        if (event.key === 'Escape' && event.target === search && search.value) {
            event.preventDefault();
            search.value = '';
            search.dispatchEvent(new Event('input'));
        }
        if (!(event.ctrlKey || event.metaKey)) return;
        const key = event.key.toLowerCase();
        if (key === 'f') {
            event.preventDefault();
            search.focus();
            search.select();
        } else if (key === 's') {
            event.preventDefault();
            if (!event.repeat) save();
        }
    });
}
