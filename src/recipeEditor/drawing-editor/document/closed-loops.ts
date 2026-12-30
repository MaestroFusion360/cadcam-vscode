import { L } from '../i18n.js';
/** @param {import('../types.js').ContourShape[]} loops
 * @returns {import('../types.js').HatchShape['loops']} */
export function closedLoops(loops: import('../types.js').ContourShape[]): import('../types.js').HatchShape['loops'] {
    if (!loops.length || !loops.every((loop) => loop.closed)) throw Error(L('Invalid document'));
    return loops as import('../types.js').HatchShape['loops'];
}
