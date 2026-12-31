import type { SceneList, SceneModel, SceneState, SelectionModifiers } from '../types.js';
import type { Label } from '../../types.js';
import { element } from '../../shared/core/dom.js';
import { producesBody } from '../document/scene-model.js';

/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {(index: number, modifiers?: SelectionModifiers) => void} deps.onSelect
 */
export function createListPanel({
    state,
    L,
    model,
    onSelect,
}: {
    state: SceneState;
    L: Label;
    model: SceneModel;
    onSelect: (index: number, modifiers?: SelectionModifiers) => void;
}) {
    const collapsed = new Set();

    /** @param {import("../types.js").SceneAction} action */
    function actionTitle(action: import('../types.js').SceneAction) {
        if (action?.op === 'pivot') return L('Base point');
        if (action?.op === 'group_transform') return L('Transform');
        return L(model.opDef(action?.op)?.label ?? action?.op ?? 'invalid object');
    }

    function renderList() {
        const list = element('item-list');
        const focus = document.activeElement;
        const focusedId = focus && list.contains(focus) ? focus.id : '';
        /** @type {{name: string, title: string, summary: string, index: number, kind: SceneList, steps: number[]}[]} */
        const bodies: {
            name: string;
            title: string;
            summary: string;
            index: number;
            kind: SceneList;
            steps: number[];
        }[] = state.objects.map((body, index) => ({
            name: model.bodyName(body),
            title: model.bodyName(body) || L('Body'),
            summary: model.sceneSummary(body ?? {}),
            index,
            kind: 'objects',
            steps: [],
        }));
        /** @type {number[]} */
        const unassigned: number[] = [];
        if (!state.inspecting) {
            const byName = new Map(bodies.filter(({ name }) => name).map((item) => [item.name, item]));
            state.actions.forEach((step, index) => {
                // Preserve indices in older recipes that include display-only actions.
                if (step?.op === 'section' || step?.op === 'clear_section') return;
                const name = model.bodyName(step);
                if (producesBody(step) && !byName.has(name)) {
                    const item = {
                        name,
                        title: name,
                        summary: actionTitle(step),
                        index,
                        kind: 'actions' as const,
                        steps: [],
                    };
                    bodies.push(item);
                    byName.set(name, item);
                    return;
                }
                const stepObject = step?.object;
                const selection = step?.selection;
                const owner =
                    (stepObject === undefined ? undefined : byName.get(stepObject)) ??
                    (Array.isArray(selection) ? selection.map((body) => byName.get(body)).find(Boolean) : undefined);
                (owner?.steps ?? unassigned).push(index);
            });
        }
        element('item-count').textContent = String(bodies.length);
        element('list-empty').hidden = bodies.length > 0;
        list.replaceChildren(
            ...bodies.map((body) =>
                branch(
                    body.name || body.kind + body.index,
                    row(body.title, body.summary, body.index, body.kind),
                    body.steps,
                ),
            ),
        );
        if (unassigned.length) {
            const label = document.createElement('span');
            label.textContent = L('Scene operations');
            list.append(branch('', label, unassigned));
        }
        if (focusedId) element(focusedId)?.focus();
    }

    /**
     * @param {string} title
     * @param {string} summary
     * @param {number} index
     * @param {SceneList} kind
     */
    function row(title: string, summary: string, index: number, kind: SceneList) {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = `scene-tree-${kind}-${index}`;
        button.className = 'scene-tree-row';
        const selected = state.sceneList === kind && state.selection.has(index);
        button.classList.toggle('selected', selected);
        button.setAttribute('aria-pressed', String(selected));
        const name = document.createElement('span');
        name.className = 'item-title';
        name.textContent = title;
        button.append(name);
        if (summary) {
            const detail = document.createElement('span');
            detail.className = 'item-summary';
            detail.textContent = summary;
            button.append(detail);
        }
        button.addEventListener('click', (event) => {
            if (state.sceneList === kind) onSelect(index, event);
            else {
                state.sceneList = kind;
                onSelect(index);
            }
        });
        return button;
    }

    /**
     * @param {string} name
     * @param {HTMLElement} heading
     * @param {number[]} steps
     */
    function branch(name: string, heading: HTMLElement, steps: number[]) {
        const item = document.createElement('li');
        const header = document.createElement('div');
        header.className = 'scene-tree-branch';
        item.append(header);
        if (!steps.length) {
            header.classList.add('scene-tree-leaf');
            header.append(heading);
            return item;
        }
        const children = document.createElement('ul');
        children.className = 'scene-tree-children';
        for (const index of steps) {
            const action = state.actions[index];
            const child = document.createElement('li');
            child.append(row(actionTitle(action), action?.selection?.join(', ') ?? '', index, 'actions'));
            children.append(child);
        }
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'scene-tree-toggle';
        const refresh = () => {
            children.hidden = collapsed.has(name);
            toggle.setAttribute('aria-expanded', String(!children.hidden));
            toggle.setAttribute('aria-label', L(children.hidden ? 'Expand operations' : 'Collapse operations'));
        };
        toggle.addEventListener('click', () => {
            if (!collapsed.delete(name)) collapsed.add(name);
            refresh();
        });
        refresh();
        header.append(toggle, heading);
        item.append(children);
        return item;
    }

    return { renderList };
}
