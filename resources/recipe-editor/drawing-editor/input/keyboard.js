import { element } from '../../js/core/dom.js';
import { runSafely } from '../../js/core/errors.js';

const SHORTCUTS = {
    l: 'Line',
    r: 'Rectangle',
    p: 'Polyline',
    m: 'Move',
    f: 'Fillet',
    o: 'Offset',
    t: 'Trim',
    s: 'Select',
};

// Global keyboard shortcuts for the drawing editor.
export function bindKeyboard({ session, store, commands, setSnap, tell }) {
    window.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || element('text-dialog').open || element('tolerance-dialog').open) return;
        const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
        if (event.key === 'F9') {
            event.preventDefault();
            setSnap('Grid');
            return;
        }
        if (event.key === 'Escape') {
            commands.cancel();
            return;
        }
        if (typing) return;
        if (event.ctrlKey || event.metaKey) {
            const key = event.key.toLowerCase();
            if (['z', 'y', 'a', 'o', 'c', 'v'].includes(key)) event.preventDefault();
            if (key === 'z') store.travel(!event.shiftKey);
            if (key === 'y') store.travel(false);
            if (key === 'a') element('all').click();
            if (key === 'o') element('open').click();
            if (key === 'c') element('copySel').click();
            if (key === 'v') element('pasteSel').click();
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
        if (SHORTCUTS[event.key.toLowerCase()])
            runSafely(
                () => commands.activate(SHORTCUTS[event.key.toLowerCase()]),
                (error) => tell(error.message, true),
            );
    });
}
