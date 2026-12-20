/**
 * @typedef {object} TraceReadoutSource
 * @property {ArrayBuffer} rapid
 * @property {ArrayBuffer} cutting
 * @property {ArrayBuffer} progress
 * @property {ArrayBuffer} toolIndices
 * @property {ArrayBuffer} motionValues
 * @property {boolean} turningAxes
 * @property {string[]} [tools]
 */

/**
 * @typedef {object} TraceReadoutValue
 * @property {number[]} xyz
 * @property {Float64Array} values
 * @property {boolean} rapid
 * @property {string | undefined} tool
 */

/**
 * @param {TraceReadoutSource} trace
 * @returns {(position: number) => TraceReadoutValue}
 */
export function traceReadout(trace) {
    const rapid = new Float64Array(trace.rapid);
    const cutting = new Float64Array(trace.cutting);
    const progress = new Uint32Array(trace.progress);
    const toolIndices = new Uint32Array(trace.toolIndices);
    const motionValues = new Float64Array(trace.motionValues);
    return (position) => {
        const motion = Math.max(0, position - 1);
        const next = (motion + 1) * 2;
        const isRapid = progress[next] > progress[next - 2];
        const vertices = isRapid ? rapid : cutting;
        const vertex = position === 0 ? 0 : progress[next + Number(!isRapid)] - 1;
        const at = vertex * 3;
        const xyz = trace.turningAxes
            ? [vertices[at + 1] * 2, vertices[at + 2], vertices[at]]
            : [vertices[at], vertices[at + 1], vertices[at + 2]];
        const values = motionValues.subarray(motion * 4, motion * 4 + 4);
        return { xyz, values, rapid: isRapid, tool: trace.tools?.[toolIndices[motion]] };
    };
}
