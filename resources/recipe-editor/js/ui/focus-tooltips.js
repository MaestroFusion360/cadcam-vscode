// @ts-check

export function bindFocusTooltips() {
    const hint = document.createElement('span');
    hint.className = 'keyboard-tooltip';
    // Buttons already expose the localized text as a name or native title.
    hint.setAttribute('aria-hidden', 'true');
    hint.hidden = true;
    document.body.append(hint);

    function hide() {
        hint.hidden = true;
    }

    document.addEventListener('focusin', ({ target }) => {
        hide();
        if (!(target instanceof HTMLButtonElement) || !target.matches('[title]:focus-visible')) return;
        if (!target.title) return;
        hint.textContent = target.title;
        hint.hidden = false;
        const anchor = target.getBoundingClientRect();
        const left = Math.max(4, Math.min(anchor.left, window.innerWidth - hint.offsetWidth - 4));
        const top =
            anchor.bottom + hint.offsetHeight + 8 <= window.innerHeight
                ? anchor.bottom + 4
                : Math.max(4, anchor.top - hint.offsetHeight - 4);
        hint.style.left = `${left}px`;
        hint.style.top = `${top}px`;
    });
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide);
    window.addEventListener('resize', hide);
    window.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') hide();
    });
}
