// @ts-check
/** @import { SceneModel, SceneState, SelectionModifiers } from '../types.js' */
/** @import { Label } from '../../types.js' */
import { element } from '../../js/core/dom.js';

// Renders the ordered body/operation list and the scene-name autocomplete list.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {Label} deps.L
 * @param {SceneModel} deps.model
 * @param {(index: number, modifiers?: SelectionModifiers) => void} deps.onSelect
 */
export function createListPanel({ state, L, model, onSelect }) {
    function renderList() {
        element('item-count').textContent = String(state.objects.length);
        element('list-empty').hidden = state.objects.length > 0;
        element('recipe-steps').hidden = state.inspecting || !state.actions.some((action) => action?.op !== 'measure');
        renderItems(element('item-list'), state.objects, 'objects');
        renderItems(element('step-list'), state.actions, 'actions');
    }

    function renderItems(list, items, kind) {
        const bodies = kind === 'objects';
        list.replaceChildren();
        items.forEach((raw, index) => {
            const item = raw && typeof raw === 'object' ? raw : {};
            if (!bodies && item.op === 'measure') return;
            const li = document.createElement('li');
            li.className = `item${state.sceneList === kind && state.selection.has(index) ? ' selected' : ''}`;
            li.tabIndex = 0;
            const number = document.createElement('span');
            number.className = 'item-number';
            number.textContent = String(index + 1);
            const main = document.createElement('div');
            main.className = 'item-main';
            const title = document.createElement('div');
            title.className = 'item-title';
            const summary = document.createElement('div');
            summary.className = 'item-summary';
            if (bodies) {
                title.textContent = item.name || L('Body');
                summary.textContent = model.sceneSummary(item);
            } else {
                const definition = model.opDef(item.op);
                title.textContent =
                    item.op === 'group_transform'
                        ? L('Transform')
                        : definition
                          ? L(definition.label)
                          : item.op || L('invalid object');
                summary.textContent =
                    item.op === 'group_transform'
                        ? Array.isArray(item.selection)
                            ? item.selection.join(', ')
                            : ''
                        : item.object || '';
            }
            main.append(title, summary);
            li.append(number, main);
            const select = (event) => {
                if (state.sceneList === kind) onSelect(index, event);
                else {
                    state.sceneList = kind;
                    onSelect(index);
                }
            };
            li.addEventListener('click', select);
            li.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select(event);
                }
            });
            list.append(li);
        });
    }

    function renderSceneNames() {
        const references = new Set(state.objects.map((object) => object?.name).filter(Boolean));
        for (const action of state.actions) {
            if (['create', 'copy'].includes(action?.op) && action.name) references.add(action.name);
        }
        element('scene-names').replaceChildren(
            ...Array.from(references, (name) => {
                const option = document.createElement('option');
                option.value = name;
                return option;
            }),
        );
    }

    return { renderList, renderSceneNames };
}
