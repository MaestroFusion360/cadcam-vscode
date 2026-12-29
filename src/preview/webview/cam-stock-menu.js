import { camLabel } from './cam-parameters.js';

/**
 * @param {HTMLElement|null} stockSurface
 * @param {()=>boolean} available
 * @param {()=>void} saveStock
 */
export function attachStockMenu(stockSurface, available, saveStock) {
    const stockMenu = document.createElement('div');
    stockMenu.className = 'cam-stock-menu';
    stockMenu.setAttribute('role', 'menu');
    stockMenu.hidden = true;
    const saveStockItem = document.createElement('button');
    saveStockItem.type = 'button';
    saveStockItem.setAttribute('role', 'menuitem');
    saveStockItem.textContent = camLabel('project.Save As STL', 'Save As STL');
    stockMenu.append(saveStockItem);
    document.body.append(stockMenu);
    function hideStockMenu() {
        stockMenu.hidden = true;
    }
    saveStockItem.onclick = () => {
        hideStockMenu();
        saveStock();
    };
    /** @param {MouseEvent} event */
    const onStockContextMenu = (event) => {
        if (!available()) return;
        event.preventDefault();
        stockMenu.hidden = false;
        stockMenu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - 190))}px`;
        stockMenu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - 40))}px`;
        saveStockItem.focus?.();
    };
    if (stockSurface) stockSurface.addEventListener('contextmenu', onStockContextMenu, true);
    /** @param {PointerEvent} event */
    const onStockPointerDown = (event) => {
        const target = event.target instanceof Node ? event.target : null;
        if (!stockMenu.hidden && !stockMenu.contains(target)) hideStockMenu();
    };
    window.addEventListener('pointerdown', onStockPointerDown, true);

    return {
        hide: hideStockMenu,
        dispose() {
            window.removeEventListener('pointerdown', onStockPointerDown, true);
            if (stockSurface) stockSurface.removeEventListener('contextmenu', onStockContextMenu, true);
            stockMenu.remove();
        },
    };
}
