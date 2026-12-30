import { required } from '../document/required.js';
import { L } from '../i18n.js';

export type Coordinates = readonly number[];

export function fail(s: string): never {
    throw new RangeError(L(s));
}

export const clamp = (t: number) => Math.max(0, Math.min(1, t));

export const minBy = <T>(arr: T[], key: (item: T) => number) => arr.reduce((a, b) => (key(b) < key(a) ? b : a));

export const angle = (p: Coordinates, c: Coordinates) =>
    Math.atan2(required(p[1]) - required(c[1]), required(p[0]) - required(c[0]));
