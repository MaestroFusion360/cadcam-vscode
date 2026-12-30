// Placement rules from MiniCAD app/ui/operations/workflow.py (array_matrices).
import { L } from '../i18n.js';
const maxObjects = 10000;

/**
 * @param {number} count
 * @param {number} selectionSize
 */
function checkCount(count: number, selectionSize: number) {
    if (!Number.isSafeInteger(count) || count < 2)
        throw Error(L('Array must contain at least two positions, including the original'));
    if (count * selectionSize > maxObjects) throw Error(L('Array limit: 10000 resulting objects, including originals'));
}

/**
 * @param {number} rows
 * @param {number} columns
 * @param {number} dx
 * @param {number} dy
 * @param {number} selectionSize
 */
export function rectangularArrayOffsets(rows: number, columns: number, dx: number, dy: number, selectionSize: number) {
    if (![rows, columns].every((n) => Number.isSafeInteger(n) && n > 0) || ![dx, dy].every(Number.isFinite))
        throw Error(L('Enter valid rows, columns and spacing'));
    checkCount(rows * columns, selectionSize);
    if ((columns > 1 && dx === 0) || (rows > 1 && dy === 0))
        throw Error(L('Spacing must be nonzero along each repeated direction'));
    const offsets = [];
    for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
            if (row || column) offsets.push([column * dx, row * dy]);
        }
    }
    return offsets;
}

/**
 * @param {number} count
 * @param {number} sweep
 * @param {number} selectionSize
 */
export function circularArrayAngles(count: number, sweep: number, selectionSize: number) {
    checkCount(count, selectionSize);
    const magnitude = Math.abs(sweep);
    if (!(magnitude > 0 && magnitude <= 360)) throw Error(L('Sweep must be nonzero and between -360 and 360 degrees'));
    const step = sweep / (magnitude === 360 ? count : count - 1);
    return Array.from({ length: count - 1 }, (_, index) => (index + 1) * step);
}
