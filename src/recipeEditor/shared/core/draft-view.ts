// VS Code serializes the whole state on every setState. Keep view-only
// changes in tab storage until the next document or lifecycle checkpoint.
export function createDraftView() {
    let key = 'cadcam-view-' + crypto.randomUUID();
    /** @param {string | undefined} previous */
    function resume(previous: string | undefined) {
        if (!previous?.startsWith('cadcam-view-')) return;
        key = previous;
        // Only the replacement frame needs this handoff. Once it accepts the
        // draft, replaying the checkpoint could overwrite newer host state.
        try {
            sessionStorage.removeItem(key + '-checkpoint');
        } catch {
            // The editor can still resume without session storage.
        }
    }
    // VS Code can seed a replacement frame before the outgoing frame
    // receives pagehide. Bridge that gap using the same per-draft key.
    /** @param {object} state */
    function checkpoint(state: object) {
        try {
            sessionStorage.setItem(key + '-checkpoint', JSON.stringify(state));
        } catch {
            // The VS Code state is authoritative when storage is unavailable or full.
        }
    }
    /** @template {{viewKey?:string}} T @param {T | undefined} draft @returns {T | undefined} */
    function restore<T extends { viewKey?: string }>(draft: T | undefined): T | undefined {
        try {
            const raw = draft?.viewKey && sessionStorage.getItem(draft.viewKey + '-checkpoint');
            if (raw && draft) return read({ ...draft, ...JSON.parse(raw) });
        } catch {
            // Ignore incomplete checkpoints.
        }
        return read(draft);
    }
    function clear() {
        try {
            sessionStorage.removeItem(key + '-checkpoint');
            sessionStorage.removeItem(key);
            sessionStorage.removeItem(key + '-camera');
        } catch {
            // The complete checkpoint also works without session storage.
        }
    }
    /** @param {object} view */
    function save(view: object, cameraOnly = false) {
        try {
            if (cameraOnly) sessionStorage.setItem(key + '-camera', JSON.stringify(view));
            else {
                sessionStorage.setItem(key, JSON.stringify(view));
                sessionStorage.removeItem(key + '-camera');
            }
        } catch {
            // Storage can be disabled. Lifecycle checkpoints still include the view.
        }
    }
    /** @template {{viewKey?: string}} T @param {T | undefined} draft @returns {T | undefined} */
    function read<T extends { viewKey?: string }>(draft: T | undefined): T | undefined {
        try {
            const raw = draft?.viewKey && sessionStorage.getItem(draft.viewKey);
            const camera = draft?.viewKey && sessionStorage.getItem(draft.viewKey + '-camera');
            if (draft && (raw || camera))
                return { ...draft, ...JSON.parse(raw || '{}'), ...JSON.parse(camera || '{}') };
        } catch {
            // Fall back to the last complete checkpoint.
        }
        return draft;
    }
    return {
        get key() {
            return key;
        },
        resume,
        checkpoint,
        restore,
        save,
        read,
        clear,
    };
}
