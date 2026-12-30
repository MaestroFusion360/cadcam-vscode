import type { AnnotationDialogs, CommandSession, DrawingCommands, DrawingStore } from '../types.js';
import type { Point2 } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { errorMessage, runSafely } from '../../shared/core/errors.js';
import { L } from '../i18n.js';

const MENU_ID = 'canvas-context-menu';

type MenuItem = { label: string; shortcut?: string; checked?: boolean; disabled?: boolean; action?: () => void };
type MenuEntry = MenuItem | { separator: true };
type MenuOptions = { shortcut?: string; checked?: boolean; disabled?: boolean };

/**
 * Builds the canvas context menu from the current editor state.
 *
 * @param {object} deps
 * @param {DrawingStore} deps.store
 * @param {boolean} [deps.inspectOnly]
 * @param {(entity:import('../types.js').DrawingEntity & import('../types.js').HatchShape)=>void} [deps.openHatch]
 * @param {()=>void} [deps.copyProperties]
 * @param {()=>void} [deps.pasteProperties]
 * @param {Omit<ReturnType<typeof import('../document/macro.js').createMacroCommands>, 'finish'> & {finish:()=>void}} [deps.macro]
 * @param {(above:boolean) => void} [deps.order]
 * @param {CommandSession} deps.session
 * @param {DrawingCommands} deps.commands
 * @param {(point: import("../../types.js").Point2) => import("../types.js").DrawingHit | null} deps.hit
 * @param {() => boolean} deps.hasClipboard
 * @param {() => void} deps.toggleGrid
 * @param {() => void} deps.refresh
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {AnnotationDialogs["openSymbol"]} deps.openSymbol
 * @param {AnnotationDialogs["openText"]} deps.openText
 * @param {AnnotationDialogs["openTolerance"]} deps.openTolerance
 */
