/** Snapshot-based step history for the in-memory CAM draft. */
export class CamHistory {
    /** @type {string[]} */
    snapshots;
    /** Zero-based index of the current snapshot. */
    index = 0;

    /** @param {unknown} initial */
    constructor(initial) {
        this.snapshots = [JSON.stringify(initial)];
    }

    /** @param {unknown} draft */
    record(draft) {
        const text = JSON.stringify(draft);
        if (this.snapshots[this.index] === text) return false;
        this.snapshots.splice(this.index + 1);
        this.snapshots.push(text);
        this.index = this.snapshots.length - 1;
        return true;
    }

    /** @param {unknown} draft */
    reset(draft) {
        this.snapshots = [JSON.stringify(draft)];
        this.index = 0;
    }

    get canUndo() {
        return this.index > 0;
    }

    get canRedo() {
        return this.index < this.snapshots.length - 1;
    }

    /** @returns {import('../../../types/protocol/preview.js').CamDraft | undefined} */
    undo() {
        if (!this.canUndo) return undefined;
        this.index--;
        return JSON.parse(this.snapshots[this.index]);
    }

    /** @returns {import('../../../types/protocol/preview.js').CamDraft | undefined} */
    redo() {
        if (!this.canRedo) return undefined;
        this.index++;
        return JSON.parse(this.snapshots[this.index]);
    }
}
