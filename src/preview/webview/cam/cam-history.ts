/** Snapshot-based step history for the in-memory CAM draft. */
export class CamHistory {
    snapshots: string[];
    /** Zero-based index of the current snapshot. */
    index = 0;

    constructor(initial: unknown) {
        this.snapshots = [JSON.stringify(initial)];
    }

    record(draft: unknown) {
        const text = JSON.stringify(draft);
        if (this.snapshots[this.index] === text) return false;
        this.snapshots.splice(this.index + 1);
        this.snapshots.push(text);
        this.index = this.snapshots.length - 1;
        return true;
    }

    reset(draft: unknown) {
        this.snapshots = [JSON.stringify(draft)];
        this.index = 0;
    }

    get canUndo() {
        return this.index > 0;
    }

    get canRedo() {
        return this.index < this.snapshots.length - 1;
    }

    undo(): import('../../../../types/protocol/preview.js').CamDraft | undefined {
        if (!this.canUndo) return undefined;
        this.index--;
        return JSON.parse(this.snapshots[this.index]);
    }

    redo(): import('../../../../types/protocol/preview.js').CamDraft | undefined {
        if (!this.canRedo) return undefined;
        this.index++;
        return JSON.parse(this.snapshots[this.index]);
    }
}
