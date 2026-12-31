import type { CamTool, CamFields } from '../../../../types/protocol/preview.js';

type Trace = import('../cnc/cnc-viewer.js').CncTrace;

/** Display checked operations without including the gaps between them. */
export function selectedCamTrace(trace: Trace, ids: string[]): Trace {
    if (!ids.length) return trace;
    const selected = new Set(ids);
    const operations = trace.operations.filter((row) => selected.has(row.id));
    const oldProgress = new Uint32Array(trace.progress);
    const rapid = new Float64Array(trace.rapid);
    const cutting = new Float64Array(trace.cutting);
    const steps = operations.reduce((sum, row) => sum + row.end - row.start, 0);
    const progress = new Uint32Array((steps + 1) * 2);
    let cursor = 2;
    const rapidParts: Float64Array[] = [];
    const cuttingParts: Float64Array[] = [];
    const visibleOperations: Trace['operations'] = [];
    let rapidCount = 0,
        cuttingCount = 0;
    for (const row of operations) {
        const start = cursor / 2 - 1;
        const firstRapid = oldProgress[row.start * 2];
        const firstCutting = oldProgress[row.start * 2 + 1];
        const endRapid = oldProgress[row.end * 2];
        const endCutting = oldProgress[row.end * 2 + 1];
        rapidParts.push(rapid.subarray(firstRapid * 3, endRapid * 3));
        cuttingParts.push(cutting.subarray(firstCutting * 3, endCutting * 3));
        for (let index = row.start + 1; index <= row.end; index++) {
            progress[cursor++] = rapidCount + oldProgress[index * 2] - firstRapid;
            progress[cursor++] = cuttingCount + oldProgress[index * 2 + 1] - firstCutting;
        }
        rapidCount += endRapid - firstRapid;
        cuttingCount += endCutting - firstCutting;
        visibleOperations.push({ ...row, start, end: cursor / 2 - 1 });
    }
    const join = (parts: Float64Array[], count: number) => {
        const result = new Float64Array(count * 3);
        let offset = 0;
        for (const part of parts) {
            result.set(part, offset);
            offset += part.length;
        }
        return result.buffer;
    };
    return {
        ...trace,
        operations: visibleOperations,
        rapid: join(rapidParts, rapidCount),
        cutting: join(cuttingParts, cuttingCount),
        progress: progress.buffer,
    };
}

export function camToolAt(operations: Trace['operations'], tools: CamTool[] = []) {
    const moves = operations
        .filter((row) => row.end > row.start)
        .map((row) => {
            const params: Record<string, unknown> = {
                ...row.parameters.common,
                ...row.parameters.specific,
                ...row.parameters,
            };
            const turning = row.kind.startsWith('turn_');
            const insert = params.insert as CamFields | undefined;
            const number = Number(turning ? (insert?.number ?? params.tool) : params.tool);
            let tool = tools.find((t) => t?.number === number && !!t.insert === turning);
            if (!tool && Number.isFinite(number)) {
                if (turning && insert?.shape) tool = { number, name: '', insert };
                if (!turning && Number(params.diameter) > 0)
                    tool = {
                        number,
                        name: '',
                        diameter: Number(params.diameter),
                        type: row.kind === 'drilling' ? 'drill' : 'mill_flat',
                    };
            }
            return { end: row.end, tool };
        });
    // The shared endpoint belongs to the move that just finished.
    return (index: number) => moves.find((move) => index <= move.end)?.tool;
}
