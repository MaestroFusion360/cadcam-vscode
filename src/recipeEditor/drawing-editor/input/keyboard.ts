import type { CommandSession, DrawingCommands, DrawingStore, Pointer } from '../types.js';
import { element, shortcutKey } from '../../shared/core/dom.js';
import { errorMessage, runSafely } from '../../shared/core/errors.js';
import { L } from '../i18n.js';

const SHORTCUTS = new Map(
    Object.entries({
        l: 'Line',
        r: 'Rectangle',
        p: 'Polyline',
        m: 'Move',
        f: 'Fillet',
        d: 'Dimension',
        o: 'Offset',
        t: 'Trim',
        s: 'Select',
    }),
);

// Global keyboard shortcuts for the drawing editor.
/**
 * @param {object} deps
 * @param {CommandSession} deps.session
 * @param {DrawingStore} deps.store
 * @param {DrawingCommands} deps.commands
 * @param {(kind: string) => void} deps.setSnap
 * @param {(text: string, error?: boolean) => void} deps.tell
 * @param {Pointer} deps.pointer
 * @param {() => void} deps.render
 * @param {(above:boolean) => void} [deps.order]
 * @param {() => boolean} [deps.finishMacro]
 */
export function bindKeyboard({
    session,
    store,
    commands,
    setSnap,
    tell,
    pointer,
    render,
    order,
    finishMacro,
}: {
    session: CommandSession;
    store: DrawingStore;
    commands: DrawingCommands;
    setSnap: (kind: string) => void;
    tell: (text: string, error?: boolean) => void;
    pointer: Pointer;
    render: () => void;
    order?: (above: boolean) => void;
    finishMacro?: () => boolean;
}) {
    window.addEventListener('keydown', (event) => {
        if (
            event.defaultPrevented ||
            element('sheet-dialog').open ||
            element('hatch-dialog').open ||
            element('symbol-dialog').open ||
            element('text-dialog').open ||
            element('tolerance-dialog').open
        )
            return;
        const typing =
            ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName ?? '') ||
            (document.activeElement &&
                'isContentEditable' in document.activeElement &&
                document.activeElement.isContentEditable);
        if (event.key === 'F9') {
            event.preventDefault();
            setSnap('Grid');
            return;
        }
        if (event.key === 'Escape') {
            if (pointer.drag?.type === 'stretch') {
                pointer.setDrag(null);
                tell(L('Stretch cancelled'));
                render();
                return;
            }
            if (session.mode === 'Select' && finishMacro) {
                let finished = false;
                runSafely(
                    () => {
                        finished = finishMacro();
                    },
                    (error) => {
                        finished = true;
                        tell(errorMessage(error), true);
                    },
                );
                if (finished) return;
            }
            commands.cancel();
            return;
        }
        if (typing) return;
        if (
            order &&
            (event.key === 'PageUp' || event.key === 'PageDown') &&
            session.mode === 'Select' &&
            store.selectionCount()
        ) {
            event.preventDefault();
            runSafely(
                () => order(event.key === 'PageUp'),
                (error) => tell(errorMessage(error), true),
            );
            return;
        }
        if (
            ['BUTTON', 'A'].includes(document.activeElement?.tagName ?? '') &&
            ['Enter', 'Delete', 'Backspace'].includes(event.key)
        )
            return;
        if (event.ctrlKey || event.metaKey) {
            const key = shortcutKey(event);
            if (['z', 'y', 'a', 'o', 'x', 'c', 'v'].includes(key)) event.preventDefault();
            if (key === 'z') store.travel(!event.shiftKey);
            if (key === 'y') store.travel(false);
            if (key === 'a') element('all').click();
            if (key === 'o') element('open').click();
            if (key === 'x')
                runSafely(
                    () => commands.beginClipboard('cut'),
                    (error) => tell(errorMessage(error), true),
                );
            if (key === 'c')
                runSafely(
                    () => commands.beginClipboard('copy'),
                    (error) => tell(errorMessage(error), true),
                );
            if (key === 'v')
                runSafely(
                    () => commands.beginClipboard('paste'),
                    (error) => tell(errorMessage(error), true),
                );
            return;
        }
        if (event.key === 'Enter') {
            commands.complete();
            return;
        }
        if (event.key === 'Delete') {
            commands.activate('Delete');
            return;
        }
        if (event.key.toLowerCase() === 'c' && session.mode === 'Polyline') {
            commands.complete(true);
            return;
        }
        const shortcut = SHORTCUTS.get(event.key.toLowerCase());
        if (shortcut)
            runSafely(
                () => commands.activate(shortcut),
                (error) => tell(errorMessage(error), true),
            );
    });
}