export function createCanvasContextMenu({
    store,
    inspectOnly = false,
    openHatch,
    copyProperties,
    pasteProperties,
    macro,
    order,
    session,
    commands,
    hit,
    hasClipboard,
    toggleGrid,
    refresh,
    tell,
    openSymbol,
    openText,
    openTolerance,
}: {
    store: DrawingStore;
    inspectOnly?: boolean;
    openHatch?: (entity: import('../types.js').DrawingEntity & import('../types.js').HatchShape) => void;
    copyProperties?: () => void;
    pasteProperties?: () => void;
    macro?: Omit<ReturnType<typeof import('../document/macro.js').createMacroCommands>, 'finish'> & {
        finish: () => void;
    };
    order?: (above: boolean) => void;
    session: CommandSession;
    commands: DrawingCommands;
    hit: (point: import('../../types.js').Point2) => import('../types.js').DrawingHit | null;
    hasClipboard: () => boolean;
    toggleGrid: () => void;
    refresh: () => void;
    tell: (text: string, error?: boolean) => void;
    openSymbol: AnnotationDialogs['openSymbol'];
    openText: AnnotationDialogs['openText'];
    openTolerance: AnnotationDialogs['openTolerance'];
}) {
    const host = typeof document !== 'undefined' ? document.body : undefined;
    if (!host) return { open: () => {}, close: () => {} };
    const menu = document.createElement('div');
    menu.id = MENU_ID;
    menu.className = 'canvas-menu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    // On Windows the native contextmenu event can target the newly opened menu.
    menu.addEventListener('contextmenu', (event) => {
        event.preventDefault();
        event.stopPropagation();
    });
    host.append(menu);
    let open = false;
    /** @type {Element | null} */
    let previousFocus: Element | null = null;

    /**
     * @param {string} label
     * @param {(() => void) | undefined} action
     * @param {MenuOptions} [options]
     * @returns {MenuItem}
     */
    const item = (label: string, action: (() => void) | undefined, options: MenuOptions = {}): MenuItem => ({
        label: L(label),
        action,
        ...options,
    });

    /** @returns {MenuEntry[]} */
    function entries(): MenuEntry[] {
        const selection = store.selectedEntities();
        const single = selection.length === 1 ? selection[0] : undefined;
        const edit =
            single?.kind === 'hatch' && openHatch && !inspectOnly
                ? () => openHatch(single)
                : single?.kind === 'dimension'
                  ? () => openTolerance(single)
                  : single?.kind === 'symbol'
                    ? () => openSymbol(single)
                    : single?.kind === 'text' || single?.kind === 'leader'
                      ? () => openText(single)
                      : undefined;
        return [
            item('Undo', () => store.travel(true), { shortcut: 'Ctrl+Z', disabled: !store.canUndo() }),
            item('Redo', () => store.travel(false), { shortcut: 'Ctrl+Y', disabled: !store.canRedo() }),
            { separator: true },
            item('Cut', () => commands.beginClipboard('cut'), {
                shortcut: 'Ctrl+X',
                disabled: !selection.length,
            }),
            item('Copy', () => commands.beginClipboard('copy'), {
                shortcut: 'Ctrl+C',
                disabled: !selection.length,
            }),
            item('Paste', () => commands.beginClipboard('paste'), {
                shortcut: 'Ctrl+V',
                disabled: !hasClipboard(),
            }),
            ...(copyProperties ? [item('Copy properties', copyProperties, { disabled: selection.length !== 1 })] : []),
            ...(!inspectOnly && pasteProperties
                ? [
                      item('Paste properties', pasteProperties, {
                          disabled: !selection.length || selection.length !== store.selectionCount(),
                      }),
                  ]
                : []),
            item('Delete', () => commands.activate('Delete'), { shortcut: 'Del', disabled: !selection.length }),
            ...(!inspectOnly && order
                ? [
                      { separator: true as const },
                      item('Raise', () => order(true), {
                          shortcut: 'PgUp',
                          disabled: !selection.length || selection.length !== store.selectionCount(),
                      }),
                      item('Lower', () => order(false), {
                          shortcut: 'PgDown',
                          disabled: !selection.length || selection.length !== store.selectionCount(),
                      }),
                  ]
                : []),
            ...(!inspectOnly && macro
                ? macro.editing()
                    ? [item('Finish macro editing', macro.finish)]
                    : macro.canDestroy(selection)
                      ? [
                            item('Edit macro element', macro.edit, { disabled: selection.length !== 1 }),
                            item('Destroy macro element', macro.destroy),
                        ]
                      : macro.canCreate(selection)
                        ? [item('Create macro element', macro.create)]
                        : []
                : []),
            item('Edit', edit, { disabled: !edit }),
            ...(single?.kind === 'dimension'
                ? [
                      item('Change position', () => commands.reposition(single), {
                          disabled: !store.editable(single),
                      }),
                  ]
                : []),
            { separator: true },
            item('Grid', toggleGrid, { checked: element('grid').checked }),
        ];
    }

    function focusable() {
        const buttons = [...menu.children].filter((child) => child.tagName === 'BUTTON');
        return buttons.filter((child) => !(child as HTMLButtonElement).disabled) as HTMLButtonElement[];
    }

    /**
     * @param {number} position
     */
    function focusItem(position: number) {
        const buttons = focusable();
        if (!buttons.length) return;
        buttons[(position + buttons.length) % buttons.length].focus();
    }

    function close({ restoreFocus = false } = {}) {
        if (!open) return;
        open = false;
        menu.hidden = true;
        menu.replaceChildren();
        if (restoreFocus && previousFocus && 'focus' in previousFocus && typeof previousFocus.focus === 'function')
            previousFocus.focus();
    }

    /**
     * @param {number} clientX
     * @param {number} clientY
     * @param {Point2} worldPoint
     * @param {boolean} [additive]
     */
    function openAt(clientX: number, clientY: number, worldPoint: Point2, additive: boolean = false) {
        const found = session.mode === 'Select' ? hit(worldPoint) : null;
        if (found && store.editable(found.entity) && !store.selection.has(found.entity.id)) {
            if (additive) store.selection.add(found.entity.id);
            else store.setSelection([found.entity.id]);
            refresh();
        }
        previousFocus = document.activeElement;
        menu.replaceChildren();
        for (const entry of entries()) {
            if ('separator' in entry) {
                const separator = document.createElement('div');
                separator.className = 'canvas-menu-separator';
                separator.setAttribute('role', 'separator');
                menu.append(separator);
                continue;
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'canvas-menu-item';
            button.setAttribute('role', entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
            if (entry.checked !== undefined) button.setAttribute('aria-checked', String(entry.checked));
            button.disabled = Boolean(entry.disabled);
            button.tabIndex = -1;
            const check = document.createElement('span');
            check.className = 'menu-check';
            check.textContent = entry.checked ? '\u2713' : '';
            const label = document.createElement('span');
            label.className = 'menu-label';
            label.textContent = entry.label;
            button.append(check, label);
            if (entry.shortcut) {
                const shortcut = document.createElement('span');
                shortcut.className = 'menu-shortcut';
                shortcut.textContent = entry.shortcut;
                button.append(shortcut);
            }
            button.addEventListener('click', () => {
                close();
                runSafely(
                    () => entry.action?.(),
                    (error) => tell(errorMessage(error), true),
                );
            });
            menu.append(button);
        }
        menu.hidden = false;
        const width = menu.offsetWidth || 190;
        const height = menu.offsetHeight || 0;
        const viewportWidth = globalThis.window?.innerWidth || 1024;
        const viewportHeight = globalThis.window?.innerHeight || 768;
        const left = Math.max(4, Math.min(clientX, viewportWidth - width - 4));
        const top = Math.max(4, Math.min(clientY, viewportHeight - height - 4));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        open = true;
        focusItem(0);
    }

    menu.addEventListener('keydown', (event) => {
        const buttons = focusable();
        const index = buttons.findIndex((button) => button === document.activeElement);
        if (event.key === 'Escape') {
            event.preventDefault();
            close({ restoreFocus: true });
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            focusItem(index + (event.key === 'ArrowDown' ? 1 : -1));
        } else if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault();
            focusItem(event.key === 'Home' ? 0 : buttons.length - 1);
        } else if (event.key === 'Tab') {
            event.preventDefault();
            close({ restoreFocus: true });
        }
    });

    document.addEventListener?.('pointerdown', (event) => {
        if (open && !menu.contains(event.target as Node)) close();
    });
    document.addEventListener?.('keydown', (event) => {
        if (open && event.key === 'Escape') {
            event.preventDefault();
            close({ restoreFocus: true });
        }
    });
    globalThis.window?.addEventListener?.('resize', () => close());

    /**
     * @param {number} clientX
     * @param {number} clientY
     * @param {Point2} worldPoint
     * @param {boolean} [additive]
     */
    function openMenu(clientX: number, clientY: number, worldPoint: Point2, additive: boolean = false) {
        openAt(clientX, clientY, worldPoint, additive);
    }

    return {
        open: openMenu,
        close,
    };
}
