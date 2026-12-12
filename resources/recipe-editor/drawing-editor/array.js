// Placement rules from MiniCAD app/ui/operations/workflow.py (array_matrices).
const maxObjects = 10000;

function checkCount(count, selectionSize) {
    if (!Number.isSafeInteger(count) || count < 2)
        throw Error('Array must contain at least two positions, including the original');
    if (count * selectionSize > maxObjects) throw Error('Array limit: 10000 resulting objects, including originals');
}

export function rectangularArrayOffsets(rows, columns, dx, dy, selectionSize) {
    if (![rows, columns].every((n) => Number.isSafeInteger(n) && n > 0) || ![dx, dy].every(Number.isFinite))
        throw Error('Enter valid rows, columns and spacing');
    checkCount(rows * columns, selectionSize);
    if ((columns > 1 && dx === 0) || (rows > 1 && dy === 0))
        throw Error('Spacing must be nonzero along each repeated direction');
    const offsets = [];
    for (let row = 0; row < rows; row += 1) {
        for (let column = 0; column < columns; column += 1) {
            if (row || column) offsets.push([column * dx, row * dy]);
        }
    }
    return offsets;
}

export function circularArrayAngles(count, sweep, selectionSize) {
    checkCount(count, selectionSize);
    const magnitude = Math.abs(sweep);
    if (!(magnitude > 0 && magnitude <= 360)) throw Error('Sweep must be nonzero and between -360 and 360 degrees');
    const step = sweep / (magnitude === 360 ? count : count - 1);
    return Array.from({ length: count - 1 }, (_, index) => (index + 1) * step);
}
