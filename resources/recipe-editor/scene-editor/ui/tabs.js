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
    }
    for (const panel of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[role=tabpanel]')))
        panel.hidden = panel.id !== `tab-${tab}`;
}
