// @ts-check
import { L } from '../i18n.js';
/** @param {import('../types.js').ContourShape[]} loops
 * @returns {import('../types.js').HatchShape['loops']} */
export function closedLoops(loops) {
    if (!loops.length || !loops.every((loop) => loop.closed)) throw Error(L('Invalid document'));
    return /** @type {import('../types.js').HatchShape['loops']} */ (loops);
}
