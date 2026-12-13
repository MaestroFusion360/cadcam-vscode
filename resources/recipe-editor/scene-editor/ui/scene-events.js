import { element } from '../../js/core/dom.js';
import { setTab } from './tabs.js';

// Wires every scene-editor DOM control, including the shared keyboard map.
export function bindSceneEvents({
    state,
    post,
    L,
    history,
    commands,
    view,
    booleanPanel,
    nativePreview,
    dialogs,
    threeView,
    actions,
    jsonPanel,
    status,
    persistDraft,
}) {
    for (const button of document.querySelectorAll('[data-tab]')) {
        button.addEventListener('click', () => setTab(state, button.dataset.tab));
    }
    if (state.inspecting) {
        element('zoom-fit').addEventListener('click', threeView.fit3d);
        element('save-report').addEventListener('click', actions.save);
        element('copy-json').addEventListener('click', jsonPanel.copyJson);
        element('cancel').addEventListener('click', () => post({ type: 'cancel' }));
        window.addEventListener('keydown', (event) => {
            if (event.key.toLowerCase() === 'f' && !event.target.matches('input, textarea, select')) threeView.fit3d();
            if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                actions.save();
            }
        });
        return;
    }
    element('new').addEventListener('click', actions.newScene);
    element('open').addEventListener('click', actions.openRecipe);
    element('import-model').addEventListener('click', () => post({ type: 'import-model' }));
    element('save').addEventListener('click', actions.save);
    element('select').addEventListener('click', () => {
        if (state.booleanEdit) booleanPanel.closeBoolean();
        element('three-canvas').focus();
    });
    element('all').addEventListener('click', commands.selectAll);
    element('none').addEventListener('click', () => view.select(-1));
    element('copySel').addEventListener('click', commands.copySelected);
    element('pasteSel').addEventListener('click', commands.pasteSelected);
    element('fit').addEventListener('click', threeView.fit3d);
    for (const button of document.querySelectorAll('[data-boolean]'))
        button.addEventListener('click', () => booleanPanel.openBoolean(button.dataset.boolean));
    for (const [id, key] of [
        ['boolean-operation', 'operation'],
        ['boolean-base', 'base'],
        ['boolean-tool', 'tool'],
    ]) {
        element(id).addEventListener('change', (event) => {
            if (!state.booleanEdit) return;
            state.booleanEdit[key] = event.target.value;
            booleanPanel.renderBooleanPanel();
            view.updateButtons();
            threeView.sync3d();
        });
    }
    element('boolean-cancel').addEventListener('click', booleanPanel.closeBoolean);
    element('boolean-apply').addEventListener('click', () => {
        const { base, tool, operation } = state.booleanEdit ?? {};
        if (base && tool && base !== tool)
            nativePreview.requestNativePreview({ action: { op: 'boolean', object: base, tool, operation } });
    });
    element('undo').addEventListener('click', history.undo);
    element('redo').addEventListener('click', history.redo);
    element('delete').addEventListener('click', commands.deleteItem);
    element('apply').addEventListener('click', actions.apply);
    element('cancel').addEventListener('click', () => {
        history.flushEdit();
        if (state.dirty) dialogs.confirmDialog(L('Discard unsaved changes?'), () => post({ type: 'cancel' }));
        else post({ type: 'cancel' });
    });
    element('confirm-cancel').addEventListener('click', () => dialogs.closeConfirm(false));
    element('confirm-ok').addEventListener('click', () => dialogs.closeConfirm(true));
    element('confirm').addEventListener('click', (event) => {
        if (event.target === element('confirm')) dialogs.closeConfirm(false);
    });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('beforeunload', persistDraft);

    function onKeyDown(event) {
        if (event.key === 'Escape') {
            if (!element('confirm').hidden) dialogs.closeConfirm(false);
            else if (state.booleanEdit) booleanPanel.closeBoolean();
            else view.select(-1);
            return;
        }
        if (event.key === 'Tab') {
            const confirm = element('confirm');
            if (!confirm.hidden) dialogs.trapFocus(confirm.querySelector('.modal-card'), event);
            return;
        }
        if (!element('confirm').hidden) return;
        const target = event.target;
        const typing =
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable);
        if (typing) return;
        const key = event.key.toLowerCase();
        if (event.ctrlKey || event.metaKey) {
            if (key === 'z') event.shiftKey ? history.redo() : history.undo();
            else if (key === 'y') history.redo();
            else if (key === 's') actions.save();
            else if (key === 'o') actions.openRecipe();
            else if (key === 'n') actions.newScene();
            else if (key === 'a') commands.selectAll();
            else if (key === 'c') commands.copySelected();
            else if (key === 'v') commands.pasteSelected();
            else return;
        } else if (event.altKey && ['arrowup', 'arrowdown'].includes(key)) {
            commands.moveItem(key === 'arrowup' ? -1 : 1);
        } else if (key === 'f') threeView.fit3d();
        else if ((key === 'delete' || key === 'backspace') && state.selected >= 0) commands.deleteItem();
        else return;
        event.preventDefault();
    }
}
