import { L } from '../i18n.js';
/** @template T @param {T | undefined} value @returns {T} */
export function required<T>(value: T | undefined): T {
    if (value === undefined) throw new RangeError(L('Invalid document'));
    return value;
}
