export function libraryButton(label: string, run: () => void, primary = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.classList.toggle('primary', primary);
    button.onclick = run;
    return button;
}

export function libraryHeader(title: string, subtitle: string, ...buttons: HTMLButtonElement[]) {
    const header = document.createElement('header');
    header.className = 'page-header';
    const block = document.createElement('div');
    block.className = 'page-title';
    const heading = document.createElement('h1');
    heading.textContent = title;
    const caption = document.createElement('div');
    caption.className = 'page-subtitle';
    caption.textContent = subtitle;
    block.append(heading, caption);
    const spacer = document.createElement('div');
    spacer.className = 'dialog-spacer';
    const actions = document.createElement('div');
    actions.className = 'page-actions';
    actions.append(...buttons);
    header.append(block, spacer, actions);
    return header;
}

export function librarySearch(label: string, clearLabel: string) {
    const searchBox = document.createElement('div');
    searchBox.className = 'search-box';
    const search = document.createElement('input');
    search.type = 'search';
    search.placeholder = label;
    search.setAttribute('aria-label', label);
    const searchClear = document.createElement('button');
    searchClear.type = 'button';
    searchClear.className = 'search-clear';
    searchClear.textContent = '×';
    searchClear.title = clearLabel;
    searchClear.setAttribute('aria-label', clearLabel);
    searchClear.hidden = true;
    search.addEventListener('input', () => {
        searchClear.hidden = !search.value;
    });
    searchClear.onclick = () => {
        search.value = '';
        search.dispatchEvent(new Event('input'));
        search.focus();
    };
    searchBox.append(search, searchClear);
    return { searchBox, search, searchClear };
}
