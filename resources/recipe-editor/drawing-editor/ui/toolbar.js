// @ts-check
import { element } from '../../js/core/dom.js';
import { createToolButton } from '../../js/ui/tool-buttons.js';
import { snapButtons } from '../snapping/snap-index.js';
import { L } from '../i18n.js';

// Builds the drawing tool palette and exposes the active-command highlighting.
/** @typedef {{ id: string; label: string; icon: string; onclick: () => void; hidden?: boolean }} ToolAction */
/**
 * @param {object} deps
 * @param {typeof import("../commands/catalog.js").TOOL_GROUPS} deps.groups
 * @param {(command: string) => void} deps.onActivate
 * @param {(kind: string) => void} deps.onSnap
 */
export function createToolbar({ groups, onActivate, onSnap }) {
    /** @param {Record<string, ToolAction[]>} [actions] */
    function render(actions = {}) {
        const toolbox = element('drawing-tool-groups');
        for (const [name, commands] of groups) {
            const group = document.createElement('section');
            const title = document.createElement('div');
            title.className = 'toolTitle';
            title.textContent = L(name);
            const grid = document.createElement('div');
            grid.className = 'toolGrid';
            for (const [command, icon] of commands) {
                const button = createToolButton(command === 'Section' ? L('Section designation') : L(command), icon);
                button.dataset.mode = command;
                if (command !== 'Dimension' && command.endsWith(' dimension')) {
                    button.hidden = true;
                    if (button.style) button.style.display = 'none';
                }
                button.onclick = () => onActivate(command);
                grid.append(button);
            }
            for (const action of actions[name] ?? []) {
                const button = createToolButton(L(action.label), action.icon);
                button.id = action.id;
                button.hidden = action.hidden === true;
                button.dataset.action = 'true';
                button.onclick = action.onclick;
                grid.append(button);
            }
            group.append(title, grid);
            toolbox.append(group);
        }
        for (const [kind, icon, label] of snapButtons) {
            const button = createToolButton(L(label), icon);
            button.dataset.snap = kind;
            button.onclick = () => onSnap(kind);
            element('snap-tools').append(button);
        }
    }

    /**
     * @param {string | undefined} mode
     */
    function setActiveMode(mode) {
        for (const button of /** @type {NodeListOf<HTMLButtonElement>} */ (document.querySelectorAll('[data-mode]'))) {
            const active =
                button.dataset.mode === mode ||
                (button.dataset.mode === 'Dimension' &&
                    mode?.endsWith(' dimension') &&
                    mode !== 'Reposition dimension');
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        }
    }

    return { render, setActiveMode };
}
