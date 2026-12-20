// @ts-check
import { L } from '../i18n.js';
/** @template T @param {T | undefined} value @returns {T} */
export function required(value) {
    if (value === undefined) throw new RangeError(L('Invalid document'));
    return value;
}
