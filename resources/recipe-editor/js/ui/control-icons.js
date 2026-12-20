// @ts-check

/**
 * @param {HTMLButtonElement} button
 * @param {string} name
 */
export function addControlIcon(button, name) {
    const iconRoot = document.body?.dataset.iconRoot ?? './icons';
    const image = document.createElement('img');
    image.src = `${iconRoot}/${name}.svg`;
    image.alt = '';
    image.className = name === 'delete' ? 'recipe-control-icon recipe-delete-icon' : 'recipe-control-icon';
    button.prepend(image);
}
