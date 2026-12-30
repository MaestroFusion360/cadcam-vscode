import { camLabel } from './cam-parameters.js';

export function attachStockMenu(stockSurface: HTMLElement | null, available: () => boolean, saveStock: () => void) {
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
        const wasOpen = !stockMenu.hidden;
        stockMenu.hidden = true;
        return wasOpen;
    }
    saveStockItem.onclick = () => {
        hideStockMenu();
        saveStock();
    };
    const onStockContextMenu = (event: MouseEvent) => {
        if (!available()) return;
        event.preventDefault();
        stockMenu.hidden = false;
        stockMenu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - 190))}px`;
        stockMenu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - 40))}px`;
        saveStockItem.focus?.();
    };
    if (stockSurface) stockSurface.addEventListener('contextmenu', onStockContextMenu, true);
    const onStockPointerDown = (event: PointerEvent) => {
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
