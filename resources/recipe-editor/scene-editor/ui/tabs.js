// @ts-check
/**
 * @param {import("../types.js").SceneState} state
 * @param {string} tab
 */
export function setTab(state, tab) {
    state.tab = tab;
    for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('[data-tab]'))) {
        const active = button.dataset.tab === tab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
    }
    for (const panel of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[role=tabpanel]')))
        panel.hidden = panel.id !== `tab-${tab}`;
}

/** @param {import('../types.js').SceneState} state */
export function bindTabs(state) {
    const buttons = Array.from(/** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('[data-tab]')));
    /** @param {HTMLButtonElement} button */
    function activate(button) {
        const tab = button.dataset.tab;
        if (tab !== undefined) setTab(state, tab);
    }
    for (const [index, button] of buttons.entries()) {
        button.addEventListener('click', () => activate(button));
        button.addEventListener('keydown', (event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const last = buttons.length - 1;
            /** @type {Record<string, number>} */
            const indices = {
                Home: 0,
                End: last,
                ArrowLeft: index === 0 ? last : index - 1,
                ArrowRight: index === last ? 0 : index + 1,
            };
            if (!Object.hasOwn(indices, event.key)) return;
            const next = indices[event.key];
            event.preventDefault();
            activate(buttons[next]);
            buttons[next].focus();
        });
    }
}
