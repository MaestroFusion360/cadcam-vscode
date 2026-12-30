import { required } from './required.js';
import { L } from '../i18n.js';
import type { DxfTag } from '../types.js';

export function dxfTags(text: string): DxfTag[] {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    if (lines.length % 2) throw Error(L('Incomplete DXF group.'));
    const tags: DxfTag[] = [];
    for (let i = 0; i < lines.length; i += 2) {
        const code = required(lines[i]).trim();
        if (!/^\d+$/.test(code)) throw Error(L('Invalid DXF group code.'));
        tags.push([Number(code), required(lines[i + 1])]);
    }
    return tags;
}

export const tagValue = (tags: readonly DxfTag[], code: number) => tags.find(([key]) => key === code)?.[1];
