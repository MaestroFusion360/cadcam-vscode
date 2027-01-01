import type {
    BooleanPanel,
    Dialogs,
    JsonPanel,
    NativePreviewController,
    SceneActions,
    SceneCommands,
    SceneHistory,
    SceneState,
    SceneView,
    ThreeView,
} from '../types.js';
import type { Label } from '../../types.js';
import type { SceneBridge } from '../../shared/core/messages.js';
import { element, inputField, shortcutKey } from '../../shared/core/dom.js';
import { bindTabs } from './tabs.js';

// Wires every scene-editor DOM control, including the shared keyboard map.
/**
 * @param {object} deps
 * @param {SceneState} deps.state
 * @param {SceneBridge["post"]} deps.post
 * @param {Label} deps.L
 * @param {SceneHistory} deps.history
 * @param {SceneCommands} deps.commands
 * @param {SceneView} deps.view
 * @param {BooleanPanel} deps.booleanPanel
 * @param {NativePreviewController} deps.nativePreview
 * @param {Dialogs} deps.dialogs
 * @param {ThreeView} deps.threeView
 * @param {SceneActions} deps.actions
 * @param {JsonPanel} deps.jsonPanel
 * @param {() => void} deps.persistDraft
 * @param {() => void} deps.clearCanvasPicking
 */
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
    persistDraft,
    clearCanvasPicking,
}: {
    state: SceneState;
    post: SceneBridge['post'];
    L: Label;
    history: SceneHistory;
    commands: SceneCommands;
    view: SceneView;
    booleanPanel: BooleanPanel;
    nativePreview: NativePreviewController;
    dialogs: Dialogs;
    threeView: ThreeView;
    actions: SceneActions;
    jsonPanel: JsonPanel;
    persistDraft: () => void;
    clearCanvasPicking: () => void;
}) {
    bindTabs(state);
    if (state.inspecting) {
        element('zoom-fit').addEventListener('click', threeView.fit3d);
        element('save-report').addEventListener('click', actions.save);
        element('copy-json').addEventListener('click', jsonPanel.copyJson);
        element('cancel').addEventListener('click', () => post({ type: 'cancel' }));
        window.addEventListener('keydown', (event) => {
            if (
                event.key.toLowerCase() === 'f' &&
                !(event.target instanceof HTMLElement && event.target.matches('input, textarea, select'))
            )
                threeView.fit3d();
            if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                if (!element('save-report').hidden) actions.save();
            }
        });
        return;
    }
    element('new').addEventListener('click', actions.newScene);
    element('open').addEventListener('click', actions.openRecipe);
    element('import-model').addEventListener('click', actions.importModel);
    element('export-step').addEventListener('click', actions.exportStep);
    element('save').addEventListener('click', actions.save);
    element('select').addEventListener('click', () => {
        if (state.booleanEdit) booleanPanel.closeBoolean();
        if (state.operation === 'measure') state.operation = 'primitives';
        clearCanvasPicking();
        state.showProperties = state.selected >= 0;
        view.renderAll();
        element('three-canvas').focus();
    });
    element('all').addEventListener('click', commands.selectAll);
    element('none').addEventListener('click', () => {
        clearCanvasPicking();
        view.select(-1);
    });
    element('copySel').addEventListener('click', commands.copySelected);
    element('pasteSel').addEventListener('click', commands.pasteSelected);
    element('fit').addEventListener('click', threeView.fit3d);
    for (const button of document.querySelectorAll('[data-boolean]') as NodeListOf<HTMLButtonElement>)
        button.addEventListener('click', () => booleanPanel.openBoolean(button.dataset.boolean));
    /** @type {readonly (readonly [string, 'operation' | 'base' | 'tool'])[]} */
    const booleanFields: readonly (readonly [string, 'operation' | 'base' | 'tool'])[] = [
        ['boolean-operation', 'operation'],
        ['boolean-base', 'base'],
        ['boolean-tool', 'tool'],
    ];
    for (const [id, key] of booleanFields) {
        const field = inputField(id);
        field.addEventListener('change', () => {
            if (!state.booleanEdit) return;
            state.booleanEdit[key] = String(field.value);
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
    window.addEventListener('pagehide', () => {
        history.flushEdit(false);
        persistDraft();
    });
    window.addEventListener('beforeunload', () => {
        history.flushEdit(false);
        persistDraft();
    });
    document.addEventListener?.('visibilitychange', () => {
        if (!document.hidden) return;
        history.flushEdit(false);
        persistDraft();
    });

    /** @param {KeyboardEvent} event */
    function onKeyDown(event: KeyboardEvent) {
        const measurement = element('measurement-dialog');
        if (measurement.open && event.key === 'Escape') {
            measurement.close();
            event.preventDefault();
            return;
        }
        if (event.key === 'Tab') {
            const confirm = element('confirm');
            if (!confirm.hidden) {
                const card = confirm.querySelector('.modal-card');
                if (card instanceof HTMLElement) dialogs.trapFocus(card, event);
            }
            return;
        }
        if (state.fileRequest || state.applyRequest) {
            event.preventDefault();
            return;
        }
        if (event.key === 'Escape') {
            if (!element('confirm').hidden) dialogs.closeConfirm(false);
            else if (state.operation === 'measure') element('select').click();
            else if (state.canvasPick) clearCanvasPicking();
            else if (state.booleanEdit) booleanPanel.closeBoolean();
            else view.select(-1);
            return;
        }
        if (!element('confirm').hidden) return;
        const target = event.target;
        const typing =
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable);
        if (typing || event.defaultPrevented) return;
        if (
            target instanceof HTMLElement &&
            ['BUTTON', 'A'].includes(target.tagName) &&
            !target.classList.contains('scene-tree-row') &&
            ['Delete', 'Backspace'].includes(event.key)
        )
            return;
        const key = shortcutKey(event);
        if (event.ctrlKey || event.metaKey) {
            if (key === 'z') {
                if (event.shiftKey) history.redo();
                else history.undo();
            } else if (key === 'y') history.redo();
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
